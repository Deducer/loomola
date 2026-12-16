import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v4";
import { and, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { actionItems as items, mediaObjects as notes } from "@/db/schema";
import { progressStates } from "@/lib/action-items/progress";
import { routing } from "@/lib/action-items/handoff";
import { getMcpOwnerId } from "./owner";
import { errorContent, jsonContent } from "./shared";

const batch = 100;
const update = z.object({
  itemId: z.string().uuid(),
  ref: z.string().regex(/^[A-Z0-9_]+-[1-9][0-9]*$/).max(64),
  status: z.enum(progressStates),
});

export async function applyProgress(owner: string, checkedAt: string, updates: z.infer<typeof update>[]) {
  // Join both IDs and the owner. A moved link, stale batch, or deleted note
  // cannot overwrite current progress. Review decisions never change here.
  const rows = await db.execute(sql`
    UPDATE action_items AS a
       SET external_status = u.status, external_checked_at = ${checkedAt}::timestamptz
      FROM media_objects AS m,
           jsonb_to_recordset(${JSON.stringify(updates)}::jsonb) AS u("itemId" uuid, ref text, status text)
     WHERE a.id = u."itemId" AND a.external_ref = u.ref AND a.external_url IS NOT NULL
       AND a.owner_id = ${owner} AND a.media_object_id = m.id AND m.owner_id = a.owner_id
       AND m.deleted_at IS NULL AND m.type = 'audio' AND a.state = 'approved'
       AND (a.external_checked_at IS NULL OR a.external_checked_at < ${checkedAt}::timestamptz)
    RETURNING a.id`);
  return rows.length;
}

export function registerProgress(server: McpServer) {
  server.registerTool("loomola_action_links", {
    title: "List linked action items",
    description: "Sync worker only. Page through accepted work item links, including older meetings. No meeting content.",
    inputSchema: z.object({ after: z.string().uuid().optional() }),
  }, async ({ after }) => {
    if (!routing()) return errorContent("disabled", "Handoff is disabled.");
    const owner = await getMcpOwnerId();
    const checkedAt = new Date().toISOString();
    const rows = await db.select({ itemId: items.id, ref: items.externalRef }).from(items)
      .innerJoin(notes, eq(items.mediaObjectId, notes.id))
      .where(and(eq(items.ownerId, owner), eq(notes.ownerId, owner), eq(notes.type, "audio"),
        isNull(notes.deletedAt), eq(items.state, "approved"), isNotNull(items.externalUrl),
        isNotNull(items.externalRef), after ? gt(items.id, after) : undefined))
      .orderBy(items.id).limit(batch + 1);
    return jsonContent({ checkedAt, links: rows.slice(0, batch), next: rows.length > batch ? rows[batch - 1].itemId : null });
  });

  server.registerTool("loomola_action_progress", {
    title: "Refresh linked work item status",
    description: "Sync worker only. Report verified external statuses using the link page timestamp. Never changes acceptance.",
    inputSchema: z.object({ checkedAt: z.string().datetime(), updates: z.array(update).min(1).max(batch) }),
  }, async ({ checkedAt, updates }) => {
    const cfg = routing();
    if (!cfg || updates.some(u => !cfg.projects.includes(u.ref.split("-")[0])))
      return errorContent("invalid_route", "Check handoff configuration.");
    if (Date.parse(checkedAt) > Date.now() || new Set(updates.map(u => u.itemId)).size !== updates.length)
      return errorContent("invalid_batch", "Expected a past check time and one status per item.");
    return jsonContent({ saved: await applyProgress(await getMcpOwnerId(), checkedAt, updates) });
  });
}
