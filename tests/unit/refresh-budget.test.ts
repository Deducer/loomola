import { describe, expect, it } from "vitest";
import { RefreshBudget } from "@/lib/playback/refresh-budget";

const spent = () => {
  const b = new RefreshBudget();
  for (let i = 0; i < 3; i++) expect(b.take(0)).toBe(true);
  expect(b.take(0)).toBe(false);
  return b;
};

describe("RefreshBudget", () => {
  it("allows three refreshes in a row and then no more", () => {
    const b = spent();
    expect(b.take(0)).toBe(false);
  });

  it("starts over on Retry", () => {
    const b = spent();
    b.reset();
    expect(b.take(0)).toBe(true);
  });

  it("starts over once the video has really played on", () => {
    const b = spent();
    b.seeked(50);
    b.played(50.9, true);
    expect(b.take(0)).toBe(false);
    b.played(51.1, true);
    expect(b.take(0)).toBe(true);
  });

  it("does not count what had played before the failure", () => {
    const b = new RefreshBudget();
    for (let i = 0; i < 3; i++) {
      expect(b.take(50)).toBe(true);
      b.played(50.2, true); // the old source's last tick
    }
    expect(b.take(50)).toBe(false);
  });

  it("does not count a seek, or time while not playing, as progress", () => {
    const b = spent();
    b.seeked(50); // the restore after a refresh
    b.played(50, true);
    b.played(90, false); // seeking or paused
    b.seeked(90);
    b.played(90.2, true);
    expect(b.take(0)).toBe(false);
  });
});
