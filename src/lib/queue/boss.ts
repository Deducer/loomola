import { DELIVERY_JOB, runDelivery } from "@/lib/delivery/job";
import { PgBoss } from "pg-boss";
import { listNotesNeedingSpeakerRecovery } from "@/db/queries/speaker-suggestion";
import { TRANSCRIBE_JOB, runTranscribeJob, type TranscribeJobData } from "./jobs/transcribe";
import {
  VIDEO_INSIGHTS_JOB,
  runVideoInsightsJob,
  type VideoInsightsJobData,
} from "./jobs/generate-video-insights";
import {
  TITLE_SUMMARY_JOB,
  runTitleSummaryJob,
  type TitleSummaryJobData,
} from "./jobs/generate-title-summary";
import {
  CHAPTERS_JOB,
  runChaptersJob,
  type ChaptersJobData,
} from "./jobs/generate-chapters";
import {
  ACTION_ITEMS_JOB,
  runActionItemsJob,
  type ActionItemsJobData,
} from "./jobs/extract-action-items";
import {
  THUMBNAIL_JOB,
  runThumbnailJob,
  type ThumbnailJobData,
} from "./jobs/generate-thumbnail";
import {
  PREVIEW_SPRITE_JOB,
  runPreviewSpriteJob,
  type PreviewSpriteJobData,
} from "./jobs/generate-preview-sprite";
import {
  TRANSCODE_PLAYBACK_JOB,
  runTranscodePlaybackJob,
  type TranscodePlaybackJobData,
} from "./jobs/transcode-playback";
import {
  HLS_JOB_OPTIONS,
  HLS_RENDITIONS_JOB,
  runHlsRenditionsJob,
  type HlsRenditionsJobData,
} from "./jobs/hls-renditions";
import {
  MIX_AUDIO_JOB,
  runMixAudioJob,
  type MixAudioJobData,
} from "./jobs/mix-audio";
import {
  AUDIO_WAVEFORM_JOB,
  runAudioWaveformJob,
  type AudioWaveformJobData,
} from "./jobs/audio-waveform";
import {
  EMBED_TRANSCRIPT_JOB,
  runEmbedTranscriptJob,
  type EmbedTranscriptJobData,
} from "./jobs/embed-transcript";
import {
  EMBED_SUMMARY_JOB,
  runEmbedSummaryJob,
  type EmbedSummaryJobData,
} from "./jobs/embed-summary";
import {
  SUGGEST_FOLDER_JOB,
  runSuggestFolderJob,
  type SuggestFolderJobData,
} from "./jobs/suggest-folder";
import {
  SUGGEST_SPEAKERS_JOB,
  runSuggestSpeakersJob,
  type SuggestSpeakersJobData,
} from "./jobs/suggest-speakers";
import {
  APPEND_CLIP_JOB,
  runAppendClipJob,
  type AppendClipJobData,
} from "./jobs/append-clip";
import {
  WATCHDOG_JOB,
  WATCHDOG_CRON,
  listVideosMissingPlayback,
  runWatchdogJob,
} from "./jobs/watchdog";
import { PURGE_JOB, PURGE_CRON, runPurgeJob } from "./jobs/purge-deleted";
import { enableGranola, enableHls } from "@/lib/feature-flags";

// The singleton lives on globalThis, not module scope: instrumentation.ts
// (the boot-warm hook) is compiled into its own webpack bundle with its own
// copy of this module's registry. A module-scoped `cached` would mean the
// boot-warmed boss is invisible to route handlers — health would report
// started:false forever and the first enqueue would start a SECOND boss.
// globalThis is shared across bundles within the one Node process.
const bossGlobal = globalThis as unknown as {
  __loomBoss?: PgBoss | null;
  __loomBossStarting?: Promise<PgBoss> | null;
};

const WORKER_OPTIONS = {
  pollingIntervalSeconds: 10,
};

async function init(): Promise<PgBoss> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not set");

  const boss = new PgBoss({
    connectionString,
    max: 8,
    monitorIntervalSeconds: 300,
    queueCacheIntervalSeconds: 300,
    cronWorkerIntervalSeconds: 30,
  });

  boss.on("error", (err: unknown) => {
    console.error("[pg-boss] error:", err);
  });

  await boss.start();
  const granolaEnabled = enableGranola();

  // pg-boss v10+ requires queues to exist before send()/work() — no auto-create.
  // Idempotent: safe to call on every boot.
  await boss.createQueue(TRANSCRIBE_JOB);
  await boss.createQueue(TITLE_SUMMARY_JOB);
  await boss.createQueue(VIDEO_INSIGHTS_JOB);
  await boss.createQueue(CHAPTERS_JOB);
  await boss.createQueue(ACTION_ITEMS_JOB);
  await boss.createQueue(THUMBNAIL_JOB);
  await boss.createQueue(PREVIEW_SPRITE_JOB);
  await boss.createQueue(TRANSCODE_PLAYBACK_JOB);
  await boss.createQueue(HLS_RENDITIONS_JOB);
  await boss.createQueue(SUGGEST_FOLDER_JOB);
  await boss.createQueue(SUGGEST_SPEAKERS_JOB);
  await boss.createQueue(APPEND_CLIP_JOB);
  await boss.createQueue(DELIVERY_JOB);
  await boss.createQueue(WATCHDOG_JOB);
  await boss.createQueue(PURGE_JOB);
  if (granolaEnabled) {
    await boss.createQueue(MIX_AUDIO_JOB);
    await boss.createQueue(AUDIO_WAVEFORM_JOB);
    await boss.createQueue(EMBED_TRANSCRIPT_JOB);
    await boss.createQueue(EMBED_SUMMARY_JOB);
  }

  await boss.work<TranscribeJobData>(TRANSCRIBE_JOB, WORKER_OPTIONS, async (jobs) => {
    for (const job of jobs) await runTranscribeJob(job.data);
  });
  await boss.work<TitleSummaryJobData>(TITLE_SUMMARY_JOB, WORKER_OPTIONS, async (jobs) => {
    for (const job of jobs) {
      await runTitleSummaryJob(job.data);
      if (granolaEnabled) {
        try {
          await boss.send(
            EMBED_SUMMARY_JOB,
            { mediaObjectId: job.data.mediaObjectId },
            EMBEDDING_JOB_OPTIONS
          );
        } catch (err) {
          console.error(
            `[pg-boss] failed to enqueue summary embedding for ${job.data.mediaObjectId}:`,
            err
          );
        }
      }
      // Best-effort enqueue of folder suggestion — never blocks the
      // user-visible title/summary write.
      try {
        await boss.send(
          SUGGEST_FOLDER_JOB,
          { mediaObjectId: job.data.mediaObjectId },
          SUGGEST_FOLDER_JOB_OPTIONS
        );
      } catch (err) {
        console.error(
          `[pg-boss] failed to enqueue folder suggestion for ${job.data.mediaObjectId}:`,
          err
        );
      }
      // Best-effort enqueue of speaker suggestion — same shape.
      try {
        await boss.send(
          SUGGEST_SPEAKERS_JOB,
          { mediaObjectId: job.data.mediaObjectId },
          SUGGEST_SPEAKERS_JOB_OPTIONS
        );
      } catch (err) {
        console.error(
          `[pg-boss] failed to enqueue speaker suggestion for ${job.data.mediaObjectId}:`,
          err
        );
      }
    }
  });
  await boss.work<VideoInsightsJobData>(VIDEO_INSIGHTS_JOB, WORKER_OPTIONS, async (jobs) => {
    for (const job of jobs) {
      await runVideoInsightsJob(job.data);
      // Same post-completion fan-out as TITLE_SUMMARY_JOB — the merged
      // job replaces it on the video path, so downstream consumers
      // (summary embedding, folder suggestion) must still fire.
      if (granolaEnabled) {
        try {
          await boss.send(
            EMBED_SUMMARY_JOB,
            { mediaObjectId: job.data.mediaObjectId },
            EMBEDDING_JOB_OPTIONS
          );
        } catch (err) {
          console.error(
            `[pg-boss] failed to enqueue summary embedding for ${job.data.mediaObjectId}:`,
            err
          );
        }
      }
      try {
        await boss.send(
          SUGGEST_FOLDER_JOB,
          { mediaObjectId: job.data.mediaObjectId },
          SUGGEST_FOLDER_JOB_OPTIONS
        );
      } catch (err) {
        console.error(
          `[pg-boss] failed to enqueue folder suggestion for ${job.data.mediaObjectId}:`,
          err
        );
      }
    }
  });
  await boss.work<ChaptersJobData>(CHAPTERS_JOB, WORKER_OPTIONS, async (jobs) => {
    for (const job of jobs) await runChaptersJob(job.data);
  });
  await boss.work<ActionItemsJobData>(ACTION_ITEMS_JOB, WORKER_OPTIONS, async (jobs) => {
    for (const job of jobs) await runActionItemsJob(job.data);
  });
  await boss.work<ThumbnailJobData>(THUMBNAIL_JOB, WORKER_OPTIONS, async (jobs) => {
    for (const job of jobs) await runThumbnailJob(job.data);
  });
  await boss.work<PreviewSpriteJobData>(PREVIEW_SPRITE_JOB, WORKER_OPTIONS, async (jobs) => {
    for (const job of jobs) await runPreviewSpriteJob(job.data);
  });
  await boss.work<TranscodePlaybackJobData>(TRANSCODE_PLAYBACK_JOB, WORKER_OPTIONS, async (jobs) => {
    for (const job of jobs) await runTranscodePlaybackJob(job.data);
  });
  // One encode at a time: one worker, one job per fetch.
  await boss.work<HlsRenditionsJobData>(
    HLS_RENDITIONS_JOB,
    { ...WORKER_OPTIONS, batchSize: 1, localConcurrency: 1 },
    async (jobs) => {
      for (const job of jobs) await runHlsRenditionsJob(job.data, { signal: job.signal });
    }
  );
  await boss.work<{ id: string }>(
    DELIVERY_JOB,
    { ...WORKER_OPTIONS, batchSize: 1, localConcurrency: 1 },
    async (jobs) => {
      for (const job of jobs) await runDelivery(job.data.id);
    }
  );
  await boss.work<AppendClipJobData>(APPEND_CLIP_JOB, WORKER_OPTIONS, async (jobs) => {
    for (const job of jobs) {
      const result = await runAppendClipJob(job.data);
      try {
        await Promise.all([
          boss.send(
            TRANSCRIBE_JOB,
            { mediaObjectId: result.mediaObjectId, audioKey: result.compositeKey },
            TRANSCRIBE_JOB_OPTIONS
          ),
          boss.send(
            TRANSCODE_PLAYBACK_JOB,
            {
              mediaObjectId: result.mediaObjectId,
              compositeKey: result.compositeKey,
            },
            PLAYBACK_JOB_OPTIONS
          ),
          boss.send(
            THUMBNAIL_JOB,
            {
              mediaObjectId: result.mediaObjectId,
              compositeKey: result.compositeKey,
            },
            COMPOSITE_JOB_OPTIONS
          ),
          boss.send(
            PREVIEW_SPRITE_JOB,
            {
              mediaObjectId: result.mediaObjectId,
              compositeKey: result.compositeKey,
            },
            COMPOSITE_JOB_OPTIONS
          ),
        ]);
      } catch (err) {
        console.error(
          `[append-clip] failed to enqueue follow-up jobs for ${result.mediaObjectId}:`,
          err
        );
      }
    }
  });
  await boss.work<SuggestFolderJobData>(SUGGEST_FOLDER_JOB, WORKER_OPTIONS, async (jobs) => {
    for (const job of jobs) {
      try {
        await runSuggestFolderJob(job.data);
      } catch (err) {
        // Never throw — a classifier failure shouldn't poison the queue.
        console.error(
          `[suggest-folder] job ${job.data.mediaObjectId} failed:`,
          err
        );
      }
    }
  });
  await boss.work<SuggestSpeakersJobData>(SUGGEST_SPEAKERS_JOB, WORKER_OPTIONS, async (jobs) => {
    for (const job of jobs) {
      try {
        await runSuggestSpeakersJob(job.data, { signal: job.signal });
      } catch (err) {
        console.error(
          `[suggest-speakers] job ${job.data.mediaObjectId} failed:`,
          err
        );
        // Rethrow so pg-boss marks the job failed and applies the retry
        // policy — a lock timeout or unreadable activity.bin must retry,
        // not vanish as a "completed" job.
        throw err;
      }
    }
  });
  await boss.work(WATCHDOG_JOB, WORKER_OPTIONS, async () => {
    await runWatchdogJob(new Date(), { transcode: TRANSCODE_PLAYBACK_JOB });
    await recoverMissingPlayback(boss);
    if (granolaEnabled) await recoverSpeakerReconciles(boss);
  });
  await boss.work(PURGE_JOB, WORKER_OPTIONS, async () => {
    await runPurgeJob();
  });
  // Cron registration is an idempotent upsert in pg-boss v12 — safe on
  // every boot. UTC: thresholds are relative ages, tz is cosmetic.
  await boss.schedule(WATCHDOG_JOB, WATCHDOG_CRON, null, { tz: "UTC" });
  await boss.schedule(PURGE_JOB, PURGE_CRON, null, { tz: "UTC" });
  if (granolaEnabled) {
    await boss.work<MixAudioJobData>(MIX_AUDIO_JOB, WORKER_OPTIONS, async (jobs) => {
      for (const job of jobs) {
        const { mixedKey } = await runMixAudioJob(job.data, { signal: job.signal });
        // Mono mix + free diarization instead of the old stereo
        // (mic-L/system-R) multichannel submit, which Deepgram billed as
        // 2x minutes. Matches what the retry path already transcribes.
        await Promise.all([
          boss.send(
            TRANSCRIBE_JOB,
            {
              mediaObjectId: job.data.mediaObjectId,
              audioKey: mixedKey,
            },
            TRANSCRIBE_JOB_OPTIONS
          ),
          boss.send(
            AUDIO_WAVEFORM_JOB,
            { mediaObjectId: job.data.mediaObjectId, audioKey: mixedKey },
            AUDIO_JOB_OPTIONS
          ),
        ]);
      }
    });
    await boss.work<AudioWaveformJobData>(AUDIO_WAVEFORM_JOB, WORKER_OPTIONS, async (jobs) => {
      for (const job of jobs) await runAudioWaveformJob(job.data);
    });
    await boss.work<EmbedTranscriptJobData>(EMBED_TRANSCRIPT_JOB, WORKER_OPTIONS, async (jobs) => {
      for (const job of jobs) await runEmbedTranscriptJob(job.data);
    });
    await boss.work<EmbedSummaryJobData>(EMBED_SUMMARY_JOB, WORKER_OPTIONS, async (jobs) => {
      for (const job of jobs) await runEmbedSummaryJob(job.data);
    });
  }

  console.log(
    `[pg-boss] started and workers registered (${granolaEnabled ? 15 : 11} queues)`
  );
  return boss;
}

/** Returns a started pg-boss singleton. Safe to call concurrently. */
export async function getBoss(): Promise<PgBoss> {
  if (bossGlobal.__loomBoss) return bossGlobal.__loomBoss;
  if (!bossGlobal.__loomBossStarting) {
    bossGlobal.__loomBossStarting = init().then((b) => {
      bossGlobal.__loomBoss = b;
      return b;
    });
  }
  return bossGlobal.__loomBossStarting;
}

/**
 * Returns the boss singleton ONLY if it has already started — never
 * triggers init. /api/health uses this so a health probe can't mask a
 * dead-workers state by warming boss itself.
 */
export function getStartedBoss(): PgBoss | null {
  return bossGlobal.__loomBoss ?? null;
}

/** Enqueues a transcription job for the given recording. */
const TRANSCRIBE_JOB_OPTIONS = {
  retryLimit: 3,
  retryDelay: 30,
  retryBackoff: true,
  expireInSeconds: 3600,
};

export async function enqueueTranscription(
  data: TranscribeJobData
): Promise<void> {
  const boss = await getBoss();
  await boss.send(TRANSCRIBE_JOB, data, TRANSCRIBE_JOB_OPTIONS);
}

export async function enqueuePlaybackTranscode(
  data: TranscodePlaybackJobData
): Promise<void> {
  const boss = await getBoss();
  await boss.send(TRANSCODE_PLAYBACK_JOB, data, PLAYBACK_JOB_OPTIONS);
}

/** Watchdog tick: queue another transcode for videos whose playback.mp4
 *  never arrived (see listVideosMissingPlayback, which also skips any video
 *  a transcode is already queued or running for). The singleton slot keeps a
 *  video that cannot be transcoded to one round of attempts per half hour, so
 *  it can't hold the one-at-a-time worker against healthy uploads. */
async function recoverMissingPlayback(boss: PgBoss): Promise<void> {
  try {
    const videos = await listVideosMissingPlayback({
      transcode: TRANSCODE_PLAYBACK_JOB,
      append: APPEND_CLIP_JOB,
    });
    let queued = 0;
    for (const video of videos) {
      // null when this half hour's slot for the video is already used.
      const id = await boss.send(TRANSCODE_PLAYBACK_JOB, video, {
        ...PLAYBACK_JOB_OPTIONS,
        singletonKey: `playback-recover:${video.mediaObjectId}`,
        singletonSeconds: 30 * 60,
      });
      if (id) queued++;
    }
    if (queued > 0) {
      console.warn(`[watchdog] re-queued the playback transcode for ${queued} video(s)`);
    }
  } catch (err) {
    console.error("[watchdog] playback recovery failed:", err);
  }
}

/** Queues the adaptive renditions; a no-op while the flag is off. */
export async function enqueueHlsRenditions(data: HlsRenditionsJobData): Promise<void> {
  if (!enableHls(data.mediaObjectId)) return;
  const boss = await getBoss();
  await boss.send(HLS_RENDITIONS_JOB, data, HLS_JOB_OPTIONS);
}

const PLAYBACK_JOB_OPTIONS = {
  retryLimit: 2,
  retryDelay: 60,
  retryBackoff: true,
  expireInSeconds: 7200,
};

const APPEND_CLIP_JOB_OPTIONS = {
  retryLimit: 1,
  retryDelay: 60,
  retryBackoff: true,
  expireInSeconds: 7200,
};

export async function enqueueAppendClip(data: AppendClipJobData): Promise<void> {
  const boss = await getBoss();
  await boss.send(APPEND_CLIP_JOB, data, APPEND_CLIP_JOB_OPTIONS);
}

const COMPOSITE_JOB_OPTIONS = {
  retryLimit: 3,
  retryDelay: 30,
  retryBackoff: true,
  expireInSeconds: 1800,
};

/** Thumbnail + preview-sprite only need the composite key, not the
 * transcript — they're enqueued at upload-complete time alongside the
 * Deepgram request and the playback transcode, instead of waiting for
 * the Deepgram webhook to fan out. Saves the Deepgram round-trip on
 * the dashboard-card thumbnail's critical path. */
export async function enqueueThumbnail(data: ThumbnailJobData): Promise<void> {
  const boss = await getBoss();
  await boss.send(THUMBNAIL_JOB, data, COMPOSITE_JOB_OPTIONS);
}

export async function enqueuePreviewSprite(
  data: PreviewSpriteJobData
): Promise<void> {
  const boss = await getBoss();
  await boss.send(PREVIEW_SPRITE_JOB, data, COMPOSITE_JOB_OPTIONS);
}

const AUDIO_JOB_OPTIONS = {
  retryLimit: 3,
  retryDelay: 30,
  retryBackoff: true,
  expireInSeconds: 3600,
};

const EMBEDDING_JOB_OPTIONS = {
  retryLimit: 3,
  retryDelay: 60,
  retryBackoff: true,
  expireInSeconds: 3600,
};

const SUGGEST_FOLDER_JOB_OPTIONS = {
  retryLimit: 1,
  retryDelay: 30,
  retryBackoff: false,
  expireInSeconds: 600,
};

const SUGGEST_SPEAKERS_JOB_OPTIONS = {
  retryLimit: 1,
  retryDelay: 30,
  retryBackoff: false,
  // Speaker v2 may decode the mic/system tracks once (notes recorded
  // before mix_audio wrote activity.bin); long calls need headroom.
  expireInSeconds: 900,
};

/** Watchdog tick: re-enqueue suggest_speakers for fresh notes whose
 *  speaker work never completed (see listNotesNeedingSpeakerRecovery).
 *  The singleton slot stops a slow job being enqueued again every tick. */
async function recoverSpeakerReconciles(boss: PgBoss): Promise<void> {
  try {
    const ids = await listNotesNeedingSpeakerRecovery();
    for (const id of ids) {
      await boss.send(
        SUGGEST_SPEAKERS_JOB,
        { mediaObjectId: id },
        { ...SUGGEST_SPEAKERS_JOB_OPTIONS, singletonKey: `speaker-recover:${id}`, singletonSeconds: 30 * 60 }
      );
    }
    if (ids.length > 0) console.warn(`[watchdog] re-enqueued speaker suggestions for ${ids.length} note(s)`);
  } catch (err) {
    console.error("[watchdog] speaker recovery failed:", err);
  }
}

export async function enqueueSpeakerSuggestion(
  data: SuggestSpeakersJobData
): Promise<void> {
  const boss = await getBoss();
  await boss.send(SUGGEST_SPEAKERS_JOB, data, SUGGEST_SPEAKERS_JOB_OPTIONS);
}

export async function enqueueMixAudio(data: MixAudioJobData): Promise<void> {
  if (!enableGranola()) throw new Error("Granola is disabled");
  const boss = await getBoss();
  await boss.send(MIX_AUDIO_JOB, data, AUDIO_JOB_OPTIONS);
}

export async function enqueueAudioWaveform(
  data: AudioWaveformJobData
): Promise<void> {
  if (!enableGranola()) throw new Error("Granola is disabled");
  const boss = await getBoss();
  await boss.send(AUDIO_WAVEFORM_JOB, data, AUDIO_JOB_OPTIONS);
}

export async function enqueueTranscriptEmbedding(
  data: EmbedTranscriptJobData
): Promise<void> {
  if (!enableGranola()) throw new Error("Granola is disabled");
  const boss = await getBoss();
  await boss.send(EMBED_TRANSCRIPT_JOB, data, EMBEDDING_JOB_OPTIONS);
}

export async function enqueueSummaryEmbedding(
  data: EmbedSummaryJobData
): Promise<void> {
  if (!enableGranola()) throw new Error("Granola is disabled");
  const boss = await getBoss();
  await boss.send(EMBED_SUMMARY_JOB, data, EMBEDDING_JOB_OPTIONS);
}
