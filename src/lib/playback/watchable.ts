import { isOwnEncode, videoExtensionForKey } from "@/lib/recordings/artifact-keys";

type PlaybackSource = {
  status: string;
  playbackMp4Key: string | null;
  r2CompositeKey: string | null;
};

/**
 * The object a visitor's player should load, or null when there is nothing
 * safe to play yet. r2CompositeKey is only written once the multipart upload
 * has completed, so a key plus a status past "uploading" means the file is
 * whole, but not that browsers can play it: CLI, MCP and web uploads store
 * .mov and .m4v (ProRes, HEVC) as composite.mp4, and nothing on the row tells
 * those from a recorder's H.264. So until `ready` a composite plays only if
 * our own ffmpeg wrote it; everything else waits for playback.mp4. A failed
 * recording may never get one, so it falls back to any MP4 composite. A ready
 * recording keeps playing whatever it played before.
 */
export function playbackKeyFor(rec: PlaybackSource): string | null {
  if (rec.status === "uploading") return null;
  if (rec.status === "ready") return rec.playbackMp4Key ?? rec.r2CompositeKey;
  if (rec.playbackMp4Key) return rec.playbackMp4Key;
  const composite = rec.r2CompositeKey;
  if (!composite) return null;
  const playable =
    rec.status === "failed"
      ? videoExtensionForKey(composite) === "mp4"
      : isOwnEncode(composite);
  return playable ? composite : null;
}

export function isWatchable(rec: PlaybackSource): boolean {
  return playbackKeyFor(rec) !== null;
}

/**
 * Whether a recording has everything it needs to be marked ready. For a video
 * that includes playback.mp4: `ready` is the status that lets a visitor be
 * served the composite, and a recorder's composite is the raw capture. The
 * transcode usually finishes after the AI outputs do, so without this a link
 * opened in that gap streamed the raw file.
 */
export function isReadyComplete(o: {
  type: string;
  hasAiOutputs: boolean;
  hasThumbnail: boolean;
  hasPlayback: boolean;
}): boolean {
  return o.hasAiOutputs && o.hasThumbnail && (o.type !== "video" || o.hasPlayback);
}

/**
 * What a share page says while there is nothing to play. A visitor may be a
 * client opening the link seconds after it was sent: they get one calm line,
 * not the pipeline's status words. The owner gets the real state; past upload
 * that is always the playable copy, since nothing else holds a video back.
 */
export function waitingNoticeFor(
  status: string,
  isOwner: boolean
): { label: string; title: string; detail: string; failed: boolean } {
  const failed = status === "failed";
  if (!isOwner) {
    return failed
      ? {
          label: "Unavailable",
          title: "This video isn't available right now",
          detail: "Please try again later, or let the person who sent it know.",
          failed,
        }
      : {
          label: "Almost ready",
          title: "This video is almost ready",
          detail: "It will appear here on its own shortly.",
          failed,
        };
  }
  if (failed) {
    return {
      label: status,
      title: "Processing failed",
      detail: "Retry it from the edit page.",
      failed,
    };
  }
  return {
    label: status,
    title: status === "uploading" ? "Uploading" : "Preparing the playable copy",
    detail: "This page updates automatically when it's done.",
    failed,
  };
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
