export type FailureKind = "network" | "media" | "other";
export type RecoveryStep = "reload" | "recover-media" | "mp4";

/** A second fatal error inside this window ends adaptive playback. */
export const SECOND_FAILURE_MS = 30_000;

/**
 * What to do about a fatal playback error. One recovery, then playback.mp4 for
 * the rest of the session. `recovered` is false while nothing has loaded or
 * played since the last recovery: built-in retries can take longer than 30 s,
 * and a video that never recovers must not loop forever.
 */
export function recoveryStep(o: {
  kind: FailureKind;
  sinceLastMs: number | null;
  recovered: boolean;
}): RecoveryStep {
  if (o.kind === "other") return "mp4";
  if (o.sinceLastMs !== null && (!o.recovered || o.sinceLastMs < SECOND_FAILURE_MS)) return "mp4";
  return o.kind === "media" ? "recover-media" : "reload";
}
