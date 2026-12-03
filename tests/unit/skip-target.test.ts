import { describe, expect, it } from "vitest";
import { skipTarget } from "@/lib/playback/skip-target";

const b = { current: 10, delta: 6, duration: 100, trimStart: null, trimEnd: null };

describe("skipTarget", () => {
  it("moves by delta", () => {
    expect(skipTarget(b)).toBe(16);
  });

  it("stops at the start and at the end of the video", () => {
    expect(skipTarget({ ...b, current: 2, delta: -6 })).toBe(0);
    expect(skipTarget({ ...b, current: 98 })).toBe(100);
  });

  it("stops at the trim start going back", () => {
    expect(skipTarget({ ...b, current: 22, delta: -6, trimStart: 20 })).toBe(20);
  });

  it("parks just before the trim end going forward, like the timeupdate guard", () => {
    expect(skipTarget({ ...b, current: 48, trimEnd: 50 })).toBeCloseTo(49.95);
  });

  it("treats a trim of 0 as no trim", () => {
    expect(skipTarget({ ...b, current: 2, delta: -6, trimStart: 0 })).toBe(0);
    expect(skipTarget({ ...b, current: 98, trimEnd: 0 })).toBe(100);
  });

  it("does not cap at the end when the duration is unknown", () => {
    expect(skipTarget({ ...b, duration: Infinity })).toBe(16);
    expect(skipTarget({ ...b, duration: 0 })).toBe(16);
    expect(skipTarget({ ...b, duration: NaN })).toBe(16);
  });

  it("still honours the trim end when the duration is unknown", () => {
    expect(skipTarget({ ...b, duration: Infinity, current: 48, trimEnd: 50 })).toBeCloseTo(49.95);
  });

  it("pulls a playhead that sits before the trim start up to it", () => {
    expect(skipTarget({ ...b, current: 5, trimStart: 20 })).toBe(20);
  });

  it("uses the nearer of the trim end and the duration", () => {
    expect(skipTarget({ ...b, current: 98, trimEnd: 120 })).toBe(100);
  });
});
