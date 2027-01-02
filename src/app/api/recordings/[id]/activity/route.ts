import { eq, desc, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { deliveries, playbackVisits as visits } from "@/db/schema";
import { getRecordingOwned } from "@/db/queries/recordings";
import { requireAuth } from "@/lib/require-auth";
import { merge, type ActivityRow } from "@/lib/activity/coverage";

export async function GET(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const { id } = await ctx.params;
  const user = await requireAuth(request);
  if (
    !z.uuid().safeParse(id).success ||
    !(await getRecordingOwned(id, user.id))
  )
    return new Response(null, { status: 404 });
  const records = await db
    .select({
      visit: visits,
      recipient: deliveries.recipient,
      title: sql<string | null>`settings->>'title'`,
      state: deliveries.state,
      expires: deliveries.expiresAt,
    })
    .from(visits)
    .leftJoin(deliveries, eq(deliveries.id, visits.deliveryId))
    .where(eq(visits.recordingId, id))
    .orderBy(desc(visits.updatedAt))
    .limit(501);
  const groups = new Map<string, ActivityRow>();
  for (const { visit: v, recipient, title, state, expires } of records.slice(
    0,
    500,
  )) {
    const key = [v.viewer, v.deliveryId, v.start, v.end].join("/");
    const row: ActivityRow = groups.get(key) ?? {
      title: title ?? "Original link",
      recipient,
      deliveryId: v.deliveryId,
      available:
        !v.deliveryId ||
        !!(state === "live" && expires && expires > new Date()),
      visits: [],
      start: v.start,
      end: v.end,
      coverage: [],
      seconds: 0,
      completed: false,
    };
    row.visits.push({
      when: v.updatedAt.toISOString(),
      position: v.position,
      elapsed: v.elapsed,
      clicks: v.clicks,
      played: v.ranges.length > 0,
    });
    row.coverage = merge([...row.coverage, ...v.ranges]);
    row.seconds += v.seconds;
    row.completed ||= v.completed;
    groups.set(key, row);
  }
  return Response.json(
    { rows: [...groups.values()], limited: records.length > 500 },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
