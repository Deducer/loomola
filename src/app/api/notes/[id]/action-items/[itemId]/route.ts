import { NextResponse } from "next/server";
import { z } from "zod";
import { deleteActionItemRow, patchActionItemRow } from "@/db/queries/action-item-rows";
import { finalized, itemDto, notFound, ownedNote } from "../shared";

type Ctx = { params: Promise<{ id: string; itemId: string }> };

const patchSchema = z
  .object({
    text: z.string().trim().min(3).max(1000),
    state: z.enum(["suggested", "approved", "rejected"]),
    assigneePersonId: z.string().uuid().nullable(),
    assigneeLabel: z.string().trim().max(200).nullable(),
    isMine: z.boolean().nullable(),
    project: z.string().trim().max(200).nullable(),
    dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
    position: z.number().int().min(0),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0);

export async function PATCH(request: Request, { params }: Ctx) {
  const note = await ownedNote(request, params);
  const { itemId } = await params;
  if (!note || !z.string().uuid().safeParse(itemId).success) return notFound();
  const body = patchSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const row = await patchActionItemRow(note.id, itemId, body.data);
  if (row === "finalized") return finalized();
  if (!row) return notFound();
  return NextResponse.json({ item: itemDto(row) });
}

export async function DELETE(request: Request, { params }: Ctx) {
  const note = await ownedNote(request, params);
  const { itemId } = await params;
  if (!note || !z.string().uuid().safeParse(itemId).success) return notFound();
  const result = await deleteActionItemRow(note.id, itemId);
  if (result === "finalized") return finalized();
  if (!result) return notFound();
  return NextResponse.json({ ok: true });
}
