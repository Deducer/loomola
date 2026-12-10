import { NextResponse } from "next/server";
import { z } from "zod";
import { getAudioNoteAccess } from "@/db/queries/notes";
import { appendLiveCaptionLines } from "@/db/queries/live-captions";
import { enablePartner } from "@/lib/feature-flags";
import { requireAuth } from "@/lib/require-auth";

const lineSchema = z
  .object({
    key: z.string().min(1).max(128),
    source: z.enum(["mic", "system"]),
    speaker: z.number().int().nonnegative().optional().nullable(),
    text: z.string().trim().min(1).max(4000),
    startSec: z.number().nonnegative(),
    endSec: z.number().nonnegative(),
  })
  .refine((line) => line.endSec >= line.startSec);

const bodySchema = z.object({
  lines: z.array(lineSchema).min(1).max(200),
});

function notFound() {
  return NextResponse.json({ error: "not_found" }, { status: 404 });
}

/**
 * Caption lines from a note that is still recording, sent every few seconds
 * so an agent can follow the call. Separate from the saved transcript: the
 * snapshot POST next door still writes that.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  // 404 when off, so an app with the setting on stops pushing for the call.
  if (!enablePartner()) return notFound();
  const user = await requireAuth(request);
  const { id } = await params;
  const note = await getAudioNoteAccess(id, user.id);
  if (!note) return notFound();

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  const { inserted } = await appendLiveCaptionLines({
    mediaObjectId: note.id,
    ownerId: note.ownerId,
    lines: parsed.data.lines,
  });
  return NextResponse.json({ ok: true, inserted });
}
