import { and, desc, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { deliveries as d, mediaObjects as m } from "@/db/schema";
import { access } from "./access";

export async function library(id: string) {
  if (!z.uuid().safeParse(id).success) return null;
  const live = and(
    eq(d.libraryId, id),
    eq(d.state, "live"),
    gt(d.expiresAt, sql`now()`),
    isNotNull(d.recipient),
    isNotNull(d.result),
    eq(m.type, "video"),
    isNull(m.deletedAt),
  );
  const [first] = await db
    .select({ id: d.id })
    .from(d)
    .innerJoin(m, eq(d.recordingId, m.id))
    .where(live)
    .orderBy(desc(d.createdAt))
    .limit(1);
  if (!first) return null;
  const grant = await access(first.id);
  if (!grant || !grant.copy.recipient) return null;
  if (!grant.allowed) return { verify: first.id } as const;
  const { copy, owner } = grant;
  const items = await db
    .select({
      id: d.id,
      title: sql<string>`settings->>'title'`,
      duration: sql<number>`(result->>'duration')::float8`,
      created: d.createdAt,
      expires: d.expiresAt,
    })
    .from(d)
    .innerJoin(m, eq(d.recordingId, m.id))
    .where(
      and(
        live,
        eq(m.ownerId, owner),
        eq(d.recipient, grant.copy.recipient),
        sql`settings->>'brandId'=${copy.settings.brandId}`,
      ),
    )
    .orderBy(desc(d.createdAt));
  return { items, brand: copy.settings.brand } as const;
}
