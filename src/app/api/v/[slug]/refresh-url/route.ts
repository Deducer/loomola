import { NextResponse } from "next/server";
import { getRecordingRefBySlug } from "@/db/queries/recordings";
import { presignGet } from "@/lib/r2/presigned-get";
import { canViewRecording } from "@/lib/viewer/can-view";
import { playbackKeyFor } from "@/lib/playback/watchable";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ slug: string }> }
) {
  const { slug } = await params;
  const rec = await getRecordingRefBySlug(slug);
  if (!rec) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  const playbackKey = playbackKeyFor(rec);
  if (!playbackKey) {
    return NextResponse.json({ error: "not_ready" }, { status: 409 });
  }
  if (!(await canViewRecording(request, slug, rec))) {
    return NextResponse.json({ error: "locked" }, { status: 403 });
  }
  const url = await presignGet(playbackKey);
  return NextResponse.json({ url });
}
