import { videoExtensionForKey } from "@/lib/recordings/artifact-keys";

type PlaybackSource = {
  status: string;
  playbackMp4Key: string | null;
  r2CompositeKey: string | null;
};

/**
 * The object a visitor's player should load, or null when there is nothing
 * safe to play yet. r2CompositeKey is only written once the multipart upload
 * has completed, so a key plus a status past "uploading" means the file is
 * whole. A WebM composite waits for playback.mp4 (not every browser plays it);
 * a ready recording keeps playing whatever it played before.
 */
export function playbackKeyFor(rec: PlaybackSource): string | null {
  if (rec.status === "uploading") return null;
  if (rec.status === "ready") return rec.playbackMp4Key ?? rec.r2CompositeKey;
  if (rec.playbackMp4Key) return rec.playbackMp4Key;
  const composite = rec.r2CompositeKey;
  return composite && videoExtensionForKey(composite) === "mp4" ? composite : null;
}

export function isWatchable(rec: PlaybackSource): boolean {
  return playbackKeyFor(rec) !== null;
}

/**
 * What the empty transcript area says on a page that is already watchable.
 * Null once there is a transcript, or when the recording is ready (then an
 * empty transcript is a finished result, not a pending one).
 */
export function transcriptPlaceholderFor(
  status: string,
  hasTranscript: boolean
): "Transcript in progress" | "Transcript unavailable" | null {
  if (hasTranscript || status === "ready") return null;
  return status === "failed" ? "Transcript unavailable" : "Transcript in progress";
}

/**
 * What the summary area says on a watchable page before the AI summary
 * exists. It follows the summary itself, not the transcript: the transcript
 * lands first and the AI jobs still run (or fail) after it.
 */
export function summaryPlaceholderFor(
  status: string,
  hasSummary: boolean
): "Summary in progress" | "Summary unavailable" | null {
  if (hasSummary || status === "ready") return null;
  return status === "failed" ? "Summary unavailable" : "Summary in progress";
}
