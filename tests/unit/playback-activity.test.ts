import { describe, it, expect } from "vitest";
import { merge, lengthOf, complete } from "@/lib/activity/coverage";
import { categories, reviewText } from "@/lib/delivery/privacy";
import { requestSchema } from "@/lib/delivery/model";
import {
  userPreferencesPatchSchema,
  DEFAULT_USER_PREFERENCES,
} from "@/lib/preferences/user-preferences";

describe("viewer activity", () => {
  it("clamps to the cut and ignores overlap and skips", () => {
    const spans = merge(
      [
        [80, 120],
        [4, 8],
        [40, 60],
        [30, 55],
        [60, 62],
        [60, 62],
      ],
      20,
      100,
    );
    expect(spans).toEqual([
      [30, 62],
      [80, 100],
    ]);
    expect(lengthOf(spans)).toBe(52);
    expect(complete(spans, 80, 100)).toBe(false);
  });
  it("requires both broad coverage and the end", () => {
    expect(complete([[0, 96]], 100, 100)).toBe(false);
    expect(complete([[90, 100]], 100, 100)).toBe(false);
    expect(complete([[2, 100]], 100, 100)).toBe(true);
    expect(complete([[0, 0.95]], 1, 1)).toBe(false);
  });
  it("keeps completion notifications opt in", () => {
    expect(DEFAULT_USER_PREFERENCES.notifyCompletion).toBe(false);
    expect(
      userPreferencesPatchSchema.safeParse({ notifyCompletion: true }).success,
    ).toBe(true);
  });
});
describe("sharing checks", () => {
  it("keeps recognized values out of findings", () => {
    const notes = reviewText({
      Title: "For demo@example.test",
      Transcript: "Password and verification code",
      Button: "https://example.test/?token=sample",
    });
    expect(notes).toHaveLength(3);
    expect(JSON.stringify(notes)).not.toMatch(/demo@|sample|verification code/);
    expect(categories("A short walkthrough")).toEqual([]);
  });
  it("does not group an open share into a private library", () => {
    const input = {
      title: "Video",
      preset: "training",
      intro: "",
      recipient: null,
      days: 7,
      feedback: false,
      library: true,
      button: null,
      start: 0,
      end: 20,
      generateText: false,
    };
    expect(requestSchema.safeParse(input).success).toBe(false);
    expect(
      requestSchema.safeParse({ ...input, recipient: "viewer@example.test" })
        .success,
    ).toBe(true);
  });
});
