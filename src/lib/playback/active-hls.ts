import { enableHls } from "@/lib/feature-flags";
import { playbackKeyForComposite } from "@/lib/recordings/artifact-keys";
import type { HlsInfo } from "./hls-types";
import { isWatchable } from "./watchable";

/**
 * The renditions a visitor's player may use right now, or null. The page (which
 * offers them) and the playlist route (which serves them) both ask here.
 *
 * Renditions are made from playback.mp4 of one composite; anything the row no
 * longer names (an append, a trim re-encode) must not be served.
 */
export function activeHls(rec: {
  id: string;
  status: string;
  playbackMp4Key: string | null;
  r2CompositeKey: string | null;
  hls: HlsInfo | null;
}): HlsInfo | null {
  const { hls } = rec;
  if (!enableHls(rec.id) || !hls?.renditions.length || !isWatchable(rec)) return null;
  if (hls.compositeKey !== rec.r2CompositeKey) return null;
  if (rec.playbackMp4Key !== playbackKeyForComposite(hls.compositeKey)) return null;
  return hls;
}
