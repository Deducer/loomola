import { verifyMcpRequest } from "../auth";
import { getMcpOwnerId } from "../tools/owner";
import { syncPayload } from "@/lib/dictionary/vocabulary";
import { syncDictionary } from "@/db/queries/vocabulary";

export async function POST(request: Request) {
  const auth = verifyMcpRequest(request);
  if (!auth.ok) return new Response(null, { status: auth.status });
  const maxSize = 256 * 1024;
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json")
    return new Response(null, { status: 415 });
  const size = Number(request.headers.get("content-length"));
  if (!Number.isSafeInteger(size) || size <= 0 || size > maxSize)
    return new Response(null, { status: 413 });
  const parsed = syncPayload.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response(null, { status: 400 });
  try {
    const changed = await syncDictionary(await getMcpOwnerId(), parsed.data);
    return Response.json(
      { ok: true, changed, dryRun: parsed.data.dryRun },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return new Response(null, { status: 503 });
  }
}
