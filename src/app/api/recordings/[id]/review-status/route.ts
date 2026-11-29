import { NextResponse } from "next/server";
import { and, eq, isNull, sql } from "drizzle-orm";
import { requireAuth } from "@/lib/require-auth";
import { db } from "@/db";
import { mediaObjects } from "@/db/schema";
import { parseReviewStatus } from "@/lib/review/review-status";

/** Owner-only: `{ status: "approved" | "needs_changes" | null }`. */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await requireAuth(request);
  const { id } = await params;
  const body = (await request.json().catch(() => ({}))) as { status?: unknown };
  const parsed = parseReviewStatus(body.status === undefined ? Symbol() : body.status);
  if (!parsed.ok) return NextResponse.json({ error: "bad_status" }, { status: 400 });
  const rows = await db
    .update(mediaObjects)
    .set({ reviewStatus: parsed.status, updatedAt: sql`now()` })
    .where(
      and(
        eq(mediaObjects.id, id),
        eq(mediaObjects.ownerId, user.id),
        eq(mediaObjects.type, "video"),
        isNull(mediaObjects.deletedAt)
      )
    )
    .returning({ id: mediaObjects.id });
  if (rows.length === 0) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json({ ok: true, status: parsed.status });
}
