import { beforeEach, describe, expect, it, vi } from "vitest";
import { getRecordingRefBySlug } from "@/db/queries/recordings";
import { presignGet } from "@/lib/r2/presigned-get";
import { isUnlockedForStack } from "@/lib/viewer/stack-unlock";
import { getOptionalAuthUser } from "@/lib/require-auth";
import { GET as getStatus } from "@/app/api/v/[slug]/status/route";
import { POST as refreshUrl } from "@/app/api/v/[slug]/refresh-url/route";

vi.mock("@/db/queries/recordings", () => ({ getRecordingRefBySlug: vi.fn() }));
vi.mock("@/lib/r2/presigned-get", () => ({ presignGet: vi.fn() }));
vi.mock("@/lib/viewer/stack-unlock", () => ({ isUnlockedForStack: vi.fn() }));
vi.mock("@/lib/require-auth", () => ({ getOptionalAuthUser: vi.fn() }));

const ctx = { params: Promise.resolve({ slug: "abc" }) };

function rec(over: Record<string, unknown> = {}) {
  return {
    id: "rec-1",
    ownerId: "owner-1",
    status: "transcribing",
    passwordHash: null,
    playbackMp4Key: null,
    r2CompositeKey: "abc/composite.mp4",
    versionGroupId: null,
    ...over,
  } as unknown as NonNullable<Awaited<ReturnType<typeof getRecordingRefBySlug>>>;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(presignGet).mockResolvedValue("https://signed.example/video.mp4");
  vi.mocked(isUnlockedForStack).mockResolvedValue(false);
  vi.mocked(getOptionalAuthUser).mockResolvedValue(null);
});

describe("GET /api/v/:slug/status", () => {
  it("adds watchable and keeps status and no-store caching", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec());
    const res = await getStatus(new Request("http://x/api/v/abc/status"), ctx);
    expect(await res.json()).toEqual({ status: "transcribing", watchable: true });
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("is not watchable for a WebM waiting on playback.mp4", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(
      rec({ r2CompositeKey: "abc/composite.webm" })
    );
    const res = await getStatus(new Request("http://x/api/v/abc/status"), ctx);
    expect(await res.json()).toEqual({ status: "transcribing", watchable: false });
  });

  it("is not watchable when the upload failed before a file existed", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(
      rec({ status: "failed", r2CompositeKey: null })
    );
    const res = await getStatus(new Request("http://x/api/v/abc/status"), ctx);
    expect(await res.json()).toEqual({ status: "failed", watchable: false });
  });

  it("404s an unknown slug", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(null as never);
    const res = await getStatus(new Request("http://x/api/v/abc/status"), ctx);
    expect(res.status).toBe(404);
  });
});

describe("POST /api/v/:slug/refresh-url", () => {
  const post = () =>
    refreshUrl(new Request("http://x/api/v/abc/refresh-url", { method: "POST" }), ctx);

  it("signs the composite of a recording that is still transcribing", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec());
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "https://signed.example/video.mp4" });
    expect(presignGet).toHaveBeenCalledWith("abc/composite.mp4");
  });

  it("signs the composite of a failed recording that has a whole MP4", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec({ status: "failed" }));
    expect((await post()).status).toBe(200);
  });

  it("prefers playback.mp4 once it exists", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(
      rec({ playbackMp4Key: "abc/playback.mp4" })
    );
    await post();
    expect(presignGet).toHaveBeenCalledWith("abc/playback.mp4");
  });

  it("refuses a WebM composite until playback.mp4 exists", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(
      rec({ r2CompositeKey: "abc/composite.webm" })
    );
    const res = await post();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "not_ready" });
    expect(presignGet).not.toHaveBeenCalled();
  });

  it("refuses an upload that has not finished", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec({ status: "uploading" }));
    expect((await post()).status).toBe(409);
  });

  it("still locks a password-protected recording that is watchable early", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec({ passwordHash: "hash" }));
    const res = await post();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "locked" });
    expect(presignGet).not.toHaveBeenCalled();
  });

  it("lets an unlocked visitor and the owner through a protected recording", async () => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec({ passwordHash: "hash" }));
    vi.mocked(isUnlockedForStack).mockResolvedValueOnce(true);
    expect((await post()).status).toBe(200);

    vi.mocked(getOptionalAuthUser).mockResolvedValue({ id: "owner-1" } as never);
    expect((await post()).status).toBe(200);
  });

  describe("?source=original", () => {
    const original = () =>
      refreshUrl(
        new Request("http://x/api/v/abc/refresh-url?source=original", { method: "POST" }),
        ctx
      );

    it("signs the composite even when playback.mp4 exists", async () => {
      vi.mocked(getRecordingRefBySlug).mockResolvedValue(
        rec({ status: "ready", playbackMp4Key: "abc/playback.mp4" })
      );
      expect((await original()).status).toBe(200);
      expect(presignGet).toHaveBeenCalledWith("abc/composite.mp4");
    });

    it("404s when there is no composite", async () => {
      vi.mocked(getRecordingRefBySlug).mockResolvedValue(
        rec({ status: "ready", playbackMp4Key: "abc/playback.mp4", r2CompositeKey: null })
      );
      const res = await original();
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "no_original" });
      expect(presignGet).not.toHaveBeenCalled();
    });

    it("needs the same lock and watchable checks", async () => {
      vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec({ passwordHash: "hash" }));
      expect((await original()).status).toBe(403);
      // Locked viewers learn nothing about whether an original exists.
      vi.mocked(getRecordingRefBySlug).mockResolvedValue(
        rec({ passwordHash: "hash", playbackMp4Key: "abc/playback.mp4", r2CompositeKey: null })
      );
      expect((await original()).status).toBe(403);
      vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec({ status: "uploading" }));
      expect((await original()).status).toBe(409);
      expect(presignGet).not.toHaveBeenCalled();
    });
  });
});
