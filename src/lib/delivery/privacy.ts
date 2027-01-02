import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { realpath, unlink } from "node:fs/promises";
import type { Finding } from "./model";
const run = promisify(execFile);

// Only category labels leave this module. Do not log recognized text,
// subprocess errors (which include stdout), or matched values.
export function categories(text: string) {
  const checks: [string, RegExp][] = [
    [
      "Sign-in or access details",
      /\b(?:pass(?:word|code)|secret|api[ _-]?key|access[ _-]?token|verification code|private key|one[- ]time code|bearer)\b|[?&](?:token|key|code|signature)=/i,
    ],
    ["Email address", /[\w.+-]{1,64}\s?@\s?[\w.-]{1,120}\.[a-z]{2,}/i],
    [
      "Possible payment or ID number",
      /\b(?:\d[ -]?){13,19}\b|\b\d{3}-\d{2}-\d{4}\b/,
    ],
    ["Phone number", /\b\d{3}[) .-]{1,3}\d{3}[ .-]\d{4}\b/],
  ];
  return checks
    .filter(([, pattern]) => pattern.test(text))
    .map(([label]) => label);
}

export function reviewText(fields: Record<string, string>) {
  return Object.entries(fields).flatMap(([field, value]) =>
    categories(value).map((label) => ({
      at: 0,
      detail: field + " · " + label,
    })),
  );
}

export async function screenCheck(file: string, dir: string, duration: number) {
  const findings: Finding[] = [];
  const interval = Math.max(4, Math.ceil(duration / 90));
  let samples = 0;
  try {
    // Some Tesseract builds cannot open a frame through macOS's /tmp symlink.
    const frameDir = await realpath(dir);
    const { stderr } = await run(
      process.env.FFMPEG_PATH ?? "ffmpeg",
      [
        "-hide_banner",
        "-nostdin",
        "-nostats",
        "-threads",
        "2",
        "-i",
        file,
        "-an",
        "-vf",
        "select='isnan(prev_selected_t)+gte(t-prev_selected_t," +
          interval +
          ")',showinfo,scale='min(iw,1600)':-2",
        "-fps_mode",
        "vfr",
        "-frames:v",
        "91",
        "-q:v",
        "2",
        join(frameDir, "sample-%03d.jpg"),
      ],
      { timeout: 300000, maxBuffer: 1024 * 1024 },
    );
    const stamps = Array.from(
      stderr.matchAll(/\bpts_time:\s*([\d.e+-]+)/g),
      (m) => Number(m[1]),
    ).slice(0, 91);
    if (!stamps.length || stamps.some((t) => !Number.isFinite(t)))
      throw new Error();
    const last = new Map<string, number>();
    for (const [i, at] of stamps.entries()) {
      const frame = join(
        frameDir,
        "sample-" + String(i + 1).padStart(3, "0") + ".jpg",
      );
      const { stdout } = await run(
        "tesseract",
        [frame, "stdout", "-l", "eng", "--psm", "11"],
        {
          timeout: 15000,
          maxBuffer: 512000,
          env: {
            NODE_ENV: process.env.NODE_ENV,
            PATH: process.env.PATH,
            OMP_THREAD_LIMIT: "1",
          },
        },
      );
      await unlink(frame);
      samples++;
      for (const label of categories(stdout)) {
        if ((last.get(label) ?? -2) !== i - 1)
          findings.push({ at, detail: "Screen · " + label });
        last.set(label, i);
      }
    }
    return { findings, samples, partial: false };
  } catch {
    return {
      findings: [
        ...findings,
        {
          at: 0,
          detail: "Screen scan incomplete. Review the full video manually.",
        },
      ],
      samples,
      partial: true,
    };
  }
}
