import { progressLabel } from "@/lib/action-items/progress";
import { NextResponse } from "next/server";
import type { ActionItemRow } from "@/db/queries/action-item-rows";
import { getAudioNoteAccess } from "@/db/queries/notes";
import { requireAuth } from "@/lib/require-auth";

export const notFound = () => NextResponse.json({ error: "not_found" }, { status: 404 });
export const finalized = () =>
  NextResponse.json({ error: "finalized", message: "Reopen the meeting's action items to change them." }, { status: 409 });

/** The signed-in owner's audio note, or null. */
export async function ownedNote(request: Request, params: Promise<{ id: string }>) {
  const user = await requireAuth(request);
  const { id } = await params;
  return getAudioNoteAccess(id, user.id);
}

export function itemDto(row: ActionItemRow) {
  return {
    id: row.id,
    text: row.text,
    timestampSec: row.timestampSec,
    origin: row.origin,
    state: row.state,
    kind: row.kind,
    assigneePersonId: row.assigneePersonId,
    assigneeLabel: row.assigneeLabel,
    isMine: row.isMine,
    project: row.project,
    dueOn: row.dueOn,
    edited: row.editedAt !== null,
    progress: row.externalUrl ? progressLabel(row.externalStatus) : null,
    externalRef: row.externalRef,
    externalUrl: row.externalUrl,
  };
}
