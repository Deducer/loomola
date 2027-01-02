import { spawn } from "node:child_process";
import type { Finding } from "./model";

function mediaTool(tool: "ffmpeg" | "ffprobe", args: string[]) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(
      (tool === "ffmpeg"
        ? process.env.FFMPEG_PATH
        : process.env.FFPROBE_PATH) || tool,
      args,
      { timeout: 50 * 60 * 1000, stdio: ["ignore", "pipe", "pipe"] },
    );
    let log = "";
    // Keep bounded diagnostics in memory. Never log a signed input URL.
    const capture = (data: Buffer) => {
      log = (log + data.toString()).slice(-256000);
    };
    child.stderr.on("data", capture);
    child.stdout.on("data", capture);
    child.once("error", () => reject(new Error("Media tool unavailable")));
    child.once("close", (code) =>
      code === 0
        ? resolve(log)
        : reject(new Error("Client copy processing failed")),
    );
  });
}
export type Stream = {
  codec_type: string;
  start_time?: string;
  duration?: string;
};
export function qualityChecks(log: string, streams: Stream[]): Finding[] {
  const checks: Finding[] = [];
  const video = streams.find((x) => x.codec_type === "video"),
    audio = streams.find((x) => x.codec_type === "audio");
  if (!audio) checks.push({ at: 0, detail: "No audio track" });
  else {
    const offset = Number(audio.start_time) - Number(video?.start_time);
    if (Math.abs(offset) > 0.2)
      checks.push({
        at: 0,
        detail:
          "Audio and picture start " + Math.abs(offset).toFixed(2) + "s apart",
      });
    const endDelta = Math.abs(
      Number(audio.duration) +
        Number(audio.start_time) -
        Number(video?.duration) -
        Number(video?.start_time),
    );
    if (endDelta > 0.4)
      checks.push({
        at: Math.max(
          0,
          Math.min(Number(audio.duration), Number(video?.duration)) - 3,
        ),
        detail: "Audio and picture end " + endDelta.toFixed(2) + "s apart",
      });
  }
  for (const m of log.matchAll(/(freeze|silence)_start:\s*(-?[\d.e+-]+)/g)) {
    const at = Number(m[2]);
    if (!Number.isFinite(at)) continue;
    checks.push({
      at: Math.max(0, at),
      detail:
        m[1] === "freeze"
          ? "Still picture for at least 2s"
          : "Quiet audio for at least 4s",
    });
  }
  return checks.sort((a, b) => a.at - b.at).slice(0, 40);
}
export async function renderCut(
  source: string,
  start: number,
  end: number,
  file: string,
  poster: string,
) {
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    end <= start ||
    start < 0
  )
    throw new Error("Invalid selection");
  // Trim decoded samples on the input timeline before encoding. A keyframe
  // seek or stream copy could retain pictures from before the in point.
  const bounds = "start=" + start + ":end=" + end;
  await mediaTool("ffmpeg", [
    "-nostdin",
    "-v",
    "error",
    "-y",
    "-i",
    source,
    "-map",
    "0:v:0",
    "-map",
    "0:a:0?",
    "-map_metadata",
    "-1",
    "-map_chapters",
    "-1",
    "-vf",
    "trim=" +
      bounds +
      ",setpts=PTS-" +
      start +
      "/TB,scale=w='min(1920,iw)':h='min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    "-af",
    "atrim=" + bounds + ",asetpts=PTS-" + start + "/TB",
    "-t",
    String(end - start),
    "-fps_mode",
    "vfr",
    "-c:v",
    "libx264",
    "-threads",
    "2",
    "-preset",
    "veryfast",
    "-crf",
    "21",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "160k",
    "-movflags",
    "+faststart",
    file,
  ]);
  const info = JSON.parse(
    await mediaTool("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration:stream=codec_type,start_time,duration",
      "-of",
      "json",
      file,
    ]),
  );
  const duration = Number(info.format.duration);
  if (
    !Number.isFinite(duration) ||
    duration <= 0 ||
    duration > end - start + 0.25 ||
    !info.streams.some((s: Stream) => s.codec_type === "video")
  )
    throw new Error("Unexpected export length");
  await mediaTool("ffmpeg", [
    "-nostdin",
    "-v",
    "error",
    "-y",
    "-i",
    file,
    "-frames:v",
    "1",
    "-vf",
    "scale=960:-2",
    poster,
  ]);
  const log = await mediaTool("ffmpeg", [
    "-hide_banner",
    "-nostats",
    "-nostdin",
    "-threads",
    "2",
    "-i",
    file,
    "-vf",
    "scale=320:-2,fps=8,freezedetect=n=-50dB:d=2",
    "-af",
    "silencedetect=noise=-45dB:d=4",
    "-f",
    "null",
    "-",
  ]);
  return { duration, checks: qualityChecks(log, info.streams) };
}
