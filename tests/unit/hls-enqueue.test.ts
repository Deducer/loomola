import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({ enqueue: vi.fn(), set: vi.fn() }));
vi.mock("node:child_process", () => ({
  spawn: () => {
    const p = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), stdout: new EventEmitter() });
    queueMicrotask(() => {
      p.stdout.emit("data", Buffer.from(JSON.stringify({ format: { duration: "5" }, streams: [{ codec_type: "video", width: 640, height: 360 }] })));
      p.emit("close", 0);
    });
    return p;
  },
}));
vi.mock("@/db", () => ({
  db: {
    update: () => ({ set: (v: unknown) => { s.set(v); return { where: async () => {} }; } }),
    transaction: async (fn: (tx: unknown) => Promise<void>) =>
      fn({
        delete: () => ({ where: async () => {} }),
        update: () => ({ set: (v: unknown) => { s.set(v); return { where: async () => {} }; } }),
      }),
  },
}));
vi.mock("@/db/queries/recording-clips", () => ({
  appendClipBlockReason: () => null,
  getAppendClipTarget: async () => ({ id: "m1", status: "processing", r2CompositeKey: "a/composite.mp4", durationSeconds: "5" }),
  getAppendClipSource: async () => ({ id: "m2", status: "ready", r2CompositeKey: "b/composite.mp4", durationSeconds: "5" }),
}));
vi.mock("@/lib/r2/presigned-get", () => ({ presignGet: async () => "u" }));
vi.mock("@/lib/r2/upload-bytes", () => ({ uploadFile: async () => {} }));
vi.mock("@/lib/review/probe-fps", () => ({ probeFps: async () => null }));
vi.mock("@/lib/queue/boss", () => ({ enqueueHlsRenditions: s.enqueue }));

import { runAppendClipJob } from "@/lib/queue/jobs/append-clip";
import { runTranscodePlaybackJob } from "@/lib/queue/jobs/transcode-playback";
const data = { mediaObjectId: "m1", compositeKey: "a/composite.mp4" };

beforeEach(() => {
  s.enqueue.mockReset();
  s.set.mockReset();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("transcode -> HLS", () => {
  it("enqueues after playback.mp4 is saved", async () => {
    await runTranscodePlaybackJob(data);
    expect(s.enqueue).toHaveBeenCalledWith(data);
    expect(s.set.mock.invocationCallOrder[0]).toBeLessThan(s.enqueue.mock.invocationCallOrder[0]);
  });
  it("an enqueue failure never fails the transcode", async () => {
    s.enqueue.mockRejectedValue(new Error("queue down"));
    await expect(runTranscodePlaybackJob(data)).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalled();
  });
});

describe("append", () => {
  it("clears the old renditions with the new composite key", async () => {
    await runAppendClipJob({ targetId: "m1", clipId: "m2", ownerId: "o" });
    expect(s.set).toHaveBeenCalledWith(expect.objectContaining({ r2CompositeKey: expect.stringContaining("a/edits/"), hls: null }));
  });
});
