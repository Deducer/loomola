import { NextResponse } from "next/server";
import { reopenActionItems } from "@/db/queries/action-item-rows";
import { notFound, ownedNote } from "../shared";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const note = await ownedNote(request, params);
  if (!note) return notFound();
  await reopenActionItems(note.id);
  return NextResponse.json({ ok: true });
}
