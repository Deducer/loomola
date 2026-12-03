import { describe, expect, it } from "vitest";
import { AUTO, ORIGINAL, qualityOptions } from "@/lib/playback/quality";
import { recoveryStep } from "@/lib/playback/recovery";

describe("qualityOptions", () => {
  it("lists Original, then renditions from large to small, then Auto", () => {
    expect(qualityOptions({ names: ["540", "720", "1080"], original: true, native: false })).toEqual([
      9999, 1080, 720, 540, 0,
    ]);
    expect([AUTO, ORIGINAL]).toEqual([0, 9999]);
  });
  it("native HLS stays automatic", () => {
    expect(qualityOptions({ names: ["540"], original: false, native: true })).toEqual([0]);
    expect(qualityOptions({ names: ["540"], original: true, native: true })).toEqual([9999, 0]);
  });
  it("leaves Original out when there is none", () => {
    expect(qualityOptions({ names: ["720", "540"], original: false, native: false })).toEqual([720, 540, 0]);
  });
});

describe("recoveryStep", () => {
  const first = { sinceLastMs: null, recovered: true };
  it("answers the first failure with one recovery", () => {
    expect(recoveryStep({ kind: "network", ...first })).toBe("reload");
    expect(recoveryStep({ kind: "media", ...first })).toBe("recover-media");
  });
  it("gives up at once on anything a retry cannot fix", () => {
    expect(recoveryStep({ kind: "other", ...first })).toBe("mp4");
  });
  it("falls back on a second failure within 30 s, whatever the kinds", () => {
    expect(recoveryStep({ kind: "network", sinceLastMs: 29_999, recovered: true })).toBe("mp4");
    expect(recoveryStep({ kind: "media", sinceLastMs: 5, recovered: true })).toBe("mp4");
  });
  it("recovers again later, when the last recovery worked", () => {
    expect(recoveryStep({ kind: "network", sinceLastMs: 30_000, recovered: true })).toBe("reload");
  });
  it("falls back when slow retries made the second failure late", () => {
    expect(recoveryStep({ kind: "network", sinceLastMs: 45_000, recovered: false })).toBe("mp4");
  });
});
