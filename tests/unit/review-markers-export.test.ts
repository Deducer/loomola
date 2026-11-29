import { describe, expect, it } from "vitest";
import { buildThreads, type ReviewComment } from "@/lib/review/comments";
import { buildCommentsCsv, buildMarkersEdl, timelineTimecode } from "@/lib/review/markers-export";

const c = (id: string, t: number, extra: Partial<ReviewComment> = {}): ReviewComment => ({
  id,
  commenterName: "Ana",
  body: `note ${id}`,
  timestampSec: t,
  endSec: null,
  annotation: null,
  parentId: null,
  resolvedAt: null,
  createdAt: "2026-11-29T10:00:00.000Z",
  ...extra,
});

describe("timelineTimecode", () => {
  it("labels a frame count at the timebase, offset by the timeline start", () => {
    expect(timelineTimecode(0, 24)).toBe("01:00:00:00");
    expect(timelineTimecode(62 * 24 + 7, 24)).toBe("01:01:02:07");
    expect(timelineTimecode(30, 30, 0)).toBe("00:00:01:00");
  });
});

describe("29.97 footage", () => {
  it("counts real frames, so an hour in lands on frame 107892, not 108000", () => {
    const fps = 30000 / 1001;
    const edl = buildMarkersEdl(buildThreads([c("a", 3600)]), { title: "x", fps });
    // 3600 s × 29.97 = 107892 frames → 00:59:56:12 of 30-frame NDF timecode.
    expect(edl).toContain("01:59:56:12");
  });
});

describe("buildMarkersEdl", () => {
  const threads = buildThreads([
    c("a", 2, { body: "Too | dark\nhere", annotation: { pin: { x: 0.5, y: 0.5 } } }),
    c("b", 10, { endSec: 12, resolvedAt: "2026-11-29T11:00:00.000Z" }),
    c("r", 2, { parentId: "a", body: "agreed" }),
  ]);
  const edl = buildMarkersEdl(threads, { title: "Hero v3", fps: 24 });

  it("writes one Resolve marker event per thread", () => {
    expect(edl).toContain("TITLE: Hero v3 Comments");
    expect(edl).toContain("001  001      V     C        01:00:02:00 01:00:02:01 01:00:02:00 01:00:02:01");
    expect(edl).toContain(" |C:ResolveColorBlue |M:#1 Ana: Too dark here [drawing] (+1 reply) |D:1");
  });

  it("gives range comments their length and resolved ones green", () => {
    expect(edl).toContain("01:00:10:00 01:00:12:00");
    expect(edl).toContain("|C:ResolveColorGreen |M:#2 Ana: note b |D:48");
  });
});

describe("buildCommentsCsv", () => {
  it("defuses formulas in visitor text", () => {
    const csv = buildCommentsCsv(buildThreads([c("a", 1, { commenterName: "=HYPERLINK(1)", body: "-2+3" })]), null);
    expect(csv).toContain(`"'=HYPERLINK(1)"`);
    expect(csv).toContain(`"'-2+3"`);
  });

  it("lists comments and replies, quoting where needed", () => {
    const csv = buildCommentsCsv(buildThreads([c("a", 2, { body: 'Say "hi", ok' }), c("r", 2, { parentId: "a" })]), 24);
    const lines = csv.trim().split("\r\n");
    expect(lines).toHaveLength(3);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(lines[1]).toContain('"Say ""hi"", ok"');
    expect(lines[2].split(",")[8]).toBe("1");
  });
});
