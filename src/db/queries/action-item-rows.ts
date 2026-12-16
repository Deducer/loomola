import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { actionItems, folders, mediaObjects } from "@/db/schema";
import { mergeGenerated, type GeneratedItem } from "@/lib/action-items/merge";

export type ActionItemRow = typeof actionItems.$inferSelect;

export type ActionItemPatch = Partial<{
  text: string;
  state: "suggested" | "approved" | "rejected";
  assigneePersonId: string | null;
  assigneeLabel: string | null;
  isMine: boolean | null;
  project: string | null;
  dueOn: string | null;
  position: number;
}>;

const EDIT_FIELDS = ["text", "assigneePersonId", "assigneeLabel", "project", "dueOn"] as const;

/** Called whenever the notes pipeline saves a list. Audio notes only. */
export async function syncGeneratedActionItems(mediaObjectId: string, generated: GeneratedItem[]): Promise<void> {
  await db.transaction(async (tx) => {
    const [media] = await tx
      .select({ ownerId: mediaObjects.ownerId, type: mediaObjects.type, finalizedAt: mediaObjects.actionsFinalizedAt })
      .from(mediaObjects)
      .where(eq(mediaObjects.id, mediaObjectId))
      .for("update")
      .limit(1);
    if (!media || media.type !== "audio") return;
    const existing = await tx.select().from(actionItems).where(eq(actionItems.mediaObjectId, mediaObjectId));
    const { deleteIds, insert } = mergeGenerated(existing, generated, media.finalizedAt !== null);
    if (deleteIds.length) await tx.delete(actionItems).where(inArray(actionItems.id, deleteIds));
    if (insert.length === 0) return;
    const start = existing.filter((row) => !deleteIds.includes(row.id)).reduce((max, row) => Math.max(max, row.position + 1), 0);
    await tx.insert(actionItems).values(
      insert.map((item, index) => ({
        mediaObjectId,
        ownerId: media.ownerId,
        position: start + index,
        text: item.text.slice(0, 1000),
        timestampSec: typeof item.timestamp_sec === "number" ? item.timestamp_sec : null,
      }))
    );
  });
}

export async function listActionItemRows(mediaObjectId: string) {
  const [media] = await db
    .select({ finalizedAt: mediaObjects.actionsFinalizedAt, created: mediaObjects.createdAt, folder: folders.name })
    .from(mediaObjects)
    .leftJoin(folders, eq(folders.id, mediaObjects.folderId))
    .where(eq(mediaObjects.id, mediaObjectId))
    .limit(1);
  const items = await db
    .select()
    .from(actionItems)
    .where(eq(actionItems.mediaObjectId, mediaObjectId))
    .orderBy(asc(actionItems.position), asc(actionItems.createdAt));
  return { created: media?.created, folder: media?.folder, finalizedAt: media?.finalizedAt ?? null, items };
}

export async function addActionItemRow(mediaObjectId: string, ownerId: string, text: string): Promise<ActionItemRow | "finalized"> {
  return db.transaction(async (tx) => {
    const [media] = await tx
      .select({ finalizedAt: mediaObjects.actionsFinalizedAt })
      .from(mediaObjects)
      .where(eq(mediaObjects.id, mediaObjectId))
      .for("update")
      .limit(1);
    if (media?.finalizedAt) return "finalized";
    const [{ next }] = await tx
      .select({ next: sql<number>`coalesce(max(${actionItems.position}) + 1, 0)` })
      .from(actionItems)
      .where(eq(actionItems.mediaObjectId, mediaObjectId));
    const [row] = await tx
      .insert(actionItems)
      // Typed by the owner, so it starts approved.
      .values({ mediaObjectId, ownerId, text, origin: "manual", state: "approved", position: Number(next) })
      .returning();
    return row;
  });
}

/** Edits and approve / reject. Refused once the meeting is finalized. */
export async function patchActionItemRow(mediaObjectId: string, itemId: string, patch: ActionItemPatch): Promise<ActionItemRow | "finalized" | null> {
  return db.transaction(async (tx) => {
    const [media] = await tx
      .select({ finalizedAt: mediaObjects.actionsFinalizedAt })
      .from(mediaObjects)
      .where(eq(mediaObjects.id, mediaObjectId))
      .for("update")
      .limit(1);
    if (media?.finalizedAt) return "finalized";
    const edited = EDIT_FIELDS.some((field) => patch[field] !== undefined);
    const [row] = await tx
      .update(actionItems)
      .set({ ...patch, ...(edited ? { editedAt: sql`now()` } : {}), updatedAt: sql`now()` })
      .where(and(eq(actionItems.id, itemId), eq(actionItems.mediaObjectId, mediaObjectId)))
      .returning();
    return row ?? null;
  });
}

export async function deleteActionItemRow(mediaObjectId: string, itemId: string): Promise<"ok" | "finalized" | null> {
  // Deleting is a rejection that stays on record, so regenerating the notes cannot bring the item back.
  const result = await patchActionItemRow(mediaObjectId, itemId, { state: "rejected" });
  return result === "finalized" ? "finalized" : result ? "ok" : null;
}

/** Locks the list: whatever is not approved becomes rejected. */
export async function finalizeActionItems(mediaObjectId: string): Promise<{ finalizedAt: Date; approved: number }> {
  return db.transaction(async (tx) => {
    await tx.select({ id: mediaObjects.id }).from(mediaObjects).where(eq(mediaObjects.id, mediaObjectId)).for("update");
    await tx
      .update(actionItems)
      .set({ state: "rejected", updatedAt: sql`now()` })
      .where(and(eq(actionItems.mediaObjectId, mediaObjectId), eq(actionItems.state, "suggested")));
    const [media] = await tx
      .update(mediaObjects)
      .set({ actionsFinalizedAt: sql`coalesce(${mediaObjects.actionsFinalizedAt}, now())` })
      .where(eq(mediaObjects.id, mediaObjectId))
      .returning({ finalizedAt: mediaObjects.actionsFinalizedAt });
    const [{ approved }] = await tx
      .select({ approved: sql<number>`count(*)` })
      .from(actionItems)
      .where(and(eq(actionItems.mediaObjectId, mediaObjectId), eq(actionItems.state, "approved")));
    return { finalizedAt: media.finalizedAt as Date, approved: Number(approved) };
  });
}

export async function reopenActionItems(mediaObjectId: string): Promise<void> {
  await db.update(mediaObjects).set({ actionsFinalizedAt: null }).where(eq(mediaObjects.id, mediaObjectId));
}
