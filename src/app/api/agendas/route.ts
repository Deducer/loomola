import { z } from "zod";
import { requireAuth } from "@/lib/require-auth";
import { enableGranola } from "@/lib/feature-flags";
import { attachAgenda, editAgenda, listAgendas, occurrence, saveAgenda } from "@/db/queries/agendas";

function reply(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}
export async function GET(request: Request) {
  if (!enableGranola()) return reply({}, 404);
  const user = await requireAuth(request);
  const id = new URL(request.url).searchParams.get("mediaId");
  if (id !== null && !z.string().uuid().safeParse(id).success) return reply({}, 400);
  return reply({ agendas: await listAgendas(user.id, id ?? undefined) });
}

export async function PUT(request: Request) {
  if (!enableGranola()) return reply({}, 404);
  const user = await requireAuth(request);
  const edit = editAgenda.safeParse(await request.json().catch(() => null));
  if (!edit.success) return reply({}, 400);
  const agenda = await saveAgenda(user.id, edit.data);
  return agenda ? reply({ agenda }) : reply({ error: "agenda_changed" }, 409);
}

export async function POST(request: Request) {
  if (!enableGranola()) return reply({}, 404);
  const user = await requireAuth(request);
  const event = occurrence.extend({mediaId:z.string().uuid()}).safeParse(await request.json().catch(() => null));
  if (!event.success) return reply({}, 400);
  return reply({ agenda: await attachAgenda(user.id, event.data.mediaId, event.data) });
}
