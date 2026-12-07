import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activeHls } from "@/lib/playback/active-hls";
import type { HlsInfo } from "@/lib/playback/hls-types";

const hls: HlsInfo = {
  compositeKey: "abc/composite.mp4",
  prefix: "abc/hls/h/",
  renditions: [
    { name: "540", width: 960, height: 540, bandwidth: 1, codecs: "x", key: "k", playlistKey: "p" },
  ],
};
const rec = {
  id: "r1",
  status: "ready",
  playbackMp4Key: "abc/playback.mp4",
  r2CompositeKey: "abc/composite.mp4",
  hls,
};

beforeEach(() => {
  vi.stubEnv("ENABLE_HLS", "true");
  vi.stubEnv("HLS_ONLY_IDS", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("activeHls", () => {
  it("returns the encode that matches the row", () => {
    expect(activeHls(rec)).toBe(hls);
  });
  it("is null with the flag off, and on for a listed id", () => {
    vi.stubEnv("ENABLE_HLS", "");
    expect(activeHls(rec)).toBeNull();
    vi.stubEnv("HLS_ONLY_IDS", "r1");
    expect(activeHls(rec)).toBe(hls);
  });
  it("is null without renditions, for another composite, another playback file, or an upload", () => {
    expect(activeHls({ ...rec, hls: null })).toBeNull();
    expect(activeHls({ ...rec, hls: { ...hls, renditions: [] } })).toBeNull();
    expect(activeHls({ ...rec, r2CompositeKey: "abc/edits/c.mp4" })).toBeNull();
    expect(activeHls({ ...rec, playbackMp4Key: "abc/edits/playback.mp4" })).toBeNull();
    expect(activeHls({ ...rec, playbackMp4Key: null })).toBeNull();
    expect(activeHls({ ...rec, status: "uploading" })).toBeNull();
  });
});
