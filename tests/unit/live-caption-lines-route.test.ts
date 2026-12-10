import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAudioNoteAccess } from "@/db/queries/notes";
import { appendLiveCaptionLines } from "@/db/queries/live-captions";
import { POST } from "@/app/api/notes/[id]/transcript/live-lines/route";

vi.mock("@/db/queries/notes", () => ({ getAudioNoteAccess: vi.fn() }));
vi.mock("@/db/queries/live-captions", () => ({ appendLiveCaptionLines: vi.fn() }));
vi.mock("@/lib/require-auth", () => ({
  requireAuth: vi.fn(async () => ({ id: "owner-1" })),
}));

const line = { key: "run-mic-1200", source: "mic", text: "Replace that shot", startSec: 1.2, endSec: 2.5 };

function post(body: unknown) {
  return POST(
    new Request("https://loom.example.com/api/notes/n1/transcript/live-lines", {
      method: "POST",
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: "n1" }) }
  );
}

describe("POST /api/notes/:id/transcript/live-lines", () => {
  beforeEach(() => {
    process.env.ENABLE_GRANOLA = "true";
    process.env.ENABLE_PARTNER = "true";
    vi.mocked(getAudioNoteAccess).mockResolvedValue({ id: "n1", ownerId: "owner-1" } as never);
    vi.mocked(appendLiveCaptionLines).mockResolvedValue({ inserted: 1 });
  });
  afterEach(() => {
    vi.clearAllMocks();
    delete process.env.ENABLE_PARTNER;
    delete process.env.ENABLE_GRANOLA;
  });

  it("is a 404 while the partner flag is off, and stores nothing", async () => {
    delete process.env.ENABLE_PARTNER;
    expect((await post({ lines: [line] })).status).toBe(404);
    expect(appendLiveCaptionLines).not.toHaveBeenCalled();
  });

  it("needs Granola on as well", async () => {
    delete process.env.ENABLE_GRANOLA;
    expect((await post({ lines: [line] })).status).toBe(404);
  });

  it("is a 404 for a note the caller does not own", async () => {
    vi.mocked(getAudioNoteAccess).mockResolvedValue(null);
    expect((await post({ lines: [line] })).status).toBe(404);
  });

  it("stores the lines under the note's owner", async () => {
    const res = await post({ lines: [line] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, inserted: 1 });
    expect(appendLiveCaptionLines).toHaveBeenCalledWith({
      mediaObjectId: "n1",
      ownerId: "owner-1",
      lines: [{ ...line }],
    });
  });

  it.each([
    ["an unknown source", { ...line, source: "screen" }],
    ["empty text", { ...line, text: "   " }],
    ["an end before the start", { ...line, startSec: 5, endSec: 1 }],
    ["no key", { ...line, key: "" }],
  ])("rejects %s", async (_name, bad) => {
    expect((await post({ lines: [bad] })).status).toBe(400);
    expect(appendLiveCaptionLines).not.toHaveBeenCalled();
  });

  it("rejects an empty batch and a batch over 200 lines", async () => {
    expect((await post({ lines: [] })).status).toBe(400);
    const many = Array.from({ length: 201 }, (_, i) => ({ ...line, key: `k${i}` }));
    expect((await post({ lines: many })).status).toBe(400);
  });
});
