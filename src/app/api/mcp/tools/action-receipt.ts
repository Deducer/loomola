import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v4";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { actionItems, mediaObjects } from "@/db/schema";
import { NOTE_ONLY, routing } from "@/lib/action-items/handoff";
import { getMcpOwnerId } from "./owner";
import { errorContent, jsonContent } from "./shared";

export function registerReceipt(server: McpServer) {
  server.registerTool("loomola_action_receipt", {
    title: "Confirm action item delivery",
    description: "Sync worker only. Record a confirmed work item reference or a note-only owner decision. Never creates work.",
    inputSchema: z.object({
      mediaId: z.string().uuid(), itemId: z.string().uuid(), finalizedAt: z.string().datetime(),
      ref: z.string().regex(/^[A-Z0-9_]+-[1-9][0-9]*$/).max(64).nullable(),
    }),
  }, async ({ mediaId, itemId, finalizedAt, ref }) => {
    const cfg = routing();
    if (!cfg || (ref && !cfg.projects.includes(ref.split("-")[0])))
      return errorContent("invalid_route", "Check handoff configuration.");
    const owner = await getMcpOwnerId();
    const saved = await db.transaction(async tx => {
      const [note] = await tx.select({ at: mediaObjects.actionsFinalizedAt }).from(mediaObjects)
        .where(and(eq(mediaObjects.id, mediaId), eq(mediaObjects.ownerId, owner),
          eq(mediaObjects.type, "audio"), isNull(mediaObjects.deletedAt))).for("update");
      if (note?.at?.toISOString() !== finalizedAt) return false;
      const [row] = await tx.select().from(actionItems).where(and(eq(actionItems.mediaObjectId, mediaId),
        eq(actionItems.id, itemId), eq(actionItems.ownerId, owner), eq(actionItems.state, "approved"))).for("update");
      if (!row) return false;
      if (row.externalRef) return row.externalRef === (ref ?? NOTE_ONLY);
      await tx.update(actionItems).set({ externalRef: ref ?? NOTE_ONLY,
        externalUrl: ref ? cfg.browse + ref + "/" : null }).where(eq(actionItems.id, itemId));
      return true;
    });
    return saved ? jsonContent({ saved }) : errorContent("receipt_conflict", "Check the finalized review and existing link.");
  });
}
