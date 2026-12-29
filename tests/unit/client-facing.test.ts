import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getRecordingBySlug,
  getRecordingRefBySlug,
  updateRecordingClientFacing,
} from "@/db/queries/recordings";
import { getTranscriptByRecording, getTranscriptWordsByRecording } from "@/db/queries/transcripts";
import { createComment, listCommentsForRecording } from "@/db/queries/comments";
import { listStack } from "@/db/queries/versions";
import { getOptionalAuthUser, requireAuth } from "@/lib/require-auth";
import { isUnlockedForStack } from "@/lib/viewer/stack-unlock";
import { isCleanFor } from "@/lib/viewer/client-facing";
import SharePage, { generateMetadata } from "@/app/v/[slug]/page";
import { GET as getWords } from "@/app/api/v/[slug]/transcript-words/route";
import { GET as getComments, POST as postComment } from "@/app/api/v/[slug]/comments/route";
import { PATCH } from "@/app/api/recordings/[id]/client-facing/route";

vi.mock("@/db/queries/recordings", () => ({
  getRecordingBySlug: vi.fn(),
  getRecordingRefBySlug: vi.fn(),
  updateRecordingClientFacing: vi.fn(),
}));
vi.mock("@/db/queries/transcripts", () => ({
  getTranscriptByRecording: vi.fn(),
  getTranscriptWordsByRecording: vi.fn(),
}));
vi.mock("@/db/queries/comments", () => ({
  createComment: vi.fn(),
  getTopLevelComment: vi.fn(),
  listCommentsForRecording: vi.fn(),
}));
vi.mock("@/db/queries/versions", () => ({ listStack: vi.fn() }));
vi.mock("@/lib/comments/rate-limit", () => ({ checkAndBump: async () => ({ allowed: true }) }));
vi.mock("@/lib/viewer/visitor-id", () => ({ hashVisitor: () => "visitor" }));
vi.mock("@/lib/r2/presigned-get", () => ({ presignGet: async (key: string) => `signed:${key}` }));
vi.mock("@/lib/viewer/stack-unlock", () => ({ isUnlockedForStack: vi.fn() }));
vi.mock("@/lib/require-auth", () => ({ getOptionalAuthUser: vi.fn(), requireAuth: vi.fn() }));

const owner = { id: "owner-1" } as never;
const stranger = { id: "someone-else" } as never;
const params = Promise.resolve({ slug: "abc" });

function rec(over: Record<string, unknown> = {}) {
  return {
    id: "rec-1",
    ownerId: "owner-1",
    type: "video",
    slug: "abc",
    title: "Your walkthrough",
    status: "ready",
    passwordHash: null,
    playbackMp4Key: "abc/playback.mp4",
    r2CompositeKey: "abc/composite.mp4",
    versionGroupId: "group-1",
    reviewStatus: "needs_changes",
    createdAt: new Date(Date.now() - 3 * 86_400_000),
    brand: null,
    aiTitle: "SECRET ai title",
    aiSummary: "SECRET summary",
    aiChapters: [{ start_sec: 0, title: "SECRET chapter" }],
    aiActionItems: [{ timestamp_sec: 1, text: "SECRET action item" }],
    clientFacing: true,
    ...over,
  } as never;
}

const comment = {
  id: "c1",
  commenterName: "SECRET commenter",
  commenterEmail: null,
  timestampSec: "1",
  endSec: null,
  annotation: null,
  parentId: null,
  resolvedAt: null,
  body: "SECRET comment",
  createdAt: new Date(),
} as never;

const version = (number: number, slug: string) => ({
  id: slug === "abc" ? "rec-1" : slug,
  slug,
  title: `SECRET version ${number}`,
  number,
  versionNumber: number,
  status: "ready",
  reviewStatus: null,
  createdAt: new Date(),
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getOptionalAuthUser).mockResolvedValue(null);
  vi.mocked(isUnlockedForStack).mockResolvedValue(true);
  vi.mocked(getRecordingBySlug).mockResolvedValue(rec());
  vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec());
  vi.mocked(getTranscriptByRecording).mockResolvedValue({ fullText: "SECRET transcript" } as never);
  vi.mocked(getTranscriptWordsByRecording).mockResolvedValue([{ word: "SECRET", start: 0, end: 1 }] as never);
  vi.mocked(listCommentsForRecording).mockResolvedValue([comment]);
  vi.mocked(createComment).mockResolvedValue(comment);
  vi.mocked(listStack).mockResolvedValue([version(1, "old"), version(2, "abc")] as never);
});

/** Everything the page hands on, client component props included. */
async function page(searchParams: Record<string, string> = {}) {
  return JSON.stringify(
    await SharePage({ params, searchParams: Promise.resolve(searchParams) })
  );
}

describe("isCleanFor", () => {
  it("is for anyone but the owner, and only when the recording is client-facing", () => {
    const on = { clientFacing: true, ownerId: "owner-1" };
    expect(isCleanFor(on, null)).toBe(true);
    expect(isCleanFor(on, { id: "someone-else" })).toBe(true);
    expect(isCleanFor(on, { id: "owner-1" })).toBe(false);
    expect(isCleanFor({ ...on, clientFacing: false }, null)).toBe(false);
  });
});

describe("share page of a client-facing recording", () => {
  it.each([null, stranger])("sends a visitor the title and player only", async (user) => {
    vi.mocked(getOptionalAuthUser).mockResolvedValue(user);
    const html = await page();
    expect(html).toContain("Your walkthrough");
    expect(html).toContain("signed:abc/playback.mp4");
    expect(html).toContain('"playerOnly":true');
    expect(html).not.toContain("SECRET");
    expect(html).not.toContain("days ago");
    expect(html).not.toContain("needs_changes");
    expect(html).not.toContain("Client-facing:");
    expect(getTranscriptByRecording).not.toHaveBeenCalled();
    expect(listCommentsForRecording).not.toHaveBeenCalled();
  });

  it("ignores ?v= and ?compare=, which would name the other versions", async () => {
    expect(await page({ v: "1" })).not.toContain("SECRET");
    expect(await page({ compare: "1" })).not.toContain("SECRET");
  });

  it("never falls back to the AI title", async () => {
    vi.mocked(getRecordingBySlug).mockResolvedValue(rec({ title: null }));
    const html = await page();
    expect(html).toContain("Shared video");
    expect(html).not.toContain("SECRET");
  });

  it("shows the owner everything, plus the note", async () => {
    vi.mocked(getOptionalAuthUser).mockResolvedValue(owner);
    const html = await page();
    for (const s of ["summary", "chapter", "action item", "transcript", "comment", "version 1"]) {
      expect(html).toContain(`SECRET ${s}`);
    }
    expect(html).toContain("3 days ago");
    expect(html).toContain('"playerOnly":false');
    expect(html).toContain("Client-facing:");
  });

  it("leaves an ordinary recording as it was", async () => {
    vi.mocked(getRecordingBySlug).mockResolvedValue(rec({ clientFacing: false }));
    const html = await page();
    for (const s of ["summary", "chapter", "transcript", "comment", "version 1"]) {
      expect(html).toContain(`SECRET ${s}`);
    }
    expect(html).toContain("3 days ago");
    expect(html).not.toContain("Client-facing:");
  });

  it("never sends action items to a visitor, only to the owner", async () => {
    vi.mocked(getRecordingBySlug).mockResolvedValue(rec({ clientFacing: false }));
    expect(await page()).not.toContain("SECRET action item");
    vi.mocked(getOptionalAuthUser).mockResolvedValue(stranger);
    expect(await page()).not.toContain("SECRET action item");
    vi.mocked(getOptionalAuthUser).mockResolvedValue(owner);
    expect(await page()).toContain("SECRET action item");
  });

  it("withholds its comments when an ordinary version is compared with it", async () => {
    vi.mocked(getRecordingBySlug).mockImplementation(async (slug) =>
      slug === "abc"
        ? rec({ clientFacing: false })
        : rec({ id: "old", slug: "old", clientFacing: true })
    );
    vi.mocked(listCommentsForRecording).mockImplementation(async (id) =>
      id === "old" ? [{ ...(comment as object), body: "HIDDEN comment" } as never] : []
    );
    expect(await page({ compare: "1" })).not.toContain("HIDDEN");
    vi.mocked(getOptionalAuthUser).mockResolvedValue(owner);
    expect(await page({ compare: "1" })).toContain("HIDDEN");
  });
});

describe("link preview", () => {
  it("uses the recording's own title, never the AI title or summary", async () => {
    const meta = JSON.stringify(await generateMetadata({ params }));
    expect(meta).toContain("Your walkthrough");
    expect(meta).not.toContain("SECRET");
    vi.mocked(getRecordingBySlug).mockResolvedValue(rec({ title: null }));
    expect(JSON.stringify(await generateMetadata({ params }))).not.toContain("SECRET");
  });

  it("keeps the summary for an ordinary recording", async () => {
    vi.mocked(getRecordingBySlug).mockResolvedValue(rec({ clientFacing: false }));
    expect((await generateMetadata({ params })).description).toBe("SECRET summary");
  });
});

describe("public routes of a client-facing recording", () => {
  const url = "http://x/api/v/abc";
  const post = () =>
    postComment(
      new Request(url, {
        method: "POST",
        body: JSON.stringify({ name: "Visitor", email: "v@example.com", body: "Hello", timestampSec: 0 }),
      }),
      { params }
    );
  const calls = {
    "transcript-words": () => getWords(new Request(url), { params }),
    "GET comments": () => getComments(new Request(url), { params }),
    "POST comments": post,
  };

  it.each(Object.entries(calls))("%s refuses visitors", async (_name, call) => {
    for (const user of [null, stranger]) {
      vi.mocked(getOptionalAuthUser).mockResolvedValue(user);
      const res = await call();
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "not_available" });
    }
    expect(getTranscriptWordsByRecording).not.toHaveBeenCalled();
    expect(listCommentsForRecording).not.toHaveBeenCalled();
    expect(createComment).not.toHaveBeenCalled();
  });

  it.each(Object.entries(calls))("%s serves the owner", async (_name, call) => {
    vi.mocked(getOptionalAuthUser).mockResolvedValue(owner);
    expect((await call()).ok).toBe(true);
  });

  it.each(Object.entries(calls))("%s only says locked when it is locked", async (_name, call) => {
    vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec({ passwordHash: "hash" }));
    vi.mocked(isUnlockedForStack).mockResolvedValue(false);
    expect(await (await call()).json()).toEqual({ error: "locked" });
  });

  it.each(["transcript-words", "GET comments"] as const)(
    "%s still serves visitors of an ordinary recording",
    async (name) => {
      vi.mocked(getRecordingRefBySlug).mockResolvedValue(rec({ clientFacing: false }));
      expect((await calls[name]()).status).toBe(200);
    }
  );
});

describe("PATCH /api/recordings/:id/client-facing", () => {
  const patch = (body: unknown) =>
    PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify(body) }), {
      params: Promise.resolve({ id: "rec-1" }),
    });

  beforeEach(() => {
    vi.mocked(requireAuth).mockResolvedValue(owner);
    vi.mocked(updateRecordingClientFacing).mockResolvedValue(true);
  });

  it("sets the flag as the signed-in owner", async () => {
    const res = await patch({ clientFacing: true });
    expect(await res.json()).toEqual({ ok: true, clientFacing: true });
    expect(updateRecordingClientFacing).toHaveBeenCalledWith({
      id: "rec-1",
      ownerId: "owner-1",
      clientFacing: true,
    });
  });

  it.each([{}, { clientFacing: "true" }, null])("refuses %j", async (body) => {
    expect((await patch(body)).status).toBe(400);
    expect(updateRecordingClientFacing).not.toHaveBeenCalled();
  });

  it("404s a recording that is not theirs", async () => {
    vi.mocked(updateRecordingClientFacing).mockResolvedValue(false);
    expect((await patch({ clientFacing: true })).status).toBe(404);
  });
});
