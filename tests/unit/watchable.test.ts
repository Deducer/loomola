import { describe, expect, it } from "vitest";
import {
  isWatchable,
  playbackKeyFor,
  summaryPlaceholderFor,
  transcriptPlaceholderFor,
} from "@/lib/playback/watchable";

const r = (o = {}) => ({
  status: "transcribing",
  playbackMp4Key: null as string | null,
  r2CompositeKey: "a/composite.mp4" as string | null,
  ...o,
});

describe("playbackKeyFor", () => {
  it("plays an MP4 composite while the transcript is still being made", () => {
    expect(playbackKeyFor(r())).toBe("a/composite.mp4");
    expect(playbackKeyFor(r({ status: "processing" }))).toBe("a/composite.mp4");
  });

  it("plays an MP4 composite even if the pipeline failed", () => {
    expect(playbackKeyFor(r({ status: "failed" }))).toBe("a/composite.mp4");
  });

  it("prefers playback.mp4 once it exists", () => {
    expect(playbackKeyFor(r({ playbackMp4Key: "a/playback.mp4" }))).toBe(
      "a/playback.mp4"
    );
    expect(
      playbackKeyFor(
        r({ status: "failed", playbackMp4Key: "a/playback.mp4", r2CompositeKey: "a/composite.webm" })
      )
    ).toBe("a/playback.mp4");
  });

  it("makes a WebM composite wait for playback.mp4", () => {
    expect(playbackKeyFor(r({ r2CompositeKey: "a/composite.webm" }))).toBeNull();
    expect(
      playbackKeyFor(r({ status: "failed", r2CompositeKey: "a/composite.webm" }))
    ).toBeNull();
  });

  it("keeps today's behaviour for a ready recording", () => {
    expect(
      playbackKeyFor(r({ status: "ready", r2CompositeKey: "a/composite.webm" }))
    ).toBe("a/composite.webm");
    expect(playbackKeyFor(r({ status: "ready" }))).toBe("a/composite.mp4");
    expect(
      playbackKeyFor(r({ status: "ready", playbackMp4Key: "a/playback.mp4" }))
    ).toBe("a/playback.mp4");
    expect(playbackKeyFor(r({ status: "ready", r2CompositeKey: null }))).toBeNull();
  });

  it("never plays an upload that has not finished", () => {
    expect(playbackKeyFor(r({ status: "uploading" }))).toBeNull();
    expect(
      playbackKeyFor(r({ status: "uploading", playbackMp4Key: "a/playback.mp4" }))
    ).toBeNull();
  });

  it("has nothing to play when no file was ever uploaded", () => {
    expect(playbackKeyFor(r({ status: "failed", r2CompositeKey: null }))).toBeNull();
    expect(playbackKeyFor(r({ r2CompositeKey: null }))).toBeNull();
  });

  it("treats the extension case-insensitively", () => {
    expect(playbackKeyFor(r({ r2CompositeKey: "a/composite.MP4" }))).toBe(
      "a/composite.MP4"
    );
  });
});

describe("isWatchable", () => {
  it("is true exactly when there is a key to play", () => {
    expect(isWatchable(r())).toBe(true);
    expect(isWatchable(r({ status: "failed" }))).toBe(true);
    expect(isWatchable(r({ r2CompositeKey: "a/composite.webm" }))).toBe(false);
    expect(isWatchable(r({ status: "uploading" }))).toBe(false);
    expect(isWatchable(r({ status: "failed", r2CompositeKey: null }))).toBe(false);
  });

  it("flips when playback.mp4 lands for a WebM upload", () => {
    const webm = { status: "transcribing", playbackMp4Key: null, r2CompositeKey: "a/composite.webm" };
    expect(isWatchable(webm)).toBe(false);
    expect(isWatchable({ ...webm, playbackMp4Key: "a/playback.mp4" })).toBe(true);
  });
});

describe("transcriptPlaceholderFor", () => {
  it("says the transcript is coming while the pipeline runs", () => {
    expect(transcriptPlaceholderFor("transcribing", false)).toBe("Transcript in progress");
    expect(transcriptPlaceholderFor("processing", false)).toBe("Transcript in progress");
    expect(transcriptPlaceholderFor("uploading", false)).toBe("Transcript in progress");
  });

  it("says it is unavailable once the pipeline failed without one", () => {
    expect(transcriptPlaceholderFor("failed", false)).toBe("Transcript unavailable");
  });

  it("stays out of the way when there is a transcript or the recording is ready", () => {
    expect(transcriptPlaceholderFor("transcribing", true)).toBeNull();
    expect(transcriptPlaceholderFor("failed", true)).toBeNull();
    expect(transcriptPlaceholderFor("ready", false)).toBeNull();
    expect(transcriptPlaceholderFor("ready", true)).toBeNull();
  });
});

describe("summaryPlaceholderFor", () => {
  it("says the summary is coming while the pipeline runs", () => {
    expect(summaryPlaceholderFor("transcribing", false)).toBe("Summary in progress");
    expect(summaryPlaceholderFor("processing", false)).toBe("Summary in progress");
  });

  it("keeps saying so through the AI phase, once the transcript exists", () => {
    // persist.ts writes the transcript, then moves to "processing".
    expect(transcriptPlaceholderFor("processing", true)).toBeNull();
    expect(summaryPlaceholderFor("processing", false)).toBe("Summary in progress");
  });

  it("says it is unavailable when the pipeline failed after the transcript", () => {
    expect(transcriptPlaceholderFor("failed", true)).toBeNull();
    expect(summaryPlaceholderFor("failed", false)).toBe("Summary unavailable");
  });

  it("stays out of the way once there is a summary", () => {
    expect(summaryPlaceholderFor("processing", true)).toBeNull();
    expect(summaryPlaceholderFor("failed", true)).toBeNull();
    expect(summaryPlaceholderFor("ready", true)).toBeNull();
  });

  it("shows nothing for a ready recording that has no summary", () => {
    expect(summaryPlaceholderFor("ready", false)).toBeNull();
  });
});
