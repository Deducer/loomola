import { NextResponse } from "next/server";
import { getAudioNoteAccess } from "@/db/queries/notes";
import { readPartner } from "@/db/queries/partner";
import { enablePartner } from "@/lib/feature-flags";
import { requireAuth } from "@/lib/require-auth";

function notFound() {
  return NextResponse.json({ error: "not_found" }, { status: 404 });
}

/**
 * What the live call partner has noticed on this note, and when it last
 * checked in. The desktop polls this while a note records.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!enablePartner()) return notFound();
  const user = await requireAuth(request);
  const { id } = await params;
  const note = await getAudioNoteAccess(id, user.id);
  if (!note) return notFound();

  const { session, events } = await readPartner(note.id);
  return NextResponse.json(
    {
      // The server's clock, so the app can show "seconds since" without trusting its own.
      now: new Date().toISOString(),
      session: session
        ? {
            playbook: session.playbook,
            lastSeq: session.lastSeq,
            declined: session.declined,
            startedAt: session.startedAt.toISOString(),
            lastSeenAt: session.lastSeenAt.toISOString(),
          }
        : null,
      events: events.map((e) => ({
        id: e.id,
        lane: e.lane,
        status: e.status,
        title: e.title,
        detail: e.detail,
        sourceLabel: e.sourceLabel,
        sourceUrl: e.sourceUrl,
        evidence: e.evidence,
        atSec: e.atSec,
        createdAt: e.createdAt.toISOString(),
      })),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
