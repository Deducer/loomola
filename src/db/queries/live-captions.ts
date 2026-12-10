import { and, asc, desc, eq, gt, gte, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  liveCaptionLines,
  mediaObjects,
  noteAttachments,
  notes,
  people,
} from "@/db/schema";

export type LiveCaptionLineInput = {
  key: string;
  source: "mic" | "system";
  speaker?: number | null;
  text: string;
  startSec: number;
  endSec: number;
};

/** Append lines; a line whose key was already stored for this note is skipped. */
export async function appendLiveCaptionLines(params: {
  mediaObjectId: string;
  ownerId: string;
  lines: LiveCaptionLineInput[];
}): Promise<{ inserted: number }> {
  if (params.lines.length === 0) return { inserted: 0 };
  const rows = await db
    .insert(liveCaptionLines)
    .values(
      params.lines.map((line) => ({
        mediaObjectId: params.mediaObjectId,
        ownerId: params.ownerId,
        clientKey: line.key,
        source: line.source,
        speaker: line.speaker ?? null,
        text: line.text,
        startSec: line.startSec,
        endSec: line.endSec,
      }))
    )
    .onConflictDoNothing({
      target: [liveCaptionLines.mediaObjectId, liveCaptionLines.clientKey],
    })
    .returning({ seq: liveCaptionLines.seq });
  return { inserted: rows.length };
}

/** Notes that received a caption line in the last `withinSeconds`. */
export async function listLiveCaptionSessions(params: {
  ownerId: string;
  withinSeconds: number;
}) {
  // Passed as text: a Date inside a raw sql`` fragment is not serialised by the driver.
  const since = new Date(Date.now() - params.withinSeconds * 1000).toISOString();
  const active = await db
    .select({
      mediaObjectId: liveCaptionLines.mediaObjectId,
      lastSeq: sql<number>`max(${liveCaptionLines.seq})::int`,
      lineCount: sql<number>`count(*)::int`,
      firstLineAt: sql<Date>`min(${liveCaptionLines.createdAt})`,
      lastLineAt: sql<Date>`max(${liveCaptionLines.createdAt})`,
    })
    .from(liveCaptionLines)
    .where(eq(liveCaptionLines.ownerId, params.ownerId))
    .groupBy(liveCaptionLines.mediaObjectId)
    .having(sql`max(${liveCaptionLines.createdAt}) >= ${since}::timestamptz`);
  if (active.length === 0) return [];

  const media = await db
    .select({
      id: mediaObjects.id,
      slug: mediaObjects.slug,
      title: mediaObjects.title,
      attendees: mediaObjects.attendees,
      calendarEventTitle: mediaObjects.calendarEventTitle,
      calendarEventStartedAt: mediaObjects.calendarEventStartedAt,
    })
    .from(mediaObjects)
    .where(
      and(
        inArray(
          mediaObjects.id,
          active.map((row) => row.mediaObjectId)
        ),
        eq(mediaObjects.ownerId, params.ownerId),
        isNull(mediaObjects.deletedAt)
      )
    );

  const attendeeIds = [
    ...new Set(
      media.flatMap((m) =>
        Array.isArray(m.attendees)
          ? (m.attendees as unknown[]).filter((id): id is string => typeof id === "string")
          : []
      )
    ),
  ];
  const names = attendeeIds.length
    ? await db
        .select({ id: people.id, name: people.displayName })
        .from(people)
        .where(and(inArray(people.id, attendeeIds), eq(people.ownerId, params.ownerId)))
    : [];
  const nameById = new Map(names.map((p) => [p.id, p.name]));

  return media.map((m) => {
    const stats = active.find((row) => row.mediaObjectId === m.id)!;
    const ids = Array.isArray(m.attendees) ? (m.attendees as unknown[]) : [];
    return {
      id: m.id,
      slug: m.slug,
      title: m.title,
      calendarEventTitle: m.calendarEventTitle,
      calendarEventStartedAt: m.calendarEventStartedAt,
      attendees: ids
        .map((id) => (typeof id === "string" ? nameById.get(id) : undefined))
        .filter((name): name is string => Boolean(name)),
      lastSeq: stats.lastSeq,
      lineCount: stats.lineCount,
      firstLineAt: stats.firstLineAt,
      lastLineAt: stats.lastLineAt,
    };
  });
}

/** Everything new on one recording since the caller's cursors. */
export async function readLiveFeed(params: {
  mediaObjectId: string;
  sinceSeq: number;
  sinceScreenshotMs: number;
  limit: number;
}) {
  const lines = await db
    .select({
      seq: liveCaptionLines.seq,
      source: liveCaptionLines.source,
      speaker: liveCaptionLines.speaker,
      text: liveCaptionLines.text,
      startSec: liveCaptionLines.startSec,
      endSec: liveCaptionLines.endSec,
      createdAt: liveCaptionLines.createdAt,
    })
    .from(liveCaptionLines)
    .where(
      and(
        eq(liveCaptionLines.mediaObjectId, params.mediaObjectId),
        gt(liveCaptionLines.seq, params.sinceSeq)
      )
    )
    .orderBy(asc(liveCaptionLines.seq))
    .limit(params.limit);

  const screenshots = await db
    .select({
      id: noteAttachments.id,
      offsetMs: noteAttachments.offsetMs,
      description: noteAttachments.description,
    })
    .from(noteAttachments)
    .where(
      and(
        eq(noteAttachments.mediaObjectId, params.mediaObjectId),
        eq(noteAttachments.kind, "screenshot"),
        gte(noteAttachments.offsetMs, params.sinceScreenshotMs + 1)
      )
    )
    .orderBy(asc(noteAttachments.offsetMs))
    .limit(50);

  const [note] = await db
    .select({ body: notes.body })
    .from(notes)
    .where(eq(notes.mediaObjectId, params.mediaObjectId))
    .limit(1);

  const [last] = await db
    .select({ createdAt: liveCaptionLines.createdAt })
    .from(liveCaptionLines)
    .where(eq(liveCaptionLines.mediaObjectId, params.mediaObjectId))
    .orderBy(desc(liveCaptionLines.seq))
    .limit(1);

  return {
    lines,
    screenshots,
    notesBody: note?.body ?? "",
    lastLineAt: last?.createdAt ?? null,
  };
}
