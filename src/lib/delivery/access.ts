import { cookies } from "next/headers";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import { db } from "@/db";
import {
  deliveries,
  deliveryAccess,
  mediaObjects,
  deliveryMessages,
} from "@/db/schema";
import { getOptionalAuthUser } from "@/lib/require-auth";
import { visible } from "./model";

export const cookieName = (key: string) => "delivery_" + key;
export function proof(key: string, challenge: string, code: string) {
  const secret = process.env.VIEW_UNLOCK_SECRET;
  if (!secret) throw new Error("Viewer verification unavailable");
  return createHmac("sha256", secret)
    .update(["delivery", key, challenge, code].join(":"))
    .digest("hex");
}
export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

export async function access(key: string) {
  if (!z.uuid().safeParse(key).success) return null;
  const [row] = await db
    .select({ copy: deliveries, owner: mediaObjects.ownerId })
    .from(deliveries)
    .innerJoin(mediaObjects, eq(deliveries.recordingId, mediaObjects.id))
    .where(
      and(
        eq(deliveries.id, key),
        eq(mediaObjects.type, "video"),
        isNull(mediaObjects.deletedAt),
      ),
    );
  if (!row || !row.copy.result) return null;
  const { copy, owner } = row;
  const isOwner = owner === (await getOptionalAuthUser())?.id;
  if (!visible(copy.state, copy.expiresAt, isOwner)) return null;
  let allowed = isOwner || copy.recipient === null;
  if (!allowed) {
    const token = (await cookies()).get(
      cookieName(copy.libraryId ?? key),
    )?.value;
    if (token) {
      const [session] = await db
        .select({ id: deliveryAccess.id })
        .from(deliveryAccess)
        .innerJoin(deliveries, eq(deliveries.id, deliveryAccess.deliveryId))
        .innerJoin(mediaObjects, eq(mediaObjects.id, deliveries.recordingId))
        .where(
          and(
            copy.libraryId && copy.recipient
              ? and(
                  eq(deliveries.libraryId, copy.libraryId),
                  eq(deliveries.recipient, copy.recipient),
                  eq(mediaObjects.ownerId, owner),
                  isNull(mediaObjects.deletedAt),
                  eq(deliveries.state, "live"),
                  gt(deliveries.expiresAt, new Date()),
                  sql`settings->>'brandId'=${copy.settings.brandId}`,
                )
              : eq(deliveryAccess.deliveryId, key),
            eq(deliveryAccess.verified, true),
            eq(deliveryAccess.proof, digest(token)),
            gt(deliveryAccess.expiresAt, new Date()),
          ),
        );
      allowed = !!session;
    }
  }
  return { copy, owner, isOwner, allowed };
}
export function messages(key: string) {
  const m = deliveryMessages;
  return db
    .select({
      id: m.id,
      createdAt: m.createdAt,
      atSec: m.atSec,
      fromOwner: m.fromOwner,
      parentId: m.parentId,
      body: m.body,
    })
    .from(m)
    .where(eq(m.deliveryId, key))
    .orderBy(m.createdAt);
}
