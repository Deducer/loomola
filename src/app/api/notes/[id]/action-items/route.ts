import { progressSummary } from "@/lib/action-items/progress";
import { getMcpOwnerId } from "@/app/api/mcp/tools/owner";
import { handoff, routing } from "@/lib/action-items/handoff";
import { NextResponse } from "next/server";
import { z } from "zod";
import { addActionItemRow, listActionItemRows } from "@/db/queries/action-item-rows";
import { finalized, itemDto, notFound, ownedNote } from "./shared";

type Ctx = { params: Promise<{ id: string }> };

/** The note's reviewable action items. After finalizing, only approved ones. */
export async function GET(request: Request, { params }: Ctx) {
  const note = await ownedNote(request, params);
  if (!note) return notFound();
  const { created, folder, finalizedAt, items } = await listActionItemRows(note.id);
  const cfg = routing();
  const enabled = cfg && note.ownerId === await getMcpOwnerId().catch(() => null);
  const shown = finalizedAt ? items.filter((item) => item.state === "approved") : items.filter((item) => item.state !== "rejected");
  return NextResponse.json(
    {
      finalizedAt: finalizedAt?.toISOString() ?? null,
      handoff: enabled && created ? handoff(cfg, created, folder, finalizedAt, shown) : null,
      progress: progressSummary(shown),
      hasReview: items.length > 0,
      toReview: finalizedAt ? 0 : items.filter((item) => item.state === "suggested").length,
      items: shown.map(itemDto),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

const addSchema = z.object({ text: z.string().trim().min(3).max(1000) });

export async function POST(request: Request, { params }: Ctx) {
  const note = await ownedNote(request, params);
  if (!note) return notFound();
  const body = addSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const row = await addActionItemRow(note.id, note.ownerId, body.data.text);
  if (row === "finalized") return finalized();
  return NextResponse.json({ item: itemDto(row) }, { status: 201 });
}
