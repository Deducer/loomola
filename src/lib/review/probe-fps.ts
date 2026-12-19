import { spawn } from "node:child_process";
import { parseFrameRate } from "./frames";

const ffprobePath = process.env.FFPROBE_PATH ?? "ffprobe";

/**
 * Frame rate of the first video stream for frame-accurate review timecodes.
 * r_frame_rate (the stream's base rate) is preferred: for a constant-rate
 * film draft it equals avg_frame_rate, and for variable-rate screen captures
 * it's the capture rate (60) where the average (say 23.4) matches no real
 * frame. MediaRecorder webms report 1000/1 there, which sanitizeFps rejects,
 * so those fall back to the average, then to null.
 */
export function probeFps(url: string): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const args = [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=avg_frame_rate,r_frame_rate",
      "-of",
      "json",
      url,
    ];
    const proc = spawn(ffprobePath, args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    proc.stdout.on("data", (c) => chunks.push(c));
    proc.on("error", reject);
    const timer = setTimeout(() => proc.kill("SIGKILL"), 60_000);
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`ffprobe exited with ${code}`));
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          streams?: Array<{ avg_frame_rate?: string; r_frame_rate?: string }>;
        };
        const stream = parsed.streams?.[0];
        resolve(parseFrameRate(stream?.r_frame_rate) ?? parseFrameRate(stream?.avg_frame_rate));
      } catch (err) {
        reject(err);
      }
    });
  });
}

export type VideoInfo = { width: number; height: number; fps: number | null; hasAudio: boolean };

/** Frame size, rate and whether there's sound, for describing the file to
 *  an editor (FCPXML). Header-only read over the signed URL. The size is as
 *  displayed: a phone clip is stored sideways with a rotation tag. */
export function probeVideoInfo(url: string): Promise<VideoInfo> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      ffprobePath,
      ["-v", "error", "-show_entries", "stream=codec_type,width,height,avg_frame_rate,r_frame_rate:stream_side_data=rotation", "-of", "json", url],
      { stdio: ["ignore", "pipe", "pipe"] }
    );
    const chunks: Buffer[] = [];
    proc.stdout.on("data", (c) => chunks.push(c));
    proc.on("error", reject);
    const timer = setTimeout(() => proc.kill("SIGKILL"), 30_000);
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`ffprobe exited with ${code}`));
      try {
        const streams =
          (JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            streams?: Array<{ codec_type?: string; width?: number; height?: number; avg_frame_rate?: string; r_frame_rate?: string; side_data_list?: Array<{ rotation?: number }> }>;
          }).streams ?? [];
        const v = streams.find((s) => s.codec_type === "video");
        if (!v?.width || !v.height) return reject(new Error("no video stream"));
        const rotation = v.side_data_list?.find((d) => d.rotation != null)?.rotation ?? 0;
        const sideways = Math.abs(rotation) % 180 === 90;
        resolve({
          width: sideways ? v.height : v.width,
          height: sideways ? v.width : v.height,
          fps: parseFrameRate(v.r_frame_rate) ?? parseFrameRate(v.avg_frame_rate),
          hasAudio: streams.some((s) => s.codec_type === "audio"),
        });
      } catch (err) {
        reject(err);
      }
    });
  });
}
