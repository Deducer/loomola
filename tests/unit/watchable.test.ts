import { describe, expect, it } from "vitest";
import {
  isReadyComplete,
  isWatchable,
  playbackKeyFor,
  summaryPlaceholderFor,
  transcriptPlaceholderFor,
  waitingNoticeFor,
} from "@/lib/playback/watchable";

const r = (o = {}) => ({
  status: "transcribing",
  playbackMp4Key: null as string | null,
  r2CompositeKey: "a/composite.mp4" as string | null,
  ...o,
});

describe("playbackKeyFor", () => {
  it("makes an uploaded MP4 wait for playback.mp4: it may be ProRes or HEVC", () => {
    expect(playbackKeyFor(r())).toBeNull();
    expect(playbackKeyFor(r({ status: "processing" }))).toBeNull();
  });

  it("plays a composite we encoded ourselves (appended clip) straight away", () => {
    const own = "a/edits/composite-1764720000000.mp4";
    for (const status of ["transcribing", "processing", "failed"]) {
      expect(playbackKeyFor(r({ status, r2CompositeKey: own }))).toBe(own);
    }
    expect(playbackKeyFor(r({ status: "uploading", r2CompositeKey: own }))).toBeNull();
    expect(playbackKeyFor(r({ r2CompositeKey: "a/edits/composite.mp4" }))).toBeNull();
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
    expect(playbackKeyFor(r({ status: "failed", r2CompositeKey: "a/composite.MP4" }))).toBe(
      "a/composite.MP4"
    );
  });
});

describe("isWatchable", () => {
  it("is true exactly when there is a key to play", () => {
    expect(isWatchable(r())).toBe(false);
    expect(isWatchable(r({ playbackMp4Key: "a/playback.mp4" }))).toBe(true);
    expect(isWatchable(r({ status: "failed" }))).toBe(true);
    expect(isWatchable(r({ r2CompositeKey: "a/composite.webm" }))).toBe(false);
    expect(isWatchable(r({ status: "uploading" }))).toBe(false);
    expect(isWatchable(r({ status: "failed", r2CompositeKey: null }))).toBe(false);
  });

  it.each(["a/composite.webm", "a/composite.mp4"])("flips when playback.mp4 lands for %s", (key) => {
    const upload = { status: "transcribing", playbackMp4Key: null, r2CompositeKey: key };
    expect(isWatchable(upload)).toBe(false);
    expect(isWatchable({ ...upload, playbackMp4Key: "a/playback.mp4" })).toBe(true);
  });
});

describe("isReadyComplete", () => {
  const done = { type: "video", hasAiOutputs: true, hasThumbnail: true, hasPlayback: true };

  it("keeps a video out of ready until playback.mp4 exists", () => {
    // Ready is what lets a visitor be served the composite, and a recorder's
    // composite is the raw capture: native screen size, tens of Mbps.
    expect(isReadyComplete(done)).toBe(true);
    expect(isReadyComplete({ ...done, hasPlayback: false })).toBe(false);
  });

  it("still needs the AI outputs and the thumbnail", () => {
    expect(isReadyComplete({ ...done, hasAiOutputs: false })).toBe(false);
    expect(isReadyComplete({ ...done, hasThumbnail: false })).toBe(false);
  });

  it("asks nothing about playback of an audio note", () => {
    expect(isReadyComplete({ ...done, type: "audio", hasPlayback: false })).toBe(true);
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

describe("waitingNoticeFor", () => {
  const INTERNAL = /transcri|\bAI\b|processing|upload|pipeline|owner|dashboard/i;

  it("tells a visitor the video is nearly there, without our status words", () => {
    for (const status of ["uploading", "transcribing", "processing"]) {
      const notice = waitingNoticeFor(status, false);
      expect(notice.label).toBe("Almost ready");
      expect(notice.title).toBe("This video is almost ready");
      expect(notice.failed).toBe(false);
      // The page keeps checking for hours, but never promise "no need to refresh".
      expect(notice.detail).not.toMatch(/refresh/i);
      expect(`${notice.label} ${notice.title} ${notice.detail}`).not.toMatch(INTERNAL);
    }
  });

  it("gives a visitor a plain line when the video cannot be shown", () => {
    const notice = waitingNoticeFor("failed", false);
    expect(notice.failed).toBe(true);
    expect(notice.label).toBe("Unavailable");
    expect(`${notice.title} ${notice.detail}`).not.toMatch(INTERNAL);
    // Not "the owner has been notified": that is only true with mail set up.
    expect(notice.detail).not.toMatch(/notified/);
  });

  it("tells the owner what is actually happening", () => {
    expect(waitingNoticeFor("uploading", true).title).toBe("Uploading");
    // Past upload, an unwatchable video is waiting for playback.mp4.
    expect(waitingNoticeFor("transcribing", true).title).toBe("Preparing the playable copy");
    expect(waitingNoticeFor("processing", true).title).toBe("Preparing the playable copy");
    expect(waitingNoticeFor("processing", true).label).toBe("processing");
    expect(waitingNoticeFor("failed", true)).toMatchObject({ title: "Processing failed", failed: true });
  });
});
