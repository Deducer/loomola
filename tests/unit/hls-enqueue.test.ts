import { EventEmitter } from "node:events";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({ enqueue: vi.fn(), set: vi.fn(), events: [] as string[], wheres: [] as unknown[], selectWheres: [] as unknown[], current: [] as unknown[], updated: [] as unknown[] }));
vi.mock("node:child_process", () => ({
  spawn: () => {
    const p = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), stdout: new EventEmitter() });
    queueMicrotask(() => {
      s.events.push("ffmpeg");
      p.stdout.emit("data", Buffer.from(JSON.stringify({ format: { duration: "5" }, streams: [{ codec_type: "video", width: 640, height: 360 }] })));
      p.emit("close", 0);
    });
    return p;
  },
}));
vi.mock("@/db", () => ({
  db: {
    select: () => ({ from: () => ({ where: (w: unknown) => ({ limit: async () => { s.events.push("select"); s.selectWheres.push(w); return s.current; } }) }) }),
    update: () => ({
      set: (v: unknown) => {
        s.set(v);
        return {
          where: (w: unknown) => {
            s.wheres.push(w);
            return Object.assign(Promise.resolve(), { returning: async () => s.updated });
          },
        };
      },
    }),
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
vi.mock("@/lib/r2/upload-bytes", () => ({ uploadFile: async () => { s.events.push("upload"); } }));
vi.mock("@/lib/review/probe-fps", () => ({ probeFps: async () => 30 }));
vi.mock("@/lib/queue/boss", () => ({ enqueueHlsRenditions: s.enqueue }));

import { runAppendClipJob } from "@/lib/queue/jobs/append-clip";
import { runTranscodePlaybackJob } from "@/lib/queue/jobs/transcode-playback";
const data = { mediaObjectId: "m1", compositeKey: "a/composite.mp4" };

beforeEach(() => {
  s.enqueue.mockReset();
  s.set.mockReset();
  Object.assign(s, { events: [], wheres: [], selectWheres: [], current: [{ id: "m1" }], updated: [{ id: "m1" }] });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("transcode -> HLS", () => {
  it("enqueues after playback.mp4 is saved", async () => {
    await runTranscodePlaybackJob(data);
    expect(s.enqueue).toHaveBeenCalledWith(data);
    expect(s.set.mock.invocationCallOrder[0]).toBeLessThan(s.enqueue.mock.invocationCallOrder[0]);
  });
  it("checks the composite after ffmpeg, then uploads, updates and enqueues", async () => {
    await runTranscodePlaybackJob(data);
    expect(s.events).toEqual(["ffmpeg", "select", "upload"]);
    expect(s.set.mock.calls).toEqual([[{ playbackMp4Key: "a/playback.mp4" }], [{ fps: "30" }]]);
    for (const w of [...s.selectWheres, ...s.wheres]) {
      const q = new PgDialect().sqlToQuery(w as SQL);
      expect(q.sql).toMatch(/"id" = \$1.*"r2_composite_key" = \$2/);
      expect(q.params).toEqual(["m1", "a/composite.mp4"]);
    }
    expect(s.wheres).toHaveLength(2);
  });
  it("a stale transcode neither uploads, updates nor enqueues", async () => {
    s.current = [];
    await runTranscodePlaybackJob(data);
    expect(s.events).toEqual(["ffmpeg", "select"]);
    expect(s.set).not.toHaveBeenCalled();
    expect(s.enqueue).not.toHaveBeenCalled();
  });
  it("enqueues nothing when the row moves on during the upload", async () => {
    s.updated = [];
    await runTranscodePlaybackJob(data);
    expect(s.set).toHaveBeenCalledTimes(1);
    expect(s.enqueue).not.toHaveBeenCalled();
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
