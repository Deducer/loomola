import { beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({
  rec: {} as Record<string, unknown>,
  transcript: null as { fullText: string } | null,
  ai: null as Record<string, unknown> | null,
  statuses: [] as string[],
  playback: vi.fn(),
  thumbnail: vi.fn(),
  transcription: vi.fn(),
  aiJobs: vi.fn(),
  flip: vi.fn(),
  blank: vi.fn(),
}));
vi.mock("@/lib/require-auth", () => ({ requireAuth: async () => ({ id: "u1" }) }));
vi.mock("@/db/queries/recordings", () => ({ getRecordingOwned: async () => s.rec }));
vi.mock("@/db/queries/transcripts", () => ({ getTranscriptByRecording: async () => s.transcript }));
vi.mock("@/db/queries/ai-outputs", () => ({
  getAiOutputByMedia: async () => s.ai,
  insertBlankAiOutput: s.blank,
  flipToReadyIfComplete: s.flip,
}));
vi.mock("@/lib/queue/boss", () => ({
  enqueuePlaybackTranscode: s.playback,
  enqueueThumbnail: s.thumbnail,
  enqueueTranscription: s.transcription,
}));
vi.mock("@/lib/queue/enqueue-processing", () => ({ enqueueAiJobs: s.aiJobs }));
vi.mock("@/lib/ai/client", () => ({ llmModelId: () => "model" }));
vi.mock("@/db", () => ({
  db: {
    update: () => ({
      set: (v: { status: string }) => ({
        where: async () => {
          s.statuses.push(v.status);
        },
      }),
    }),
  },
}));

import { POST } from "@/app/api/recordings/[id]/retry/route";

const VIDEO = {
  id: "m1",
  type: "video",
  status: "failed",
  r2CompositeKey: "a/composite.mp4",
  playbackMp4Key: null,
  compositeThumbnailKey: "a/thumbnail.jpg",
  r2MixedKey: null,
  r2MicKey: null,
  r2SystemaudioKey: null,
};
const AI = { titleSuggested: "T", summary: "S", chapters: [], actionItems: [] };
const retry = async () =>
  (await POST(new Request("http://x/"), { params: Promise.resolve({ id: "m1" }) })).json();

beforeEach(() => {
  for (const f of [s.playback, s.thumbnail, s.transcription, s.aiJobs, s.flip, s.blank]) f.mockReset();
  s.blank.mockResolvedValue({ titleSuggested: null, summary: null, chapters: null, actionItems: null });
  Object.assign(s, { rec: { ...VIDEO }, transcript: { fullText: "hello" }, ai: { ...AI }, statuses: [] });
});

describe("POST /api/recordings/:id/retry", () => {
  it("only makes the playable copy when that is all a video is missing", async () => {
    // The watchdog fails a video whose playback.mp4 never arrived; its AI
    // outputs are complete. Re-running them costs a model call and replaces
    // the title, summary and chapters.
    expect(await retry()).toEqual({ ok: true, stage: "ai" });
    expect(s.statuses).toEqual(["processing"]);
    expect(s.playback).toHaveBeenCalledWith({ mediaObjectId: "m1", compositeKey: "a/composite.mp4" });
    expect(s.aiJobs).not.toHaveBeenCalled();
    expect(s.thumbnail).not.toHaveBeenCalled();
    expect(s.flip).toHaveBeenCalledWith("m1");
  });

  it("re-runs the AI step when its outputs are incomplete, and leaves an existing playback.mp4 alone", async () => {
    s.rec = { ...VIDEO, playbackMp4Key: "a/playback.mp4", compositeThumbnailKey: null };
    s.ai = { ...AI, summary: null };
    await retry();
    expect(s.aiJobs).toHaveBeenCalledWith({ mediaObjectId: "m1" });
    expect(s.playback).not.toHaveBeenCalled();
    expect(s.thumbnail).toHaveBeenCalled();
  });

  it("creates the AI row when there is none", async () => {
    s.ai = null;
    await retry();
    expect(s.blank).toHaveBeenCalledWith("m1", "model");
    expect(s.aiJobs).toHaveBeenCalled();
  });

  it("queues the playable copy alongside a fresh transcription", async () => {
    s.transcript = null;
    expect(await retry()).toEqual({ ok: true, stage: "transcribe" });
    expect(s.statuses).toEqual(["transcribing"]);
    expect(s.transcription).toHaveBeenCalled();
    expect(s.playback).toHaveBeenCalled();
    expect(s.aiJobs).not.toHaveBeenCalled();
  });

  it("does not pay to transcribe a silent video again when only the playable copy is missing", async () => {
    // No speech: an empty transcript and finished (placeholder) AI outputs.
    s.transcript = { fullText: "" };
    expect(await retry()).toEqual({ ok: true, stage: "ai" });
    expect(s.transcription).not.toHaveBeenCalled();
    expect(s.aiJobs).not.toHaveBeenCalled();
    expect(s.playback).toHaveBeenCalled();
  });

  it("still transcribes a video whose transcript is empty and whose AI outputs never finished", async () => {
    s.transcript = { fullText: "" };
    s.ai = { ...AI, chapters: null };
    expect(await retry()).toEqual({ ok: true, stage: "transcribe" });
    expect(s.transcription).toHaveBeenCalled();
  });

  it("still transcribes an audio note with an empty transcript", async () => {
    s.rec = { ...VIDEO, type: "audio", r2CompositeKey: null, r2MixedKey: "a/mixed.m4a" };
    s.transcript = { fullText: "" };
    expect(await retry()).toEqual({ ok: true, stage: "transcribe" });
    expect(s.playback).not.toHaveBeenCalled();
  });

  it("never queues a transcode for an audio note", async () => {
    s.rec = { ...VIDEO, type: "audio", r2CompositeKey: null, r2MixedKey: "a/mixed.m4a" };
    expect(await retry()).toEqual({ ok: true, stage: "ready" });
    expect(s.playback).not.toHaveBeenCalled();
  });
});
