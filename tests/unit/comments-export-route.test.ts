import { beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({ rec: {} as Record<string, unknown>, probed: [] as string[] }));
vi.mock("@/lib/require-auth", () => ({ requireAuth: async () => ({ id: "u1" }) }));
vi.mock("@/db/queries/recordings", () => ({ getRecordingOwned: async () => s.rec }));
vi.mock("@/db/queries/comments", () => ({ listCommentsForRecording: async () => [] }));
vi.mock("@/lib/r2/presigned-get", () => ({ presignGet: async (key: string) => `signed:${key}` }));
vi.mock("@/lib/review/probe-fps", () => ({
  probeVideoInfo: async (url: string) => {
    s.probed.push(url);
    return url.includes("playback")
      ? { width: 1670, height: 1080, fps: 30, hasAudio: true }
      : { width: 3456, height: 2234, fps: 30, hasAudio: true };
  },
}));

import { GET } from "@/app/api/recordings/[id]/comments-export/route";

const REC = {
  id: "m1",
  slug: "AbCdEf1234",
  title: "Draft",
  fps: "30",
  durationSeconds: "12",
  deletedAt: null,
  r2CompositeKey: "a/composite.mp4",
  playbackMp4Key: "a/playback.mp4",
  trimStartSec: null,
  trimEndSec: null,
};
const fcpxml = async () => {
  const res = await GET(new Request("http://x/?format=fcpxml"), { params: Promise.resolve({ id: "m1" }) });
  return { status: res.status, body: await res.text() };
};

beforeEach(() => {
  s.rec = { ...REC };
  s.probed = [];
});

describe("GET /api/recordings/:id/comments-export?format=fcpxml", () => {
  it("describes playback.mp4 when that is the file the export names", async () => {
    const { body } = await fcpxml();
    expect(s.probed).toEqual(["signed:a/playback.mp4"]);
    expect(body).toContain("AbCdEf1234-playback.mp4");
    expect(body).toContain('width="1670" height="1080"');
  });

  it("describes the composite for a trimmed recording: playback.mp4 is capped at 1080p, the composite is not", async () => {
    s.rec = { ...REC, trimStartSec: "1", trimEndSec: "9" };
    const { body } = await fcpxml();
    expect(s.probed).toEqual(["signed:a/composite.mp4"]);
    expect(body).toContain("AbCdEf1234-composite.mp4");
    expect(body).toContain('width="3456" height="2234"');
  });

  it("uses whichever file exists", async () => {
    s.rec = { ...REC, playbackMp4Key: null };
    await fcpxml();
    s.rec = { ...REC, r2CompositeKey: null, trimStartSec: "1", trimEndSec: "9" };
    await fcpxml();
    expect(s.probed).toEqual(["signed:a/composite.mp4", "signed:a/playback.mp4"]);
  });

  it("answers not_ready when there is no file at all", async () => {
    s.rec = { ...REC, r2CompositeKey: null, playbackMp4Key: null };
    expect((await fcpxml()).status).toBe(409);
  });
});
