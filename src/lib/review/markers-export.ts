import { formatTimecode, frameIndex } from "./frames";
import type { CommentThread } from "./comments";

/**
 * Comments → editor markers. The EDL is the marker form DaVinci Resolve
 * imports (Timeline → Import → Timeline Markers from EDL): one event per
 * comment, its note after "|M:", colour after "|C:", length in frames after
 * "|D:". Timecodes are non-drop at the rounded frame rate (24, 25, 30, 60),
 * offset by the timeline's start (Resolve's default is 01:00:00:00).
 */
/** Timeline timecode for a frame count. Frames are counted at the real rate
 *  (29.97 has 29.97 frames a second) but labelled at the rounded timebase,
 *  as non-drop timecode does; counting seconds × 30 instead drifts about
 *  3.6 s an hour on 29.97 footage. */
export function timelineTimecode(frame: number, timebase: number, startHours = 1): string {
  const frames = Math.max(0, frame) + startHours * 3600 * timebase;
  const ff = frames % timebase;
  const totalSec = Math.floor(frames / timebase);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(totalSec / 3600))}:${pad(Math.floor((totalSec % 3600) / 60))}:${pad(totalSec % 60)}:${pad(ff)}`;
}

function oneLine(text: string, max = 200): string {
  const flat = text.replace(/[\r\n\t|]+/g, " ").replace(/\s+/g, " ").trim();
  // ASCII only: Resolve's EDL reader isn't reliably UTF-8.
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
}

export function markerNote(t: CommentThread): string {
  const replies = t.replies.length > 0 ? ` (+${t.replies.length} repl${t.replies.length === 1 ? "y" : "ies"})` : "";
  const drawing = t.annotation ? " [drawing]" : "";
  return oneLine(`#${t.number} ${t.commenterName}: ${t.body}${drawing}${replies}`);
}

/** Non-drop-frame timecode: a 29.97 drop-frame timeline needs DF, which
 *  this doesn't write. */
export function buildMarkersEdl(
  threads: CommentThread[],
  opts: { title: string; fps: number | null; startHours?: number }
): string {
  const rate = opts.fps && opts.fps > 0 ? opts.fps : 30;
  const timebase = Math.max(1, Math.round(rate));
  const start = opts.startHours ?? 1;
  const lines = [`TITLE: ${oneLine(opts.title, 70)} Comments`, "FCM: NON-DROP FRAME", ""];
  threads.forEach((t, i) => {
    const inFrame = frameIndex(t.timestampSec, rate);
    const durFrames = Math.max(1, t.endSec != null ? frameIndex(t.endSec, rate) - inFrame : 1);
    const inTc = timelineTimecode(inFrame, timebase, start);
    const outTc = timelineTimecode(inFrame + durFrames, timebase, start);
    const n = String(i + 1).padStart(3, "0");
    lines.push(`${n}  001      V     C        ${inTc} ${outTc} ${inTc} ${outTc}  `);
    lines.push(` |C:${t.resolvedAt ? "ResolveColorGreen" : "ResolveColorBlue"} |M:${markerNote(t)} |D:${durFrames}`);
    lines.push("");
  });
  return lines.join("\r\n");
}

function csvCell(value: string): string {
  // Visitor-typed text: a leading = + - @ would run as a formula in Excel
  // or Sheets, so it is prefixed with an apostrophe (shown as text).
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n']/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** One row per comment and reply, for spreadsheets or any other tool. */
export function buildCommentsCsv(threads: CommentThread[], fps: number | null): string {
  const header = ["number", "timecode", "start_sec", "end_sec", "status", "author", "comment", "has_drawing", "reply_to", "created_at"];
  const rows = [header.join(",")];
  for (const t of threads) {
    const base = [
      String(t.number),
      formatTimecode(t.timestampSec, fps),
      t.timestampSec.toFixed(3),
      t.endSec != null ? t.endSec.toFixed(3) : "",
      t.resolvedAt ? "resolved" : "open",
    ];
    rows.push([...base, t.commenterName, t.body, t.annotation ? "yes" : "no", "", t.createdAt].map(csvCell).join(","));
    for (const r of t.replies) {
      rows.push([...base, r.commenterName, r.body, "no", String(t.number), r.createdAt].map(csvCell).join(","));
    }
  }
  // BOM so Excel reads UTF-8 names correctly.
  return "\uFEFF" + rows.join("\r\n") + "\r\n";
}
