import { describe, expect, it } from "vitest";
import { formatTrimTime, spriteCrops, trimPosition } from "@/lib/viewer/trim-timeline";

describe("visual trim", () => {
  const cut = { start: 2, end: 5 };
  const frame = 1 / 24;

  it("allows an existing cut to expand back to the full source", () => {
    expect(trimPosition("start", -3, cut, 8, frame)).toBe(0);
    expect(trimPosition("end", 15, cut, 8, frame)).toBe(8);
  });

  it("stops crossed handles one frame apart", () => {
    expect(trimPosition("start", 7, cut, 8, frame)).toBeCloseTo(5 - frame);
    expect(trimPosition("end", 0, cut, 8, frame)).toBeCloseTo(2 + frame);
  });

  it("keeps scrubbing inside the selection with subsecond precision", () => {
    expect(trimPosition("playhead", 0, cut, 8, frame)).toBe(2);
    expect(trimPosition("playhead", 2 + frame, cut, 8, frame)).toBe(2 + frame);
    expect(trimPosition("playhead", 10, cut, 8, frame)).toBe(5);
  });

  it("preserves a short clip even when it is shorter than one frame", () => {
    const short = { start: 0, end: 0.02 };
    expect(trimPosition("start", 1, short, 0.02, frame)).toBe(0);
    expect(trimPosition("end", 0, short, 0.02, frame)).toBe(0.02);
  });

  it("rounds time labels across seconds, minutes and hours", () => {
    expect(formatTrimTime(1.234)).toBe("0:01.23");
    expect(formatTrimTime(59.999)).toBe("1:00.00");
    expect(formatTrimTime(3601.56)).toBe("1:00:01.56");
  });

  it("reads sprite tile coordinates and keeps query strings intact", () => {
    const url = "https://example.test/previews.jpg?v=123";
    const cues = ["WEBVTT", "", "00:00:00.000 --> 00:00:02.000",
      url + "#xywh=0,0,160,90", "", "00:00:02.000 --> 00:00:04.000",
      url + "#xywh=160,0,160,90"];
    expect(spriteCrops(cues.join("\r\n"))).toEqual([
      { url, x: 0, y: 0, w: 160, h: 90 },
      { url, x: 160, y: 0, w: 160, h: 90 },
    ]);
    expect(spriteCrops("WEBVTT\n")).toEqual([]);
  });
});
