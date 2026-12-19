import { syncGeneratedActionItems } from "@/db/queries/action-item-rows";
import { db } from "@/db";
import { aiOutputs, mediaObjects } from "@/db/schema";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { isReadyComplete } from "@/lib/playback/watchable";
import type {
  TitleSummary,
  EnhancedNotes,
  Chapters,
  ActionItems,
} from "@/lib/ai/schemas";

export type AiOutput = typeof aiOutputs.$inferSelect;

/**
 * Inserts a blank ai_outputs row for a recording. Called from the Deepgram
 * webhook right before the four processing jobs are enqueued. Each job
 * then performs a focused UPDATE on the column it owns.
 */
export async function insertBlankAiOutput(
  mediaObjectId: string,
  llmModel: string
): Promise<AiOutput> {
  const [row] = await db
    .insert(aiOutputs)
    .values({
      mediaObjectId,
      llmModel,
    })
    .returning();
  return row;
}

export async function resetAiOutputForEnhancement(
  mediaObjectId: string,
  llmModel: string,
  templateId: string
): Promise<AiOutput> {
  const existing = await getAiOutputByMedia(mediaObjectId);
  if (existing) {
    const [row] = await db
      .update(aiOutputs)
      .set({
        titleSuggested: null,
        summary: null,
        chapters: null,
        actionItems: null,
        llmModel,
        templateId,
        generationStatusValue: "pending",
        generatedAt: new Date(),
      })
      .where(eq(aiOutputs.mediaObjectId, mediaObjectId))
      .returning();
    return row;
  }

  const [row] = await db
    .insert(aiOutputs)
    .values({
      mediaObjectId,
      llmModel,
      templateId,
      generationStatusValue: "pending",
    })
    .returning();
  return row;
}

export async function getAiOutputByMedia(
  mediaObjectId: string
): Promise<AiOutput | null> {
  const [row] = await db
    .select()
    .from(aiOutputs)
    .where(eq(aiOutputs.mediaObjectId, mediaObjectId))
    .limit(1);
  return row ?? null;
}

export async function updateTitleSummary(
  mediaObjectId: string,
  data: TitleSummary | EnhancedNotes
): Promise<void> {
  await db
    .update(aiOutputs)
    .set({
      titleSuggested: data.title,
      summary: data.summary,
      generationStatusValue: "complete",
      generatedAt: new Date(),
    })
      .where(eq(aiOutputs.mediaObjectId, mediaObjectId));
}

export async function markAiOutputFailed(mediaObjectId: string): Promise<void> {
  await db
    .update(aiOutputs)
    .set({
      generationStatusValue: "failed",
      generatedAt: new Date(),
    })
    .where(eq(aiOutputs.mediaObjectId, mediaObjectId));
}

export async function updateChapters(
  mediaObjectId: string,
  chapters: Chapters["chapters"]
): Promise<void> {
  await db
    .update(aiOutputs)
    .set({ chapters })
    .where(eq(aiOutputs.mediaObjectId, mediaObjectId));
}

export async function updateActionItems(
  mediaObjectId: string,
  actionItems: ActionItems["action_items"]
): Promise<void> {
  await db
    .update(aiOutputs)
    .set({ actionItems })
    .where(eq(aiOutputs.mediaObjectId, mediaObjectId));
  // Audio notes also keep reviewable rows. Best-effort: a failure here must
  // not fail the notes job, which has already saved its output.
  try {
    await syncGeneratedActionItems(mediaObjectId, actionItems);
  } catch (error) {
    console.error(`[action-items] row sync failed for ${mediaObjectId}`, error);
  }
}

/**
 * If every processing output is present for this recording, flip status
 * to 'ready'. Idempotent. Called at the end of each processing job (the AI
 * jobs, the thumbnail and the playback transcode) — whichever finishes last
 * is the one that flips status. What counts as complete: isReadyComplete.
 *
 * `from` limits which statuses may be flipped, and `appendJob` (that queue's
 * name) leaves alone a recording an append is queued or running for: its
 * 'processing' is the append's lock, with every output still in place. The
 * transcode passes both: a watchdog-queued or duplicate transcode can finish
 * at any time, including mid-append, or while a recording that still holds
 * its old AI outputs is back in 'transcribing' for a retry.
 */
export async function flipToReadyIfComplete(
  mediaObjectId: string,
  opts: {
    from?: Array<(typeof mediaObjects.status.enumValues)[number]>;
    appendJob?: string;
  } = {}
): Promise<void> {
  const ai = await getAiOutputByMedia(mediaObjectId);
  if (!ai) return;

  // Title/summary + chapters + action items are all required. Empty arrays
  // (for chapters/action_items) COUNT as complete — they're valid outputs
  // for short/single-topic recordings.
  const hasAiOutputs =
    ai.titleSuggested !== null &&
    ai.summary !== null &&
    ai.chapters !== null &&
    ai.actionItems !== null;

  const [media] = await db
    .select({
      type: mediaObjects.type,
      thumb: mediaObjects.compositeThumbnailKey,
      playback: mediaObjects.playbackMp4Key,
    })
    .from(mediaObjects)
    .where(eq(mediaObjects.id, mediaObjectId))
    .limit(1);
  if (!media) return;

  const complete = isReadyComplete({
    type: media.type,
    hasAiOutputs,
    hasThumbnail: media.thumb !== null,
    hasPlayback: media.playback !== null,
  });
  if (complete) {
    await db
      .update(mediaObjects)
      .set({ status: "ready", failureReason: null, updatedAt: sql`now()` })
      .where(
        and(
          eq(mediaObjects.id, mediaObjectId),
          opts.from ? inArray(mediaObjects.status, opts.from) : undefined,
          // Qualified: pgboss.job has an id column of its own.
          opts.appendJob
            ? sql`not exists (select 1 from pgboss.job a where a.name = ${opts.appendJob}
                and a.data->>'targetId' = ${mediaObjects}.id::text
                and a.state in ('created', 'retry', 'active'))`
            : undefined
        )
      );
    return;
  }
  // The AI jobs record a reason on every failed attempt and count on the flip
  // to clear it once a later attempt succeeds. A video can now wait here for
  // playback.mp4 after that success: don't let the stale AI message become
  // the reason the watchdog reports if the transcode never lands.
  if (hasAiOutputs) {
    await db
      .update(mediaObjects)
      .set({ failureReason: null })
      .where(and(eq(mediaObjects.id, mediaObjectId), ne(mediaObjects.status, "failed")));
  }
}
