import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v4";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { mediaObjects } from "@/db/schema";
import { listStackForOwner, setStackOrder } from "@/db/queries/versions";
import { updateRecordingClientFacing } from "@/db/queries/recordings";
import { REVIEW_STATUSES } from "@/lib/review/review-status";
import { mediaShareUrl } from "@/lib/recordings/queries";
import { getMcpOwnerId } from "./owner";
import { findOwnedMedia } from "./lookup";
import { errorContent, jsonContent, toIso } from "./shared";

async function stackPayload(ownerId: string, recordingId: string) {
  const stack = await listStackForOwner(ownerId, recordingId);
  if (!stack) return null;
  const latest = stack.versions[stack.versions.length - 1];
  return {
    stacked: stack.groupId !== null,
    versions: stack.versions.map((v) => ({
      number: v.number,
      id: v.id,
      slug: v.slug,
      title: v.title,
      status: v.status,
      reviewStatus: v.reviewStatus,
      createdAt: toIso(v.createdAt),
      shareUrl: mediaShareUrl({ type: "video", slug: v.slug }),
      latest: v.id === latest?.id,
    })),
    compareUrl:
      stack.versions.length > 1 && latest
        ? `${mediaShareUrl({ type: "video", slug: latest.slug })}?compare=${stack.versions.length - 1}`
        : null,
  };
}

export function registerVersionTools(server: McpServer): void {
  server.registerTool(
    "loomola_list_versions",
    {
      title: "List a recording's versions",
      description:
        "List every version (draft) in the stack a video belongs to, oldest first, numbered v1..vN as on the share page, with each one's share URL and a compare link (previous vs latest side by side). A recording outside any stack is a stack of one. `recording` takes an id, slug or share URL of any version. Add versions with loomola_upload_begin { versionOf }.",
      inputSchema: z.object({ recording: z.string().min(3) }),
    },
    async (input) => {
      const ownerId = await getMcpOwnerId();
      const media = await findOwnedMedia(ownerId, input.recording);
      if (!media) return errorContent("not_found", `No recording matches "${input.recording}".`);
      const payload = await stackPayload(ownerId, media.id);
      if (!payload) return errorContent("not_found", `No recording matches "${input.recording}".`);
      return jsonContent(payload);
    }
  );

  server.registerTool(
    "loomola_set_review_status",
    {
      title: "Set a video's review status",
      description:
        "Mark a video (any version) 'approved' or 'needs_changes', or clear it with null. Shown to everyone on the share page and version switcher, and on dashboard cards. Only the owner (this account) sets it; visitors can't.",
      inputSchema: z.object({
        recording: z.string().min(3),
        status: z.enum(REVIEW_STATUSES).nullable(),
      }),
    },
    async (input) => {
      const ownerId = await getMcpOwnerId();
      const media = await findOwnedMedia(ownerId, input.recording);
      if (!media || media.type !== "video") {
        return errorContent("not_found", `No video matches "${input.recording}".`);
      }
      const updated = await db
        .update(mediaObjects)
        .set({ reviewStatus: input.status, updatedAt: sql`now()` })
        .where(and(eq(mediaObjects.id, media.id), eq(mediaObjects.ownerId, ownerId), isNull(mediaObjects.deletedAt)))
        .returning({ id: mediaObjects.id });
      if (updated.length === 0) return errorContent("not_found", `No video matches "${input.recording}".`);
      return jsonContent({ ok: true, recordingId: media.id, slug: media.slug, reviewStatus: input.status });
    }
  );

  server.registerTool(
    "loomola_set_client_facing",
    {
      title: "Turn a video's client-facing page on or off",
      description:
        "With clientFacing=true, visitors to the share link see only the title and the player: no AI summary, action items, chapters, transcript, comments or date, and link previews use the recording's own title. The owner still sees everything. false brings the full page back. Applies to this one recording, not its other versions. `recording` takes an id, slug or share URL. New uploads can set it with loomola_upload_begin { clientFacing }.",
      inputSchema: z.object({
        recording: z.string().min(3),
        clientFacing: z.boolean(),
      }),
    },
    async (input) => {
      const ownerId = await getMcpOwnerId();
      const media = await findOwnedMedia(ownerId, input.recording);
      const { clientFacing } = input;
      if (!media || !(await updateRecordingClientFacing({ id: media.id, ownerId, clientFacing }))) {
        return errorContent("not_found", `No video matches "${input.recording}".`);
      }
      return jsonContent({
        ok: true,
        recordingId: media.id,
        slug: media.slug,
        clientFacing,
        shareUrl: mediaShareUrl(media),
      });
    }
  );

  server.registerTool(
    "loomola_set_version_order",
    {
      title: "Reorder a recording's versions",
      description:
        "Set the order of a version stack. `order` lists every version (ids, slugs or share URLs), first (v1) to last (latest). It must name each live version exactly once. The latest is what dashboards show.",
      inputSchema: z.object({
        recording: z.string().min(3),
        order: z.array(z.string().min(3)).min(2),
      }),
    },
    async (input) => {
      const ownerId = await getMcpOwnerId();
      const media = await findOwnedMedia(ownerId, input.recording);
      if (!media) return errorContent("not_found", `No recording matches "${input.recording}".`);
      const ids: string[] = [];
      for (const ref of input.order) {
        const row = await findOwnedMedia(ownerId, ref);
        if (!row) return errorContent("not_found", `No recording matches "${ref}".`);
        ids.push(row.id);
      }
      const result = await setStackOrder({ ownerId, recordingId: media.id, orderedIds: ids });
      if (!result.ok) {
        const message =
          result.error === "not_stacked"
            ? "That recording is not in a version stack."
            : result.error === "bad_order"
              ? "`order` must list every version in the stack exactly once (see loomola_list_versions)."
              : `No recording matches "${input.recording}".`;
        return errorContent(result.error, message);
      }
      return jsonContent({ ok: true, ...(await stackPayload(ownerId, media.id)) });
    }
  );
}
