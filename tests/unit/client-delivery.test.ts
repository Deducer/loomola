import { describe, it, expect } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm } from "node:fs/promises";
import { visible, presets, requestSchema } from "@/lib/delivery/model";
import { qualityChecks, renderCut } from "@/lib/delivery/render";

describe("client delivery boundaries", () => {
  it("allows private drafts only for the owner and expires every path", () => {
    for (const owner of [true, false]) {
      for (const state of ["revoked", "failed", "rendering"])
        expect(visible(state, new Date(100), owner, 1)).toBe(false);
      expect(visible("draft", new Date(100), owner, 1)).toBe(owner);
      expect(visible("live", new Date(100), owner, 1)).toBe(true);
      expect(visible("live", new Date(100), owner, 100)).toBe(false);
    }
  });
  it("requires a recipient for discussion and rejects unsafe destinations or client-supplied storage", () => {
    const valid = {
      preset: "update",
      title: "Walkthrough",
      intro: "",
      days: 7,
      recipient: "viewer@example.test",
      feedback: true,
      generateText: false,
      start: 0,
      end: 1,
      button: null,
    };
    expect(requestSchema.safeParse(valid).success).toBe(true);
    for (const invalid of [
      { recipient: null },
      { end: 0 },
      { start: 2 },
      { days: 0 },
      { days: 91 },
      { source: "other" },
      { button: { url: "http://example.test", label: "Open" } },
    ]) {
      expect(requestSchema.safeParse({ ...valid, ...invalid }).success).toBe(
        false,
      );
    }
    expect(
      presets.update.named &&
        presets.training.feedback &&
        !presets.prospect.feedback,
    ).toBe(true);
  });
  it("flags missing audio, stream offsets, long pauses and stills", () => {
    expect(qualityChecks("", [])[0].detail).toMatch(/No audio/);
    const warnings = qualityChecks("freeze_start: 5.5\nsilence_start: 1.2", [
      { codec_type: "audio", start_time: "0.7", duration: "9" },
      { codec_type: "video", start_time: "0", duration: "11" },
    ]);
    expect(warnings.map((x) => x.at)).toEqual([0, 1.2, 5.5, 6]);
  });
});
const available =
  spawnSync("ffmpeg", ["-version"]).status === 0 &&
  spawnSync("ffprobe", ["-version"]).status === 0;
it.skipIf(!available)(
  "exports only the green middle frames, a new poster and silent middle audio",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "delivery-test-"));
    const input = join(dir, "input.mp4"),
      out = join(dir, "cut.mp4"),
      poster = join(dir, "cut.jpg");
    try {
      const colors = ["red", "green", "blue"].flatMap((c) => [
        "-f",
        "lavfi",
        "-i",
        "color=c=" + c + ":s=160x90:d=1:r=10",
      ]);
      execFileSync("ffmpeg", [
        "-v",
        "error",
        ...colors,
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=880:duration=3",
        "-filter_complex",
        "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v];[3:a]volume=enable='between(t,0.9,2.1)':volume=0[a]",
        "-map",
        "[v]",
        "-map",
        "[a]",
        "-metadata",
        "title=private original",
        "-c:v",
        "libx264",
        "-g",
        "100",
        input,
      ]);
      const result = await renderCut(input, 1, 2, out, poster);
      expect(result.duration).toBeCloseTo(1, 1);
      for (const path of [out, poster]) {
        const pixels = execFileSync("ffmpeg", [
          "-v",
          "error",
          "-i",
          path,
          "-vf",
          "scale=1:1",
          "-f",
          "rawvideo",
          "-pix_fmt",
          "rgb24",
          "-",
        ]);
        expect(pixels.length).toBe(path === out ? 30 : 3);
        for (let i = 0; i < pixels.length; i += 3) {
          expect(pixels[i + 1]).toBeGreaterThan(90);
          expect(pixels[i] + pixels[i + 2]).toBeLessThan(40);
        }
      }
      const audio = execFileSync("ffmpeg", [
        "-v",
        "error",
        "-i",
        out,
        "-map",
        "0:a",
        "-f",
        "s16le",
        "-",
      ]);
      expect(audio.length).toBeGreaterThan(40000);
      expect(audio.every((n) => n === 0)).toBe(true);
      expect(
        execFileSync("ffprobe", [
          "-v",
          "error",
          "-show_format",
          out,
        ]).toString(),
      ).not.toContain("private original");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  30000,
);
