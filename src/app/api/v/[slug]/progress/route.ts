import { getRecordingRefBySlug } from "@/db/queries/recordings";
import { getOptionalAuthUser } from "@/lib/require-auth";
import { isUnlockedForStack } from "@/lib/viewer/stack-unlock";
import { recordActivity } from "@/lib/activity/record";
import { updateProgress } from "@/db/queries/views";
import { hashVisitor, hashVisitorIp } from "@/lib/viewer/visitor-id";
import { checkRateLimit } from "@/lib/rate-limit/check";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const rec = await getRecordingRefBySlug(slug);
  if (!rec) return new Response(null, { status: 404 });
  if ((await getOptionalAuthUser(request))?.id === rec.ownerId)
    return new Response(null, { status: 204 });
  if (!(await isUnlockedForStack(slug, rec)))
    return new Response(null, { status: 404 });
  const body = await request.json().catch(() => null);
  const start = Number(rec.trimStartSec ?? 0),
    end = Number(rec.trimEndSec ?? rec.durationSeconds);
  // Pages open during an upgrade can still send the old 30-second heartbeat.
  if (
    typeof body?.t === "number" &&
    Number.isFinite(body.t) &&
    body.t >= start &&
    body.t <= end + 1
  ) {
    if (
      !(
        await checkRateLimit({
          scope: "legacy-progress",
          key: hashVisitorIp(request),
          max: 60,
          windowSec: 300,
        })
      ).allowed
    )
      return new Response(null, { status: 429 });
    await updateProgress({
      mediaObjectId: rec.id,
      visitorHash: hashVisitor(request),
      currentTimeSec: body.t,
    });
    return new Response(null, { status: 204 });
  }
  if (rec.type !== "video" || rec.status !== "ready")
    return new Response(null, { status: 404 });
  return recordActivity(request, body, {
    title: rec.title ?? rec.aiTitle ?? "Untitled video",
    recordingId: rec.id,
    owner: rec.ownerId,
    deliveryId: null,
    verified: false,
    start,
    end,
  });
}
