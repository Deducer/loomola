import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { deliveries, mediaObjects, brandProfiles } from "@/db/schema";
import { requireAuth } from "@/lib/require-auth";
import { isEmailConfigured } from "@/lib/mail/mailgun";
import { getBoss } from "@/lib/queue/boss";
import { DELIVERY_JOB } from "@/lib/delivery/job";
import { requestSchema } from "@/lib/delivery/model";

type Params = { params: Promise<{ id: string }> };
function fail(message: string, status = 400) {
  return Response.json({ message }, { status });
}
async function source(request: Request, ctx: Params) {
  const { id } = await ctx.params;
  const user = await requireAuth(request);
  if (!z.uuid().safeParse(id).success) return;
  return (
    await db
      .select({ rec: mediaObjects, brand: brandProfiles })
      .from(mediaObjects)
      .leftJoin(
        brandProfiles,
        and(
          eq(mediaObjects.brandProfileId, brandProfiles.id),
          eq(brandProfiles.ownerId, user.id),
        ),
      )
      .where(
        and(
          eq(mediaObjects.id, id),
          eq(mediaObjects.ownerId, user.id),
          isNull(mediaObjects.deletedAt),
          eq(mediaObjects.type, "video"),
        ),
      )
  )[0];
}
export async function GET(request: Request, ctx: Params) {
  const row = await source(request, ctx);
  if (!row) return fail("Recording unavailable", 404);
  const list = await db
    .select({
      id: deliveries.id,
      libraryId: deliveries.libraryId,
      state: sql<string>`case when expires_at <= now() then 'expired' else state end`,
      expires: deliveries.expiresAt,
      recipient: deliveries.recipient,
      feedback: deliveries.feedback,
      title: sql<string>`settings->>'title'`,
      count: sql<number>`(select count(*)::int from delivery_messages where delivery_id = ${deliveries.id})`,
    })
    .from(deliveries)
    .where(eq(deliveries.recordingId, row.rec.id))
    .orderBy(desc(deliveries.createdAt));
  return Response.json(list, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
export async function POST(request: Request, ctx: Params) {
  const row = await source(request, ctx);
  if (!row) return fail("Recording unavailable", 404);
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    return fail("JSON required");
  const input = requestSchema.safeParse(await request.json().catch(() => null));
  if (!input.success)
    return fail("Check the title, address, selection and button link.");
  const { recipient, feedback, days, cut, library, ...settings } = input.data;
  const { rec, brand } = row;
  if (!recipient && rec.passwordHash)
    return fail("This recording requires a named recipient.");
  if (recipient && !isEmailConfigured())
    return fail("Email verification is unavailable.", 503);
  if (
    rec.status !== "ready" ||
    !rec.r2CompositeKey ||
    !rec.durationSeconds ||
    settings.start !== Number(rec.trimStartSec ?? 0) ||
    settings.end !== Number(rec.trimEndSec ?? rec.durationSeconds) ||
    (cut?.end ?? settings.end) > Number(rec.durationSeconds) + 0.05
  )
    return fail("Selection changed. Refresh and check the saved trim.", 409);
  const brandId = brand?.id ?? "unbranded";
  const [copy] = await db.transaction(async (tx) => {
    let libraryId: string | null = null;
    if (library && recipient) {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${rec.ownerId + recipient + brandId},0))`,
      );
      const [existing] = await tx
        .select({ id: deliveries.libraryId })
        .from(deliveries)
        .innerJoin(mediaObjects, eq(mediaObjects.id, deliveries.recordingId))
        .where(
          and(
            eq(mediaObjects.ownerId, rec.ownerId),
            eq(deliveries.recipient, recipient),
            sql`library_id is not null and settings->>'brandId'=${brandId}`,
          ),
        )
        .limit(1);
      libraryId = existing?.id ?? randomUUID();
    }
    return tx
      .insert(deliveries)
      .values({
        recordingId: rec.id,
        libraryId,
        recipient,
        feedback,
        expiresAt: new Date(Date.now() + days * 86400000),
        settings: {
          ...settings,
          ...cut,
          source: rec.r2CompositeKey!,
          brandId,
          brand: brand
            ? {
                name: brand.name,
                accent: brand.accentColor,
                darkKey: brand.logoR2KeyDark,
                logoKey: brand.logoR2Key,
                logo: brand.logoUrl,
              }
            : null,
        },
      })
      .returning({ id: deliveries.id });
  });
  try {
    const boss = await getBoss();
    if (
      !(await boss.send(DELIVERY_JOB, copy, {
        retryLimit: 1,
        retryDelay: 30,
        expireInSeconds: 7200,
      }))
    )
      throw new Error();
  } catch {
    await db
      .update(deliveries)
      .set({ state: "failed" })
      .where(
        and(eq(deliveries.id, copy.id), eq(deliveries.state, "rendering")),
      );
    return fail("Could not start the export. Try again.", 503);
  }
  return Response.json(copy, { status: 202 });
}
export async function PATCH(request: Request, ctx: Params) {
  const row = await source(request, ctx);
  if (!row) return fail("Recording unavailable", 404);
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    return fail("JSON required");
  const data = z
    .object({
      id: z.uuid(),
      action: z.enum(["publish", "revoke"]),
      reviewed: z.boolean().optional(),
    })
    .safeParse(await request.json().catch(() => null));
  if (!data.success) return fail("Invalid action");
  const publishing = data.data.action === "publish";
  const [result] = await db
    .update(deliveries)
    .set({ state: publishing ? "live" : "revoked" })
    .where(
      and(
        eq(deliveries.id, data.data.id),
        eq(deliveries.recordingId, row.rec.id),
        publishing
          ? and(
              eq(deliveries.state, "draft"),
              data.data.reviewed
                ? undefined
                : sql`coalesce(jsonb_array_length(result->'privacy'->'findings'),0)=0`,
              gt(deliveries.expiresAt, new Date()),
              row.rec.passwordHash ? sql`recipient is not null` : undefined,
            )
          : undefined,
      ),
    )
    .returning({ id: deliveries.id });
  return result
    ? Response.json(result)
    : fail("This copy is no longer available for that action.", 409);
}
