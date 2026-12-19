import { db } from "@/db";
import { mediaObjects } from "@/db/schema";
import { and, eq, isNull, lt, sql, type SQL } from "drizzle-orm";
import { pruneExpiredNonces } from "@/lib/deepgram/callback-signature";
import { sendEmail, isEmailConfigured } from "@/lib/mail/mailgun";
import {
  renderRecordingFailedEmail,
  type FailedRecordingEmailItem,
} from "@/lib/mail/templates/recording-failed";
import { getSupabaseService } from "@/lib/supabase/service";

export const WATCHDOG_JOB = "watchdog_stuck_recordings";
export const WATCHDOG_CRON = "*/10 * * * *"; // every 10 minutes

export type StuckThreshold = {
  status: "uploading" | "transcribing" | "processing";
  maxAgeMs: number;
  reason: string;
};

/**
 * Per-state age limits, measured from updated_at (bumped on every status
 * transition since Phase 3 Task 1). Deepgram async jobs land in minutes;
 * 2h of 'transcribing' means the callback is never coming (lost webhook,
 * dead workers at submit time, expired presign). 'processing' is 3 LLM
 * jobs with retryLimit 3 / 30s backoff — done or dead inside an hour.
 * 'uploading' rows are abandoned browser tabs; 24h is generous.
 */
export const STUCK_THRESHOLDS: StuckThreshold[] = [
  {
    status: "transcribing",
    maxAgeMs: 2 * 60 * 60 * 1000,
    reason: "Transcription did not complete within 2 hours.",
  },
  {
    status: "processing",
    maxAgeMs: 60 * 60 * 1000,
    reason: "AI processing did not complete within 1 hour.",
  },
  {
    status: "uploading",
    maxAgeMs: 24 * 60 * 60 * 1000,
    reason: "Upload never completed.",
  },
];

/**
 * How long a video in 'processing' may wait for playback.mp4 before it is
 * failed. Longer than the ordinary threshold: the encode of a long recording
 * can take over an hour, the queue runs one at a time and allows each attempt
 * two hours, and a deploy can kill one part-way. A transcode is queued again
 * every half hour meanwhile (listVideosMissingPlayback). Past this it is
 * still not failed while a transcode is queued or running (a backlog of
 * uploads), up to PLAYBACK_WAIT_CAP_MS.
 */
export const PLAYBACK_WAIT_MS = 3 * 60 * 60 * 1000;
export const PLAYBACK_WAIT_CAP_MS = 24 * 60 * 60 * 1000;

/**
 * A transcode for this recording is queued, or started in the last 30
 * minutes: a job killed with its container stays 'active' until the queue
 * expires it two hours later, so an old 'active' job is not proof of work.
 * `id` must be qualified (pgboss.job has an id column of its own).
 */
const transcodeInHand = (jobName: string, id: SQL) => sql`EXISTS (
  SELECT 1 FROM pgboss.job j
  WHERE j.name = ${jobName}
    AND j.data->>'mediaObjectId' = ${id}::text
    AND (j.state IN ('created', 'retry')
      OR (j.state = 'active' AND j.started_on > now() - interval '30 minutes')))`;

/** Why such a video failed (its AI outputs may well all be there). */
export const PLAYBACK_MISSING_REASON = "The playable copy of this video could not be made.";

/**
 * Videos past upload whose playback.mp4 never arrived and that no transcode
 * is working on: the job ran out of retries, or a deploy killed it mid-encode.
 * A video is not ready without that file (isReadyComplete), so the watchdog
 * queues another transcode instead of letting it sit until it is failed.
 *
 * Rows are left alone for 15 minutes after their last status change so the
 * ordinary transcode has its chance first, and while one is in hand
 * (transcodeInHand). A video an append is queued or running for is skipped
 * too: its 'processing' is the append's lock, and its composite is about to
 * be replaced.
 */
export async function listVideosMissingPlayback(
  jobs: { transcode: string; append: string },
  limit = 5
): Promise<{ mediaObjectId: string; compositeKey: string }[]> {
  const rows = await db.execute<{ id: string; composite_key: string }>(sql`
    SELECT m.id::text AS id, m.r2_composite_key AS composite_key
    FROM ${mediaObjects} m
    WHERE m.type = 'video' AND m.deleted_at IS NULL
      AND m.status IN ('transcribing', 'processing')
      AND m.playback_mp4_key IS NULL AND m.r2_composite_key IS NOT NULL
      AND m.updated_at < now() - interval '15 minutes'
      AND NOT ${transcodeInHand(jobs.transcode, sql`m.id`)}
      AND NOT EXISTS (
        SELECT 1 FROM pgboss.job a
        WHERE a.name = ${jobs.append}
          AND a.data->>'targetId' = m.id::text
          AND a.state IN ('created', 'retry', 'active'))
    ORDER BY m.updated_at
    LIMIT ${limit}`);
  return Array.from(rows).map((r) => ({ mediaObjectId: r.id, compositeKey: r.composite_key }));
}

/** Pure: returns the failure reason if a row in `status` whose last
 * transition was `lastTransitionAt` counts as stuck at `now`, else null. */
export function stuckReasonFor(
  status: string,
  lastTransitionAt: Date,
  now: Date
): string | null {
  const threshold = STUCK_THRESHOLDS.find((t) => t.status === status);
  if (!threshold) return null;
  const age = now.getTime() - lastTransitionAt.getTime();
  return age > threshold.maxAgeMs ? threshold.reason : null;
}

/** Pure: the status a note goes back to when its Resume after Stop
 *  upload is abandoned. Mirrors the abort route. */
export function restoredStatusForAbandonedResume(
  uploadMetadata: unknown
): "ready" | "failed" | null {
  const segment =
    uploadMetadata && typeof uploadMetadata === "object" && "resumeSegment" in uploadMetadata
      ? (uploadMetadata as { resumeSegment?: { previousStatus?: unknown } }).resumeSegment
      : undefined;
  if (!segment || typeof segment !== "object") return null;
  return segment.previousStatus === "failed" ? "failed" : "ready";
}

/**
 * Marks recordings stuck in non-terminal states as failed. coalesce keeps
 * a more specific reason written at the point of failure (e.g. the LLM
 * credit message from generate-title-summary) over the generic stuck one.
 * Runs every 10 minutes via boss.schedule — see boss.ts.
 */
export async function runWatchdogJob(
  now: Date = new Date(),
  // The transcode queue's name (boss.ts passes it; importing it here would
  // be a cycle). Without it the playback wait is the plain 3 hours.
  jobs?: { transcode: string }
): Promise<number> {
  let total = 0;
  const failedByOwner = new Map<string, FailedRecordingEmailItem[]>();
  for (const threshold of STUCK_THRESHOLDS) {
    const cutoff = new Date(now.getTime() - threshold.maxAgeMs);
    if (threshold.status === "uploading") {
      // An abandoned Resume after Stop is not a lost note: the earlier
      // segment(s) are intact and the desktop keeps the new one in
      // Recovery. Put the note back the way it was (as abort does)
      // instead of failing it and emailing the owner.
      const restored = await db
        .update(mediaObjects)
        .set({
          // A CASE of string literals is text, which Postgres won't assign to
          // the enum column without a cast (42804; every run failed from
          // 2026-11-06 until this cast). tests/integration/watchdog-db.test.ts
          // runs this against a real database.
          status: sql`(case when ${mediaObjects.uploadMetadata}->'resumeSegment'->>'previousStatus' = 'failed' then 'failed' else 'ready' end)::media_object_status`,
          uploadMetadata: null,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(mediaObjects.status, "uploading"),
            isNull(mediaObjects.deletedAt),
            lt(mediaObjects.updatedAt, cutoff),
            sql`${mediaObjects.uploadMetadata} ? 'resumeSegment'`
          )
        )
        .returning({ id: mediaObjects.id });
      for (const row of restored) {
        console.warn(`[watchdog] ${row.id}: abandoned resume past 24h — note restored`);
      }
      total += restored.length;
    }
    // A video in 'processing' without playback.mp4 gets longer
    // (PLAYBACK_WAIT_MS), is not failed at all while a transcode is in hand
    // (short of PLAYBACK_WAIT_CAP_MS), and gets a reason that doesn't blame
    // the AI step: its AI outputs may all be there.
    const awaitingPlayback = sql`(${mediaObjects.type} = 'video' and ${mediaObjects.playbackMp4Key} is null)`;
    const iso = (ms: number) => new Date(now.getTime() - ms).toISOString();
    const processing = threshold.status === "processing";
    const reason = processing
      ? sql`case when ${awaitingPlayback} then ${PLAYBACK_MISSING_REASON} else ${threshold.reason} end`
      : sql`${threshold.reason}`;
    const playbackWaitOver = jobs
      ? sql`(${mediaObjects.updatedAt} < ${iso(PLAYBACK_WAIT_CAP_MS)}::timestamptz
          or (${mediaObjects.updatedAt} < ${iso(PLAYBACK_WAIT_MS)}::timestamptz
            and not ${transcodeInHand(jobs.transcode, sql`${mediaObjects}.id`)}))`
      : sql`${mediaObjects.updatedAt} < ${iso(PLAYBACK_WAIT_MS)}::timestamptz`;
    const rows = await db
      .update(mediaObjects)
      .set({
        status: "failed",
        failureReason: sql`coalesce(${mediaObjects.failureReason}, ${reason})`,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(mediaObjects.status, threshold.status),
          isNull(mediaObjects.deletedAt),
          lt(mediaObjects.updatedAt, cutoff),
          processing ? sql`(not ${awaitingPlayback} or ${playbackWaitOver})` : undefined
        )
      )
      .returning({
        id: mediaObjects.id,
        slug: mediaObjects.slug,
        title: mediaObjects.title,
        type: mediaObjects.type,
        ownerId: mediaObjects.ownerId,
        failureReason: mediaObjects.failureReason,
      });
    const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "";
    for (const row of rows) {
      console.warn(
        `[watchdog] ${row.id}: stuck in '${threshold.status}' past ${Math.round(
          threshold.maxAgeMs / 60_000
        )}min — marked failed`
      );
      const items = failedByOwner.get(row.ownerId) ?? [];
      items.push({
        title: row.title ?? "Untitled recording",
        kind: row.type === "audio" ? "audio" : "video",
        reason: row.failureReason ?? threshold.reason,
        url:
          row.type === "audio"
            ? `${appUrl}/notes/${row.slug}`
            : `${appUrl}/recordings/${row.id}/edit`,
      });
      failedByOwner.set(row.ownerId, items);
    }
    total += rows.length;
  }

  // Email each affected owner once per tick. The stuck→failed transition
  // only happens once per row, so there's no repeat-nag risk. Best-effort:
  // a mail failure must never fail the watchdog job (it would retry the
  // UPDATE against rows that are no longer in a stuck state and do nothing,
  // but the log noise misleads).
  if (failedByOwner.size > 0 && isEmailConfigured()) {
    const service = getSupabaseService();
    for (const [ownerId, items] of failedByOwner) {
      try {
        const { data } = await service.auth.admin.getUserById(ownerId);
        const ownerEmail = data?.user?.email;
        if (!ownerEmail) {
          console.warn(`[watchdog] owner email missing for ${ownerId}; skipping failure email`);
          continue;
        }
        const tpl = renderRecordingFailedEmail({ items });
        await sendEmail({
          to: ownerEmail,
          subject: tpl.subject,
          text: tpl.text,
          html: tpl.html,
        });
        console.log(`[watchdog] failure email sent to owner ${ownerId} (${items.length} recording(s))`);
      } catch (err) {
        console.error(`[watchdog] failure email to ${ownerId} failed:`, err);
      }
    }
  }
  // Piggyback table hygiene on the same 10-minute tick: webhook_nonces
  // otherwise grows one row per transcription forever.
  try {
    await pruneExpiredNonces(now);
  } catch (err) {
    console.error("[watchdog] nonce prune failed:", err);
  }
  return total;
}
