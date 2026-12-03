import { describe, expect, it } from "vitest";
import { preferNativeHls, StartWatch } from "@/lib/playback/engine";

describe("preferNativeHls", () => {
  it("is native on Safari and every iOS browser (all WebKit, vendor Apple)", () => {
    expect(preferNativeHls({ vendor: "Apple Computer, Inc.", nativeHls: "maybe" })).toBe(true);
  });
  it("is not native on Chromium, which also answers maybe", () => {
    expect(preferNativeHls({ vendor: "Google Inc.", nativeHls: "maybe" })).toBe(false);
  });
  it("is not native on Firefox, or on a WebKit without HLS", () => {
    expect(preferNativeHls({ vendor: "", nativeHls: "" })).toBe(false);
    expect(preferNativeHls({ vendor: "Apple Computer, Inc.", nativeHls: "" })).toBe(false);
  });
});

describe("StartWatch", () => {
  const run = (w: StartWatch, from: number, to: number, seen: (s: number) => string, counts = true) => {
    for (let s = from; s <= to; s++) if (w.tick(s * 1000, seen(s), counts)) return s;
    return null;
  };
  it("gives up after 15 s with nothing arriving", () => {
    expect(run(new StartWatch(0), 1, 60, () => "")).toBe(15);
  });
  it("waits while bytes arrive, and 15 s after they stop", () => {
    expect(run(new StartWatch(0), 1, 60, (s) => String(Math.min(s, 20)))).toBe(35);
  });
  it("has a ceiling even when bytes keep arriving", () => {
    expect(run(new StartWatch(0), 1, 200, String)).toBe(120);
  });
  it("does not count hidden, offline or not-requested time, or sleep", () => {
    const w = new StartWatch(0);
    expect(run(w, 1, 60, () => "", false)).toBeNull();
    expect(w.tick(3_600_000, "", true)).toBe(false);
    expect(run(w, 3601, 3700, () => "")).toBe(3613);
  });
});
