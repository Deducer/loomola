import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { presignGet } from "@/lib/r2/presigned-get";
import { uploadFile } from "@/lib/r2/upload-bytes";
import { db } from "@/db";
import { mediaObjects } from "@/db/schema";
import { and, eq, isNull } from "drizzle-orm";
import { probeFps } from "@/lib/review/probe-fps";
import { enqueueHlsRenditions } from "@/lib/queue/boss";
import { playbackKeyForComposite } from "@/lib/recordings/artifact-keys";
import { playbackArgs } from "@/lib/playback/ladder";
import { flipToReadyIfComplete } from "@/db/queries/ai-outputs";
import { probeSource } from "./hls-renditions";
import { APPEND_CLIP_JOB } from "./append-clip";

export const TRANSCODE_PLAYBACK_JOB = "transcode_playback";

export type TranscodePlaybackJobData = {
  mediaObjectId: string;
  compositeKey: string;
};

const ffmpegPath = process.env.FFMPEG_PATH ?? "ffmpeg";

export async function runTranscodePlaybackJob(
  data: TranscodePlaybackJobData
): Promise<void> {
  const inputUrl = await presignGet(data.compositeKey);
  const dir = await mkdtemp(join(tmpdir(), "loom-playback-"));
  const outputPath = join(dir, "playback.mp4");
  const playbackKey = playbackKeyForComposite(data.compositeKey);

  // An append may have replaced the composite while ffmpeg ran (or before a
  // retry): never overwrite or repoint playback with older footage.
  const isCurrent = and(
    eq(mediaObjects.id, data.mediaObjectId),
    eq(mediaObjects.r2CompositeKey, data.compositeKey)
  );
  const stillCurrent = async () =>
    (
      await db
        .select({ playback: mediaObjects.playbackMp4Key })
        .from(mediaObjects)
        .where(isCurrent)
        .limit(1)
    )[0];
  // A video is not ready without playback.mp4, and it is usually the last
  // piece to land (after the AI outputs and the thumbnail). Only from the
  // states that wait on it and never under an append's lock: this job can
  // also finish mid-append, or while a retry has the recording back in
  // 'transcribing' with its old AI outputs still in place.
  const markReady = () =>
    flipToReadyIfComplete(data.mediaObjectId, {
      from: ["processing", "failed"],
      appendJob: APPEND_CLIP_JOB,
    });
  // A second job for the same composite (owner retry, watchdog, a job the
  // queue revived after a deploy): never rewrite a file viewers may be
  // streaming. The first run may have died between saving it and the flip.
  // The renditions are not queued again here: with nothing to tell a pending
  // HLS job from a lost one, that would encode the whole ladder twice for
  // every long transcode the watchdog doubled.
  const alreadySaved = async () => {
    console.log(`[transcode-playback] ${playbackKey} already saved for ${data.mediaObjectId}`);
    await markReady();
  };

  try {
    const before = await stillCurrent();
    if (!before) {
      console.log(`[transcode-playback] dropped ${data.compositeKey}: no longer current`);
      return;
    }
    if (before.playback === playbackKey) return await alreadySaved();

    // The probe only refines the encode (level, bitrate ceiling for the size).
    // A file ffprobe can't describe may still transcode, so never stop on it.
    const source = await probeSource(inputUrl, AbortSignal.timeout(60_000)).catch((err) => {
      console.warn(`[transcode-playback] probe failed for ${data.mediaObjectId}:`, err);
      return null;
    });
    await ffmpegTranscodePlayback(playbackArgs({ input: inputUrl, output: outputPath, source }));

    const after = await stillCurrent();
    if (!after) {
      console.log(`[transcode-playback] dropped ${data.compositeKey}: no longer current`);
      return;
    }
    // Another encode of the same composite finished while this one ran.
    if (after.playback === playbackKey) return await alreadySaved();
    await uploadFile(playbackKey, outputPath, "video/mp4");

    const updated = await db
      .update(mediaObjects)
      .set({ playbackMp4Key: playbackKey })
      .where(isCurrent)
      .returning({ id: mediaObjects.id });
    if (updated.length === 0) {
      console.log(`[transcode-playback] not saved, ${data.compositeKey} is no longer current`);
      return;
    }

    // The thumbnail job probes the source; when that couldn't tell (browser
    // webm), the constant-rate-ish MP4 we just wrote usually can.
    const fps = await probeFps(outputPath).catch(() => null);
    if (fps != null) {
      await db
        .update(mediaObjects)
        .set({ fps: String(fps) })
        .where(and(isCurrent, isNull(mediaObjects.fps)));
    }

    console.log(`[transcode-playback] saved ${playbackKey} for ${data.mediaObjectId}`);

    // Best-effort: the MP4 above already plays, so this never fails the job.
    // Before the flip, which can throw (the retry settles it in alreadySaved)
    // and must not be what skips the renditions.
    try {
      await enqueueHlsRenditions(data);
    } catch (err) {
      console.error(`[transcode-playback] failed to enqueue HLS for ${data.mediaObjectId}:`, err);
    }
    await markReady();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function ffmpegTranscodePlayback(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { stdio: ["ignore", "ignore", "pipe"] });
    const errChunks: Buffer[] = [];
    proc.stderr.on("data", (chunk) => errChunks.push(chunk));
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code !== 0) {
        reject(
          new Error(
            `ffmpeg playback transcode exited with ${code}: ${Buffer.concat(errChunks).toString("utf8")}`
          )
        );
        return;
      }
      resolve();
    });
  });
}
