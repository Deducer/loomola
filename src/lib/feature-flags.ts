export function enableGranola() {
  return process.env.ENABLE_GRANOLA === "true";
}

/** Adaptive playback: on for everyone, or only for listed recordings (test). */
export function enableHls(mediaObjectId: string): boolean {
  if (process.env.ENABLE_HLS === "true") return true;
  const only = (process.env.HLS_ONLY_IDS ?? "").split(",").map((id) => id.trim());
  return mediaObjectId !== "" && only.includes(mediaObjectId);
}
