import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script, no types
import { dueLines, score } from "../../scripts/partner-replay.mjs";
// @ts-expect-error plain .mjs script, no types
import { wordsToLines } from "../../scripts/partner-replay-export.mjs";

describe("replay timing", () => {
  const lines = [{ seq: 1, endSec: 10 }, { seq: 2, endSec: 25 }, { seq: 3, endSec: 40 }];
  it("delivers a line only once the feed delay has passed", () => {
    expect(dueLines(lines, 0, 30, 8).due.map((l: { seq: number }) => l.seq)).toEqual([1]);
    expect(dueLines(lines, 1, 60, 8)).toMatchObject({ next: 3 });
  });
});

describe("score", () => {
  const key = [{ text: "Send the cut", timestamp_sec: 100 }, { text: "Book the room", timestamp_sec: 300 }];
  const noticed = [{ atSec: 140 }, { atSec: 200 }, { atSec: 500 }];
  it("counts recall, precision and delay from the grader's matches", () => {
    const result = score(noticed, key, [
      { noticed: 0, answerKey: 0, supportedByTranscript: true },
      { noticed: 1, answerKey: null, supportedByTranscript: false },
      { noticed: 2, answerKey: 0, supportedByTranscript: true },
    ]);
    expect(result).toMatchObject({
      answerKeyFound: 1, recall: 0.5, noticedSupported: 2, precision: 0.67, missed: ["Book the room"],
    });
    expect(result.medianSecondsAfterSaid).toBe(400);
  });
  it("ignores a match that points outside the answer key", () => {
    expect(score(noticed, key, [{ noticed: 0, answerKey: 9, supportedByTranscript: true }]).answerKeyFound).toBe(0);
  });
});

describe("wordsToLines", () => {
  const w = (word: string, start: number, speaker: number) => ({ word, start, end: start + 0.3, speaker });
  it("breaks on a new speaker, a sentence end and a long pause", () => {
    const lines = wordsToLines(
      [w("Replace", 0, 0), w("it.", 0.4, 0), w("Which", 1, 1), w("one", 1.4, 1), w("again", 5, 1)],
      new Set([0])
    );
    expect(lines.map((l: { text: string }) => l.text)).toEqual(["Replace it.", "Which one", "again"]);
    expect(lines.map((l: { source: string }) => l.source)).toEqual(["mic", "system", "system"]);
    expect(lines.map((l: { seq: number }) => l.seq)).toEqual([1, 2, 3]);
  });
});
