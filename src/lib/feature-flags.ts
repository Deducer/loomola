export function enableGranola() {
  return process.env.ENABLE_GRANOLA === "true";
}

/** Live call partner: the desktop may push caption lines during a recording. */
export function enablePartner() {
  return enableGranola() && process.env.ENABLE_PARTNER === "true";
}

/** Adaptive playback: on for everyone, or only for listed recordings (test). */
export function enableHls(mediaObjectId: string): boolean {
  if (process.env.ENABLE_HLS === "true") return true;
  const only = (process.env.HLS_ONLY_IDS ?? "").split(",").map((id) => id.trim());
  return mediaObjectId !== "" && only.includes(mediaObjectId);
}
