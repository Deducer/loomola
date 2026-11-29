import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/require-auth";
import { getRecordingOwned } from "@/db/queries/recordings";
import { listCommentsForRecording } from "@/db/queries/comments";
import { buildThreads, toReviewComment } from "@/lib/review/comments";
import { buildCommentsCsv, buildMarkersEdl } from "@/lib/review/markers-export";

/** Owner download of a recording's comments: `?format=edl` (DaVinci Resolve
 *  timeline markers; `&start=0` for a timeline starting at 00:00:00:00) or
 *  `?format=csv`. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await requireAuth(request);
  const { id } = await params;
  const rec = await getRecordingOwned(id, user.id);
  if (!rec || rec.deletedAt) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const url = new URL(request.url);
  const format = url.searchParams.get("format") ?? "edl";
  if (format !== "edl" && format !== "csv") {
    return NextResponse.json({ error: "bad_format" }, { status: 400 });
  }
  const threads = buildThreads((await listCommentsForRecording(rec.id)).map(toReviewComment));
  const fps = rec.fps != null ? Number(rec.fps) : null;
  const title = rec.title || rec.slug;
  const body =
    format === "edl"
      ? buildMarkersEdl(threads, { title, fps, startHours: url.searchParams.get("start") === "0" ? 0 : 1 })
      : buildCommentsCsv(threads, fps);
  const filename = `${rec.slug}-comments.${format}`;
  return new NextResponse(body, {
    headers: {
      "content-type": format === "edl" ? "text/plain; charset=utf-8" : "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "private, no-store",
    },
  });
}
