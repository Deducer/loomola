import { asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { partnerEvents, partnerSessions } from "@/db/schema";

export type PartnerEventInput = {
  key: string;
  lane: "heard" | "facts" | "ideas";
  status?: "open" | "cancelled";
  title: string;
  detail?: string | null;
  sourceLabel?: string | null;
  sourceUrl?: string | null;
  evidence?: string | null;
  atSec?: number | null;
};

/** Heartbeat plus any new or changed events, in one transaction. */
export async function recordPartnerTick(params: {
  mediaObjectId: string;
  ownerId: string;
  playbook: string;
  lastSeq: number;
  events: PartnerEventInput[];
  /** "Saw this call, not following it." Never overrides a watcher that is following it. */
  declined?: boolean;
}): Promise<{ events: number }> {
  if (params.declined) {
    await db
      .insert(partnerSessions)
      .values({
        mediaObjectId: params.mediaObjectId,
        ownerId: params.ownerId,
        playbook: params.playbook,
        declined: true,
      })
      .onConflictDoNothing({ target: partnerSessions.mediaObjectId });
    return { events: 0 };
  }
  return db.transaction(async (tx) => {
    await tx
      .insert(partnerSessions)
      .values({
        mediaObjectId: params.mediaObjectId,
        ownerId: params.ownerId,
        playbook: params.playbook,
        lastSeq: params.lastSeq,
      })
      .onConflictDoUpdate({
        target: partnerSessions.mediaObjectId,
        set: { playbook: params.playbook, lastSeq: params.lastSeq, declined: false, lastSeenAt: sql`now()` },
      });
    for (const event of params.events) {
      const values = {
        status: event.status ?? "open",
        lane: event.lane,
        title: event.title,
        detail: event.detail ?? null,
        sourceLabel: event.sourceLabel ?? null,
        sourceUrl: event.sourceUrl ?? null,
        evidence: event.evidence ?? null,
        atSec: event.atSec ?? null,
      };
      await tx
        .insert(partnerEvents)
        .values({ mediaObjectId: params.mediaObjectId, ownerId: params.ownerId, clientKey: event.key, ...values })
        .onConflictDoUpdate({
          target: [partnerEvents.mediaObjectId, partnerEvents.clientKey],
          set: { ...values, updatedAt: sql`now()` },
        });
    }
    return { events: params.events.length };
  });
}

export async function readPartner(mediaObjectId: string) {
  const [session] = await db
    .select()
    .from(partnerSessions)
    .where(eq(partnerSessions.mediaObjectId, mediaObjectId))
    .limit(1);
  const events = await db
    .select()
    .from(partnerEvents)
    .where(eq(partnerEvents.mediaObjectId, mediaObjectId))
    .orderBy(asc(partnerEvents.createdAt));
  return { session: session ?? null, events };
}
