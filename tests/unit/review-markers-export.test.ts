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

import { buildMarkersFcpxml, frameDurationFor } from "@/lib/review/markers-export";

describe("frameDurationFor", () => {
  it("uses 1001-based durations for NTSC rates", () => {
    expect(frameDurationFor(30000 / 1001)).toEqual({ num: 1001, den: 30000 });
    expect(frameDurationFor(23.976)).toEqual({ num: 1001, den: 24000 });
    expect(frameDurationFor(25)).toEqual({ num: 1, den: 25 });
    expect(frameDurationFor(60)).toEqual({ num: 1, den: 60 });
  });
});

describe("buildMarkersFcpxml", () => {
  const threads = buildThreads([
    c("a", 2.5, { body: 'Too "dark" & <flat>' }),
    c("b", 10, { endSec: 12, resolvedAt: "2026-11-29T11:00:00.000Z" }),
    c("r", 2.5, { parentId: "a", body: "agreed" }),
  ]);
  const xml = buildMarkersFcpxml(threads, {
    title: "Hero v3",
    mediaFilename: "abc-playback.mp4",
    durationSec: 30,
    fps: 24,
    width: 1080,
    height: 1920,
    hasAudio: true,
  });

  it("puts frame-aligned to-do markers on the clip, resolved ones completed", () => {
    expect(xml).toContain('<fcpxml version="1.10">');
    expect(xml).toContain('<format id="r1" frameDuration="1/24s" width="1080" height="1920"/>');
    expect(xml).toContain('<marker start="60/24s" duration="1/24s" value="#1 Ana: Too &quot;dark&quot; &amp; &lt;flat&gt; (+1 reply)" completed="0" note="Ana: agreed"/>');
    expect(xml).toContain('<marker start="240/24s" duration="48/24s" value="#2 Ana: note b" completed="1"/>');
  });

  it("references the downloadable file and has a browser clip and a project", () => {
    expect(xml).toContain('src="file:///abc-playback.mp4"');
    expect(xml.match(/<asset-clip /g)).toHaveLength(2);
    expect(xml).toContain('<project name="Hero v3 (comments)">');
  });
});
