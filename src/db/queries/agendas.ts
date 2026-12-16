import { and, asc, eq, gte, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { meetingAgendas as agendas, mediaObjects } from "@/db/schema";

export const occurrence = z.object({
  title: z.string().trim().min(1).max(300),
  startsAt: z.string().datetime({ offset: true }),
});
export const agendaBody = z.string().trim().min(1).max(20000);
export const agentDraft = occurrence.extend({
  eventKey: z.string().trim().min(1).max(500),
  project: z.string().trim().max(100).default(""),
  preparedBy: z.string().trim().min(1).max(80),
  body: agendaBody,
});

type Row = typeof agendas.$inferSelect;
function dto(row: Row) {
  return { id: row.id, title: row.title, startsAt: row.startsAt.toISOString(), project: row.project,
    preparedBy: row.preparedBy, body: row.body, revision: row.revision, ownerEdited: row.ownerEdited,
    updatedAt: row.updatedAt.toISOString(), recorded: !!row.mediaObjectId };
}

export async function listAgendas(owner: string, mediaId?: string) {
  const rows = await db.select().from(agendas).where(and(eq(agendas.ownerId, owner),
    mediaId ? eq(agendas.mediaObjectId, mediaId) :
      and(isNull(agendas.mediaObjectId), gte(agendas.startsAt, new Date(Date.now() - 3600000)))))
    .orderBy(asc(agendas.startsAt)).limit(mediaId ? 1 : 100);
  return rows.map(dto);
}

const bump = { revision: sql`${agendas.revision} + 1`, updatedAt: sql`now()` };
function match(input: z.infer<typeof occurrence>) {
  return and(eq(agendas.title, input.title), eq(agendas.startsAt, new Date(input.startsAt)));
}

// Trusted publisher, one provider key per occurrence. Only the schedule may
// move after a manual edit. An attached agenda is an immutable snapshot.
export async function publishAgenda(owner: string, draft: z.infer<typeof agentDraft>) {
  return db.transaction(async tx => {
    const rows = await tx.select().from(agendas).where(and(eq(agendas.ownerId, owner),
      or(eq(agendas.eventKey, draft.eventKey), match(draft)))).for("update");
    const current = rows[0];
    if (rows.length > 1 || (current && (current.eventKey !== draft.eventKey || current.project !== draft.project)))
      return "conflict";
    const startsAt = new Date(draft.startsAt);
    if (current?.mediaObjectId || startsAt.getTime() <= Date.now()) return "closed";
    if (!current) {
      const inserted = await tx.insert(agendas).values({ ...draft, startsAt, ownerId: owner })
        .onConflictDoNothing().returning({ id: agendas.id });
      return inserted.length ? "created" : "conflict";
    }
    const changed = current.title !== draft.title || current.startsAt.getTime() !== startsAt.getTime();
    if (!changed && current.ownerEdited) return "owner_edited";
    if (!changed && current.body === draft.body && current.preparedBy === draft.preparedBy) return "unchanged";
    await tx.update(agendas).set({ ...bump, startsAt, title: draft.title,
      ...(current.ownerEdited ? {} : { body: draft.body, preparedBy: draft.preparedBy }) })
      .where(eq(agendas.id, current.id));
    return current.ownerEdited ? "rescheduled" : "updated";
  });
}

export const editAgenda = occurrence.extend({
  id: z.string().uuid().optional(), revision: z.number().int().positive().optional(), body: agendaBody,
});
export async function saveAgenda(owner: string, edit: z.infer<typeof editAgenda>) {
  const fields = { ownerEdited: true, body: edit.body };
  const rows = edit.id
    ? await db.update(agendas).set({ ...fields, ...bump }).where(and(eq(agendas.ownerId, owner),
        eq(agendas.id, edit.id), eq(agendas.revision, edit.revision ?? 0), isNull(agendas.mediaObjectId))).returning()
    : await db.insert(agendas).values({ ...fields, title: edit.title, startsAt: new Date(edit.startsAt),
        ownerId: owner, project: "", preparedBy: "You" }).onConflictDoNothing().returning();
  return rows[0] ? dto(rows[0]) : null;
}

export async function attachAgenda(owner: string, mediaId: string, event: z.infer<typeof occurrence>) {
  return db.transaction(async tx => {
    const [note] = await tx.select({id:mediaObjects.id}).from(mediaObjects).where(and(
      eq(mediaObjects.id, mediaId), eq(mediaObjects.ownerId, owner), eq(mediaObjects.type,"audio"),
      isNull(mediaObjects.deletedAt))).for("update");
    if (!note) return null;
    const [existing] = await tx.select().from(agendas).where(and(eq(agendas.ownerId, owner),
      eq(agendas.mediaObjectId, mediaId)));
    if (existing) return dto(existing);
    const [row] = await tx.update(agendas).set({ mediaObjectId: mediaId }).where(and(
      eq(agendas.ownerId, owner), match(event), isNull(agendas.mediaObjectId))).returning();
    return row ? dto(row) : null;
  });
}
