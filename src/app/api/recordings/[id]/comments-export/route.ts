import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/require-auth";
import { getRecordingOwned } from "@/db/queries/recordings";
import { listCommentsForRecording } from "@/db/queries/comments";
import { buildThreads, toReviewComment } from "@/lib/review/comments";
import { buildCommentsCsv, buildMarkersEdl, buildMarkersFcpxml } from "@/lib/review/markers-export";
import { probeVideoInfo } from "@/lib/review/probe-fps";
import { presignGet } from "@/lib/r2/presigned-get";
import { extensionForKey } from "@/lib/recordings/artifact-keys";

/** Owner download of a recording's comments as editor markers:
 *  `?format=fcpxml` (Final Cut Pro: a clip carrying every comment as a
 *  marker), `?format=edl` (DaVinci Resolve timeline markers; `&start=0` for
 *  a timeline starting at 00:00:00:00) or `?format=csv`. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await requireAuth(request);
  const { id } = await params;
  const rec = await getRecordingOwned(id, user.id);
  if (!rec || rec.deletedAt) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const url = new URL(request.url);
  const format = url.searchParams.get("format") ?? "fcpxml";
  if (format !== "edl" && format !== "csv" && format !== "fcpxml") {
    return NextResponse.json({ error: "bad_format" }, { status: 400 });
  }
  const threads = buildThreads((await listCommentsForRecording(rec.id)).map(toReviewComment));
  const fps = rec.fps != null ? Number(rec.fps) : null;
  const title = rec.title || rec.slug;
  let body: string;
  if (format === "fcpxml") {
    const trimmed = rec.trimStartSec != null && rec.trimEndSec != null;
    // Probe the file the export names below: playback.mp4 is capped at 1080p,
    // the composite a trimmed recording downloads is not.
    const key = trimmed
      ? (rec.r2CompositeKey ?? rec.playbackMp4Key)
      : (rec.playbackMp4Key ?? rec.r2CompositeKey);
    if (!key) return NextResponse.json({ error: "not_ready" }, { status: 409 });
    // Describe the real file so File > Relink Files accepts the download.
    const info = await probeVideoInfo(await presignGet(key)).catch(() => null);
    // The edit page's matching download: the playback MP4, or the composite
    // when a trim hides that one.
    const mediaFilename =
      rec.playbackMp4Key && !trimmed
        ? `${rec.slug}-playback.mp4`
        : `${rec.slug}-composite.${extensionForKey(rec.r2CompositeKey ?? key, "webm")}`;
    body = buildMarkersFcpxml(threads, {
      title,
      mediaFilename,
      durationSec: rec.durationSeconds != null ? Number(rec.durationSeconds) : 0,
      fps: info?.fps ?? fps,
      width: info?.width ?? 1920,
      height: info?.height ?? 1080,
      hasAudio: info?.hasAudio ?? true,
    });
  } else if (format === "edl") {
    body = buildMarkersEdl(threads, { title, fps, startHours: url.searchParams.get("start") === "0" ? 0 : 1 });
  } else {
    body = buildCommentsCsv(threads, fps);
  }
  const filename = `${rec.slug}-comments.${format}`;
  return new NextResponse(body, {
    headers: {
      "content-type":
        format === "csv"
          ? "text/csv; charset=utf-8"
          : format === "fcpxml"
            ? "application/xml; charset=utf-8"
            : "text/plain; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "private, no-store",
    },
  });
}
