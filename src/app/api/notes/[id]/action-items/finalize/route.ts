import { NextResponse } from "next/server";
import { finalizeActionItems } from "@/db/queries/action-item-rows";
import { notFound, ownedNote } from "../shared";

/** Locks this meeting's action items. Anything not approved is rejected. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const note = await ownedNote(request, params);
  if (!note) return notFound();
  const { finalizedAt, approved } = await finalizeActionItems(note.id);
  return NextResponse.json({ finalizedAt: finalizedAt.toISOString(), approved });
}
