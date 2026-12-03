import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getRecordingRefBySlug } from "@/db/queries/recordings";
import { presignGet } from "@/lib/r2/presigned-get";
import { getObjectText } from "@/lib/r2/get-object-text";
import { isUnlockedForStack } from "@/lib/viewer/stack-unlock";
import { getOptionalAuthUser } from "@/lib/require-auth";
import { GET } from "@/app/api/v/[slug]/hls/[file]/route";
import { POST as refreshUrl } from "@/app/api/v/[slug]/refresh-url/route";
import { canViewRecording } from "@/lib/viewer/can-view";
import type { HlsInfo } from "@/lib/playback/hls-types";

vi.mock("@/db/queries/recordings", () => ({ getRecordingRefBySlug: vi.fn() }));
vi.mock("@/lib/r2/presigned-get", () => ({ presignGet: vi.fn() }));
vi.mock("@/lib/r2/get-object-text", () => ({ getObjectText: vi.fn() }));
vi.mock("@/lib/viewer/stack-unlock", () => ({ isUnlockedForStack: vi.fn() }));
vi.mock("@/lib/require-auth", () => ({ getOptionalAuthUser: vi.fn() }));

const MPEGURL = "application/vnd.apple.mpegurl";
const NO_STORE = "private, no-store";

const hls: HlsInfo = {
  compositeKey: "abc/composite.mp4",
  prefix: "abc/hls/h-1/",
  renditions: [540, 720].map((h) => ({
    name: String(h) as "540" | "720",
    width: Math.round((h * 16) / 9 / 2) * 2,
    height: h,
    bandwidth: h * 2000,
    averageBandwidth: h * 1500,
    codecs: "avc1.64001f,mp4a.40.2",
    key: `abc/hls/h-1/${h}.mp4`,
    playlistKey: `abc/hls/h-1/${h}.m3u8`,
  })),
};

const stored = [
  "#EXTM3U",
  '#EXT-X-MAP:URI="720.mp4",BYTERANGE="809@0"',
  "#EXTINF:4.0,",
  "#EXT-X-BYTERANGE:1000@809",
  "720.mp4",
  "#EXT-X-ENDLIST",
  "",
].join("\n");

function rec(over: Record<string, unknown> = {}) {
  return {
    id: "rec-1",
    ownerId: "owner-1",
    status: "ready",
    passwordHash: null,
    playbackMp4Key: "abc/playback.mp4",
    r2CompositeKey: "abc/composite.mp4",
    durationSeconds: "600",
    versionGroupId: null,
    hls,
    ...over,
  } as unknown as NonNullable<Awaited<ReturnType<typeof getRecordingRefBySlug>>>;
}

const call = (file: string, slug = "abc") =>
  GET(new Request(`http://x/api/v/${slug}/hls/${file}`), {
    params: Promise.resolve({ slug, file }),
  });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("ENABLE_HLS", "true");
  vi.stubEnv("HLS_ONLY_IDS", "");
  vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec());
  vi.mocked(presignGet).mockResolvedValue("https://signed.example/720.mp4?X-Amz-Signature=abc&x=1");
  vi.mocked(getObjectText).mockResolvedValue(stored);
  vi.mocked(isUnlockedForStack).mockResolvedValue(false);
  vi.mocked(getOptionalAuthUser).mockResolvedValue(null);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET /api/v/:slug/hls/:file, who can ask", () => {
  it("404s an unknown slug before looking at anything else", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(null as never);
    const res = await call("master.m3u8");
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    expect(getOptionalAuthUser).not.toHaveBeenCalled();
    expect(getObjectText).not.toHaveBeenCalled();
  });

  it("403s a locked recording and never touches the encode", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec({ passwordHash: "hash" }));
    const res = await call("master.m3u8");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "locked" });
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    expect(getObjectText).not.toHaveBeenCalled();
    expect(presignGet).not.toHaveBeenCalled();
  });

  it("answers a locked recording the same whether or not it has an encode", async () => {
    const locked = { passwordHash: "hash" };
    const variants: Array<[string, Record<string, unknown>, string]> = [
      ["no hls", { ...locked, hls: null }, "master.m3u8"],
      ["stale hls", { ...locked, hls: { ...hls, compositeKey: "old/composite.mp4" } }, "master.m3u8"],
      ["not watchable", { ...locked, status: "uploading" }, "master.m3u8"],
      ["unlisted file", locked, "1080.m3u8"],
      ["junk file", locked, "nope.txt"],
    ];
    for (const [label, over, file] of variants) {
      vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec(over));
      const res = await call(file);
      expect([label, res.status]).toEqual([label, 403]);
      expect(await res.json()).toEqual({ error: "locked" });
    }
    vi.stubEnv("ENABLE_HLS", "false");
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec(locked));
    expect((await call("master.m3u8")).status).toBe(403);
  });

  it("lets the owner through a locked recording", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec({ passwordHash: "hash" }));
    vi.mocked(getOptionalAuthUser).mockResolvedValue({ id: "owner-1" } as never);
    expect((await call("master.m3u8")).status).toBe(200);
  });

  it("does not let another signed-in user through", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec({ passwordHash: "hash" }));
    vi.mocked(getOptionalAuthUser).mockResolvedValue({ id: "someone-else" } as never);
    expect((await call("master.m3u8")).status).toBe(403);
  });

  it("lets a visitor through when the stack is unlocked (any sibling's cookie)", async () => {
    const r = rec({ passwordHash: "hash", versionGroupId: "g1" });
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(r);
    vi.mocked(isUnlockedForStack).mockResolvedValue(true);
    const res = await call("720.m3u8");
    expect(res.status).toBe(200);
    expect(isUnlockedForStack).toHaveBeenCalledWith("abc", r);
  });

  it("needs no unlock for a recording without a password", async () => {
    expect((await call("master.m3u8")).status).toBe(200);
    expect(isUnlockedForStack).not.toHaveBeenCalled();
    expect(getOptionalAuthUser).not.toHaveBeenCalled();
  });
});

describe("GET /api/v/:slug/hls/:file, when there is nothing to serve", () => {
  const notFound = async (file = "master.m3u8") => {
    const res = await call(file);
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    expect(getObjectText).not.toHaveBeenCalled();
    expect(presignGet).not.toHaveBeenCalled();
  };

  it("404s when the flag is off", async () => {
    vi.stubEnv("ENABLE_HLS", "false");
    await notFound();
  });

  it("serves a recording that is on the test list while the flag is off", async () => {
    vi.stubEnv("ENABLE_HLS", "false");
    vi.stubEnv("HLS_ONLY_IDS", "other, rec-1");
    expect((await call("master.m3u8")).status).toBe(200);
  });

  it("404s a recording with no encode", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec({ hls: null }));
    await notFound();
  });

  it("404s an encode with no renditions", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec({ hls: { ...hls, renditions: [] } }));
    await notFound();
  });

  it("404s a recording that is not watchable", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec({ status: "uploading" }));
    await notFound();
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(
      rec({ status: "transcribing", playbackMp4Key: null, r2CompositeKey: "abc/composite.webm", hls })
    );
    await notFound();
  });

  it("404s an encode made from a different composite", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(
      rec({ r2CompositeKey: "abc/composite-2.mp4", playbackMp4Key: "abc/playback.mp4" })
    );
    await notFound();
  });

  it("404s when the row's playback file is not the one the encode was made from", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec({ playbackMp4Key: null }));
    await notFound();
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec({ playbackMp4Key: "abc/other.mp4" }));
    await notFound();
  });

  it("404s any file that is not master.m3u8 or a listed rendition", async () => {
    for (const file of [
      "1080.m3u8", // real rung name, but not in this recording's list
      "master",
      "master.m3u8.bak",
      "720.m3u8x",
      "720",
      "720.mp4",
      "../720.m3u8",
      "%2e%2e%2f720.m3u8",
      "abc/hls/h-1/720.m3u8",
      ".m3u8",
      "",
    ]) {
      await notFound(file);
    }
  });
});

describe("GET /api/v/:slug/hls/:file, playlists", () => {
  it("serves the master with the right type, never cached", async () => {
    const res = await call("master.m3u8");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(MPEGURL);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    const text = await res.text();
    expect(text.startsWith("#EXTM3U\n")).toBe(true);
    expect(text.split("\n").filter((l) => l.endsWith(".m3u8"))).toEqual(["720.m3u8", "540.m3u8"]);
    expect(getObjectText).not.toHaveBeenCalled();
    expect(presignGet).not.toHaveBeenCalled();
  });

  it("serves a rendition playlist with its media rewritten to a signed URL", async () => {
    const res = await call("720.m3u8");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(MPEGURL);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    const text = await res.text();
    const url = "https://signed.example/720.mp4?X-Amz-Signature=abc&x=1";
    expect(text).not.toContain("720.mp4\n");
    expect(text).toContain(`#EXT-X-MAP:URI="${url}",BYTERANGE="809@0"`);
    expect(text).toContain(`#EXT-X-BYTERANGE:1000@809\n${url}\n`);
    expect(getObjectText).toHaveBeenCalledWith("abc/hls/h-1/720.m3u8");
    expect(presignGet).toHaveBeenCalledWith("abc/hls/h-1/720.mp4", { expiresIn: 3600 });
  });

  it("signs for longer than the video lasts", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec({ durationSeconds: "7200" }));
    await call("540.m3u8");
    expect(presignGet).toHaveBeenCalledWith("abc/hls/h-1/540.mp4", { expiresIn: 16200 });
  });

  it("signs for an hour when the duration is unknown", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec({ durationSeconds: null }));
    await call("540.m3u8");
    expect(presignGet).toHaveBeenCalledWith("abc/hls/h-1/540.mp4", { expiresIn: 3600 });
  });

  it("keeps a signature with $ patterns intact", async () => {
    vi.mocked(presignGet).mockResolvedValue("https://s/720.mp4?sig=a$&b$1$$");
    const text = await (await call("720.m3u8")).text();
    expect(text).toContain('URI="https://s/720.mp4?sig=a$&b$1$$"');
  });
});

describe("GET /api/v/:slug/hls/:file, failures", () => {
  it("answers 502 with no details when the stored playlist cannot be read, and logs it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(getObjectText).mockRejectedValue(new Error("NoSuchKey: abc/hls/h-1/720.m3u8"));
    const res = await call("720.m3u8");
    expect(res.status).toBe(502);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    const body = await res.text();
    expect(body).not.toContain("NoSuchKey");
    expect(body).not.toContain("abc/hls");
    expect(log).toHaveBeenCalled();
    expect(String(log.mock.calls[0].join(" "))).toContain("NoSuchKey");
  });

  it("answers 502 when signing fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(presignGet).mockRejectedValue(new Error("no credentials"));
    const res = await call("720.m3u8");
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain("credentials");
  });

  it("answers 502 when the stored file is not a playlist", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(getObjectText).mockResolvedValue("<html>Service unavailable</html>");
    const res = await call("720.m3u8");
    expect(res.status).toBe(502);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
  });
});

describe("canViewRecording", () => {
  const req = new Request("http://x/");

  it("is true without a password, for anyone", async () => {
    expect(await canViewRecording(req, "abc", rec())).toBe(true);
  });

  it("is false for a locked recording and a stranger", async () => {
    expect(await canViewRecording(req, "abc", rec({ passwordHash: "hash" }))).toBe(false);
  });

  it("is true for the owner and for an unlocked stack", async () => {
    const locked = rec({ passwordHash: "hash" });
    vi.mocked(getOptionalAuthUser).mockResolvedValueOnce({ id: "owner-1" } as never);
    expect(await canViewRecording(req, "abc", locked)).toBe(true);
    vi.mocked(isUnlockedForStack).mockResolvedValueOnce(true);
    expect(await canViewRecording(req, "abc", locked)).toBe(true);
  });
});

describe("refresh-url keeps its behavior on the shared lock check", () => {
  const post = () =>
    refreshUrl(new Request("http://x/api/v/abc/refresh-url", { method: "POST" }), {
      params: Promise.resolve({ slug: "abc" }),
    });

  it("404, 409 and 403 in the same order", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(null as never);
    expect((await post()).status).toBe(404);

    vi.mocked(getRecordingRefBySlug).mockResolvedValue(
      rec({ status: "uploading", passwordHash: "hash" })
    );
    expect((await post()).status).toBe(409);

    vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec({ passwordHash: "hash" }));
    const locked = await post();
    expect(locked.status).toBe(403);
    expect(await locked.json()).toEqual({ error: "locked" });
  });

  it("lets the owner and an unlocked sibling through", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec({ passwordHash: "hash" }));
    vi.mocked(getOptionalAuthUser).mockResolvedValueOnce({ id: "owner-1" } as never);
    expect((await post()).status).toBe(200);
    vi.mocked(isUnlockedForStack).mockResolvedValueOnce(true);
    expect((await post()).status).toBe(200);
    expect(presignGet).toHaveBeenLastCalledWith("abc/playback.mp4");
  });
});
