import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/require-auth";
import { updateRecordingClientFacing } from "@/db/queries/recordings";
import { parseClientFacing } from "@/lib/viewer/client-facing";

/** Owner-only: `{ clientFacing: boolean }`. */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await requireAuth(request);
  const { id } = await params;
  const clientFacing = parseClientFacing(await request.json().catch(() => null));
  if (clientFacing === null) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const ok = await updateRecordingClientFacing({ id, ownerId: user.id, clientFacing });
  if (!ok) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json({ ok: true, clientFacing });
}
