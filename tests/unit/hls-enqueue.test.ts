import { EventEmitter } from "node:events";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({ enqueue: vi.fn(), set: vi.fn(), flip: vi.fn(), probeFails: false, ffmpegArgs: [] as string[][], events: [] as string[], wheres: [] as unknown[], selectWheres: [] as unknown[], selects: [] as unknown[][], current: [] as unknown[], updated: [] as unknown[] }));
vi.mock("node:child_process", () => ({
  spawn: (command: string, args: string[]) => {
    const p = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), stdout: new EventEmitter() });
    const probe = command.endsWith("ffprobe");
    queueMicrotask(() => {
      s.events.push(probe ? "ffprobe" : "ffmpeg");
      if (!probe) s.ffmpegArgs.push(args);
      p.stdout.emit("data", Buffer.from(JSON.stringify({ format: { duration: "5" }, streams: [{ codec_type: "video", width: 640, height: 360 }] })));
      p.emit("close", probe && s.probeFails ? 1 : 0);
    });
    return p;
  },
}));
vi.mock("@/db", () => ({
  db: {
    select: () => ({ from: () => ({ where: (w: unknown) => ({ limit: async () => { s.events.push("select"); s.selectWheres.push(w); return s.selects.shift() ?? s.current; } }) }) }),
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
vi.mock("@/db/queries/ai-outputs", () => ({ flipToReadyIfComplete: s.flip }));

import { runAppendClipJob } from "@/lib/queue/jobs/append-clip";
import { runTranscodePlaybackJob } from "@/lib/queue/jobs/transcode-playback";
const data = { mediaObjectId: "m1", compositeKey: "a/composite.mp4" };
const READY_OPTS = { from: ["processing", "failed"], appendJob: "append_clip" };

beforeEach(() => {
  s.enqueue.mockReset();
  s.set.mockReset();
  s.flip.mockReset();
  Object.assign(s, { probeFails: false, ffmpegArgs: [], selects: [], events: [], wheres: [], selectWheres: [], current: [{ id: "m1" }], updated: [{ id: "m1" }] });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("transcode -> HLS", () => {
  it("enqueues after playback.mp4 is saved", async () => {
    await runTranscodePlaybackJob(data);
    expect(s.enqueue).toHaveBeenCalledWith(data);
    expect(s.set.mock.invocationCallOrder[0]).toBeLessThan(s.enqueue.mock.invocationCallOrder[0]);
  });
  it("queues the renditions before the ready flip, so a failed flip cannot skip them", async () => {
    s.flip.mockRejectedValue(new Error("db down"));
    await expect(runTranscodePlaybackJob(data)).rejects.toThrow("db down");
    expect(s.enqueue).toHaveBeenCalledWith(data);
  });
  it("checks the composite after ffmpeg, then uploads, updates and enqueues", async () => {
    await runTranscodePlaybackJob(data);
    expect(s.events).toEqual(["select", "ffprobe", "ffmpeg", "select", "upload"]);
    expect(s.set.mock.calls).toEqual([[{ playbackMp4Key: "a/playback.mp4" }], [{ fps: "30" }]]);
    for (const w of [...s.selectWheres, ...s.wheres]) {
      const q = new PgDialect().sqlToQuery(w as SQL);
      expect(q.sql).toMatch(/"id" = \$1.*"r2_composite_key" = \$2/);
      expect(q.params).toEqual(["m1", "a/composite.mp4"]);
    }
    expect(s.wheres).toHaveLength(2);
  });
  it("does not encode a composite that was replaced before the job ran", async () => {
    s.current = [];
    await runTranscodePlaybackJob(data);
    expect(s.events).toEqual(["select"]);
    expect(s.set).not.toHaveBeenCalled();
    expect(s.flip).not.toHaveBeenCalled();
  });
  it("never rewrites a playback.mp4 that is already saved, but still marks ready", async () => {
    // A second job for the same composite: retry button, watchdog, or a job
    // the queue revived after a deploy. Viewers may be streaming the file.
    s.current = [{ playback: "a/playback.mp4" }];
    await runTranscodePlaybackJob(data);
    expect(s.events).toEqual(["select"]);
    expect(s.set).not.toHaveBeenCalled();
    expect(s.flip).toHaveBeenCalledWith("m1", READY_OPTS);
    // Not the renditions: a pending HLS job can't be told from a lost one,
    // and a second one encodes the whole ladder again.
    expect(s.enqueue).not.toHaveBeenCalled();
  });
  it("does not upload over a playback.mp4 another encode saved meanwhile", async () => {
    s.selects = [[{ playback: null }], [{ playback: "a/playback.mp4" }]];
    await runTranscodePlaybackJob(data);
    expect(s.events).toEqual(["select", "ffprobe", "ffmpeg", "select"]);
    expect(s.set).not.toHaveBeenCalled();
    expect(s.flip).toHaveBeenCalledTimes(1);
  });
  it("a composite replaced during the encode neither uploads, updates nor enqueues", async () => {
    s.selects = [[{ playback: null }], []];
    await runTranscodePlaybackJob(data);
    expect(s.events).toEqual(["select", "ffprobe", "ffmpeg", "select"]);
    expect(s.set).not.toHaveBeenCalled();
    expect(s.enqueue).not.toHaveBeenCalled();
    expect(s.flip).not.toHaveBeenCalled();
  });
  it("marks the recording ready once playback.mp4 is saved, never before", async () => {
    await runTranscodePlaybackJob(data);
    // Only from the states that wait on it, and never under an append's lock:
    // this job can also finish mid-append, or while a retry has the recording
    // back in "transcribing" with old AI outputs.
    expect(s.flip).toHaveBeenCalledWith("m1", READY_OPTS);
    expect(s.set.mock.invocationCallOrder[0]).toBeLessThan(s.flip.mock.invocationCallOrder[0]);
    s.flip.mockReset();
    s.updated = [];
    await runTranscodePlaybackJob(data);
    expect(s.flip).not.toHaveBeenCalled();
  });
  it("encodes with the size and bitrate cap for the probed source", async () => {
    await runTranscodePlaybackJob(data);
    const args = s.ffmpegArgs[0].join(" ");
    expect(args).toContain("trunc(min(1080,ih)/2)*2");
    expect(args).toContain("-maxrate 900k -bufsize 1800k"); // 640x360 source
    expect(args).toContain("-level:v ");
  });
  it("a source ffprobe cannot describe is still transcoded, with the cap", async () => {
    s.probeFails = true;
    await runTranscodePlaybackJob(data);
    expect(s.events).toEqual(["select", "ffprobe", "ffmpeg", "select", "upload"]);
    expect(s.ffmpegArgs[0].join(" ")).toContain("-maxrate 4000k -bufsize 8000k");
    expect(s.flip).toHaveBeenCalled();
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
