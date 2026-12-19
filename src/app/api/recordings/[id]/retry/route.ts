import { requireAuth } from "@/lib/require-auth";
import { apiError, withApiErrorHandling } from "@/lib/api/error";
import { getRecordingOwned } from "@/db/queries/recordings";
import { getTranscriptByRecording } from "@/db/queries/transcripts";
import {
  flipToReadyIfComplete,
  getAiOutputByMedia,
  insertBlankAiOutput,
} from "@/db/queries/ai-outputs";
import { decideRetryStage } from "@/lib/recordings/retry-plan";
import {
  enqueuePlaybackTranscode,
  enqueueThumbnail,
  enqueueTranscription,
} from "@/lib/queue/boss";
import { enqueueAiJobs } from "@/lib/queue/enqueue-processing";
import { db } from "@/db";
import { mediaObjects } from "@/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { llmModelId } from "@/lib/ai/client";

/**
 * Owner-only: re-runs the pipeline for a failed recording from the
 * appropriate stage. Clears failure_reason and moves status back to the
 * matching in-progress value; the normal pipeline (webhook /
 * flipToReadyIfComplete / watchdog) takes it from there.
 */
export const POST = withApiErrorHandling(async (
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) => {
  const user = await requireAuth(request);
  const { id } = await params;

  const rec = await getRecordingOwned(id, user.id);
  if (!rec) return apiError(404, "not_found", "Recording not found.");
  if (rec.status !== "failed") {
    return apiError(
      409,
      "not_failed",
      "Only failed recordings can be retried. If it looks stuck, the watchdog will mark it failed within minutes of its threshold."
    );
  }

  const transcript = await getTranscriptByRecording(rec.id);
  const existingAi = await getAiOutputByMedia(rec.id);
  const hasAiOutputs =
    existingAi != null &&
    existingAi.titleSuggested !== null &&
    existingAi.summary !== null &&
    existingAi.chapters !== null &&
    existingAi.actionItems !== null;
  const decision = decideRetryStage({
    type: rec.type,
    // A video with no speech has an empty transcript and finished AI outputs:
    // that is a transcript, not a reason to pay for transcription again.
    hasTranscript:
      Boolean(transcript?.fullText.trim()) ||
      (rec.type === "video" && transcript != null && hasAiOutputs),
    r2MixedKey: rec.r2MixedKey,
    r2CompositeKey: rec.r2CompositeKey,
    r2MicKey: rec.r2MicKey,
    r2SystemaudioKey: rec.r2SystemaudioKey,
  });

  if (decision.kind === "unrecoverable") {
    return apiError(409, "unrecoverable", decision.message);
  }

  const setStatus = (status: "transcribing" | "processing" | "ready") =>
    db
      .update(mediaObjects)
      .set({ status, failureReason: null, updatedAt: sql`now()` })
      .where(
        and(eq(mediaObjects.id, rec.id), eq(mediaObjects.ownerId, user.id))
      );

  // A video is not ready without playback.mp4 (isReadyComplete), and a failed
  // transcode is one way to end up here: queue it again with everything else.
  const requeuePlayback = async () => {
    if (rec.type === "video" && rec.r2CompositeKey && !rec.playbackMp4Key) {
      await enqueuePlaybackTranscode({
        mediaObjectId: rec.id,
        compositeKey: rec.r2CompositeKey,
      });
    }
  };

  if (decision.kind === "transcribe") {
    await setStatus("transcribing");
    await requeuePlayback();
    await enqueueTranscription(
      decision.isAudioSource
        ? { mediaObjectId: rec.id, audioKey: decision.sourceKey }
        : { mediaObjectId: rec.id, compositeKey: decision.sourceKey }
    );
    return Response.json({ ok: true, stage: "transcribe" });
  }

  if (decision.kind === "audio-ready") {
    // Transcript exists; audio notes are 'ready' at that point (webhook
    // parity). Re-enhancement stays on the existing Enhance button.
    await setStatus("ready");
    return Response.json({ ok: true, stage: "ready" });
  }

  // decision.kind === "ai" — transcript exists. Queue only what is missing:
  // a video the watchdog failed for want of playback.mp4 has every AI output,
  // and re-running them would cost a model call and replace its title,
  // summary and chapters for nothing. flipToReadyIfComplete also requires a
  // thumbnail, so that is re-queued too when it's missing.
  if (!existingAi) await insertBlankAiOutput(rec.id, llmModelId());
  await setStatus("processing");
  await requeuePlayback();
  if (!hasAiOutputs) await enqueueAiJobs({ mediaObjectId: rec.id });
  if (!rec.compositeThumbnailKey && rec.r2CompositeKey) {
    await enqueueThumbnail({
      mediaObjectId: rec.id,
      compositeKey: rec.r2CompositeKey,
    });
  }
  // Nothing was missing after all (a stale failure): no job is left to do it.
  await flipToReadyIfComplete(rec.id);
  return Response.json({ ok: true, stage: "ai" });
});
