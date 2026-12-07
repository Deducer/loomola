import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { mediaObjects } from "@/db/schema";
import { enableHls } from "@/lib/feature-flags";
import type { HlsInfo, HlsRendition } from "@/lib/playback/hls-types";
import { chooseLadder, codecsFor, hlsArgs, playlistBandwidth } from "@/lib/playback/ladder";
import { deleteObjectsByPrefix } from "@/lib/r2/delete-objects";
import { presignGet } from "@/lib/r2/presigned-get";
import { uploadFile } from "@/lib/r2/upload-bytes";
import { playbackKeyForComposite, recordingObjectPrefix } from "@/lib/recordings/artifact-keys";
import { parseFrameRate } from "@/lib/review/frames";

export const HLS_RENDITIONS_JOB = "hls_renditions";

export type HlsRenditionsJobData = {
  mediaObjectId: string;
  compositeKey: string;
};

/** Download plus all encodes. Must end before the queue expires the job (and
 *  starts another), so there is only ever one encode running. */
export const HLS_ENCODE_TIMEOUT_MS = 90 * 60_000;

export const HLS_JOB_OPTIONS = {
  retryLimit: 1,
  retryDelay: 60,
  expireInSeconds: 7200,
};

const ffmpegPath = process.env.FFMPEG_PATH ?? "ffmpeg";
const ffprobePath = process.env.FFPROBE_PATH ?? "ffprobe";

type SourceInfo = {
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  colorTagged: boolean;
  hdr: boolean;
};

/** The parts that touch the network or run a process; tests replace them. */
export type HlsTools = {
  download(url: string, path: string, signal: AbortSignal): Promise<void>;
  probe(path: string, signal: AbortSignal): Promise<SourceInfo>;
  encode(args: string[], signal: AbortSignal): Promise<void>;
};

/**
 * Encodes playback.mp4 into adaptive renditions and publishes them. Every run
 * writes to its own prefix and earlier prefixes are left alone (a viewer may be
 * mid-play); trash purge reclaims them all with the recording's slug prefix.
 * Until the final update the row is untouched, so a failure just means the MP4
 * keeps playing.
 */
export async function runHlsRenditionsJob(
  data: HlsRenditionsJobData,
  opts: { signal?: AbortSignal; tools?: HlsTools } = {}
): Promise<void> {
  if (!enableHls(data.mediaObjectId)) return;
  const tools = opts.tools ?? defaultTools;
  const deadline = AbortSignal.timeout(HLS_ENCODE_TIMEOUT_MS);
  const encodeSignal = opts.signal ? AbortSignal.any([deadline, opts.signal]) : deadline;

  const inputKey = await currentPlaybackKey(data);
  if (!inputKey) {
    console.log(`[hls] skipped ${data.mediaObjectId}: no current playback.mp4 for ${data.compositeKey}`);
    return;
  }

  const prefix = hlsPrefix(data.compositeKey);
  const dir = await mkdtemp(join(tmpdir(), "loom-hls-"));
  try {
    const input = join(dir, "input.mp4");
    await tools.download(await presignGet(inputKey), input, encodeSignal);
    const renditions: HlsRendition[] = [];
    const source = await tools.probe(input, encodeSignal);
    if (source.hdr) {
      console.log(`[hls] skipped ${data.mediaObjectId}: HDR source`);
      return;
    }

    for (const rung of chooseLadder(source.width, source.height)) {
      // An append nulls playbackMp4Key and only its own transcode sets it again,
      // so stop as soon as the row names another composite or playback file.
      if (!(await currentPlaybackKey(data))) {
        console.log(`[hls] dropped ${data.mediaObjectId}: ${data.compositeKey} was replaced`);
        return;
      }
      await tools.encode(hlsArgs({ input, outDir: dir, rung, ...source }), encodeSignal);
      const playlist = await readFile(join(dir, `${rung.name}.m3u8`), "utf8");
      const { peak, average, initBytes } = playlistBandwidth(playlist);
      const init = await readStart(join(dir, `${rung.name}.mp4`), initBytes);
      renditions.push({
        name: rung.name,
        width: rung.width,
        height: rung.height,
        bandwidth: peak,
        averageBandwidth: average,
        codecs: codecsFor(init, source.hasAudio),
        key: `${prefix}${rung.name}.mp4`,
        playlistKey: `${prefix}${rung.name}.m3u8`,
      });
    }

    try {
      for (const r of renditions) {
        opts.signal?.throwIfAborted();
        await uploadFile(r.key, join(dir, `${r.name}.mp4`), "video/mp4");
        await uploadFile(r.playlistKey, join(dir, `${r.name}.m3u8`), "application/vnd.apple.mpegurl");
      }
      opts.signal?.throwIfAborted();
    } catch (err) {
      await discardPrefix(prefix);
      throw err;
    }

    // If this throws, the commit may still have landed: keep the objects rather
    // than risk deleting what a published row points at.
    const info: HlsInfo = { compositeKey: data.compositeKey, prefix, renditions };
    const published = await db
      .update(mediaObjects)
      .set({ hls: info })
      .where(
        and(
          eq(mediaObjects.id, data.mediaObjectId),
          eq(mediaObjects.r2CompositeKey, data.compositeKey),
          eq(mediaObjects.playbackMp4Key, playbackKeyForComposite(data.compositeKey)),
          isNull(mediaObjects.deletedAt)
        )
      )
      .returning({ id: mediaObjects.id });
    if (published.length === 0) {
      console.log(`[hls] not published, ${data.compositeKey} is no longer current`);
      await discardPrefix(prefix);
      return;
    }
    console.log(`[hls] published ${prefix} for ${data.mediaObjectId}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The playback.mp4 key while the row still names this job's composite and the
 *  playback file made from it (a leftover key could hold older footage). */
async function currentPlaybackKey(data: HlsRenditionsJobData): Promise<string | null> {
  const [row] = await db
    .select({
      r2CompositeKey: mediaObjects.r2CompositeKey,
      playbackMp4Key: mediaObjects.playbackMp4Key,
    })
    .from(mediaObjects)
    .where(and(eq(mediaObjects.id, data.mediaObjectId), isNull(mediaObjects.deletedAt)))
    .limit(1);
  const playbackKey = playbackKeyForComposite(data.compositeKey);
  return row?.r2CompositeKey === data.compositeKey && row.playbackMp4Key === playbackKey
    ? playbackKey
    : null;
}

function hlsPrefix(compositeKey: string): string {
  const hash = createHash("sha256").update(compositeKey).digest("hex").slice(0, 16);
  return `${recordingObjectPrefix(compositeKey)}/hls/${hash}-${randomBytes(4).toString("hex")}/`;
}

async function discardPrefix(prefix: string): Promise<void> {
  try {
    await deleteObjectsByPrefix(prefix);
  } catch (err) {
    console.error(`[hls] could not delete unpublished ${prefix}:`, err);
  }
}

async function readStart(path: string, bytes: number): Promise<Buffer> {
  const file = await open(path, "r");
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(bytes), 0, bytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

/** busybox and GNU nice both exec the program, so killing this pid kills ffmpeg. */
export function encodeCommand(args: string[]): [string, string[]] {
  return ["nice", ["-n", "15", ffmpegPath, ...args]];
}

export function runProcess(command: string, args: string[], signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError(command, signal));
    const proc = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    const kill = () => proc.kill("SIGKILL");
    signal.addEventListener("abort", kill, { once: true });
    proc.stdout.on("data", (c: Buffer) => out.push(c));
    proc.stderr.on("data", (c: Buffer) => {
      err = (err + c.toString("utf8")).slice(-4000);
    });
    proc.on("error", (e) => {
      signal.removeEventListener("abort", kill);
      reject(e);
    });
    proc.on("close", (code) => {
      signal.removeEventListener("abort", kill);
      if (code === 0) resolve(Buffer.concat(out).toString("utf8"));
      else if (signal.aborted) reject(abortError(command, signal));
      else reject(new Error(`${command} exited with ${code}: ${err}`));
    });
  });
}

function abortError(command: string, signal: AbortSignal): Error {
  return new Error(`${command} stopped: ${String(signal.reason)}`);
}

/** Reads display size, so anamorphic sources get square-pixel renditions. */
export async function probeSource(path: string, signal: AbortSignal): Promise<SourceInfo> {
  const json = await runProcess(
    ffprobePath,
    ["-v", "error", "-show_streams", "-of", "json", path],
    signal
  );
  const streams =
    (JSON.parse(json) as { streams?: Array<Record<string, string | number | undefined>> }).streams ?? [];
  const v = streams.find((x) => x.codec_type === "video");
  const codedWidth = Number(v?.width);
  const height = Number(v?.height);
  if (!v || !codedWidth || !height) throw new Error("no video stream");
  const [sarN, sarD] = String(v.sample_aspect_ratio ?? "1:1").split(":").map(Number);
  const sar = sarN > 0 && sarD > 0 ? sarN / sarD : 1;
  const matrix = String(v.color_space ?? "unknown");
  return {
    width: Math.round(codedWidth * sar),
    height,
    fps: parseFrameRate(v.r_frame_rate as string) ?? parseFrameRate(v.avg_frame_rate as string) ?? 30,
    hasAudio: streams.some((x) => x.codec_type === "audio"),
    colorTagged: matrix !== "unknown" && matrix !== "unspecified",
    hdr: ["smpte2084", "arib-std-b67"].includes(String(v.color_transfer)),
  };
}

const defaultTools: HlsTools = {
  async download(url, path, signal) {
    const res = await fetch(url, { signal });
    if (!res.ok || !res.body) throw new Error(`playback download failed: ${res.status}`);
    await pipeline(
      Readable.fromWeb(res.body as unknown as WebReadableStream),
      createWriteStream(path),
      { signal }
    );
  },
  probe: probeSource,
  async encode(args, signal) {
    await runProcess(...encodeCommand(args), signal);
  },
};
