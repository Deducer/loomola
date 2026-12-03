import type { HlsInfo } from "./hls-types";

/**
 * Master playlist for the published renditions. URIs are relative, so each one
 * resolves to the next route segment and carries the same lock check.
 *
 * Order matters: Safari starts on the first variant and hls.js treats the
 * first listed level as its start hint, so 720 goes first (good on most links,
 * and enough to read a screen recording), then the rest from small to large.
 * Version 7 is the first that allows fMP4 segments with a map.
 */
export function masterPlaylist(info: HlsInfo): string {
  const rank = (name: string) => (name === "720" ? -1 : Number(name));
  const ordered = [...info.renditions].sort((a, b) => rank(a.name) - rank(b.name));
  const lines = ["#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-INDEPENDENT-SEGMENTS"];
  for (const r of ordered) {
    const attrs = [
      `BANDWIDTH=${r.bandwidth}`,
      ...(r.averageBandwidth ? [`AVERAGE-BANDWIDTH=${r.averageBandwidth}`] : []),
      `RESOLUTION=${r.width}x${r.height}`,
      `CODECS="${r.codecs}"`,
    ];
    lines.push(`#EXT-X-STREAM-INF:${attrs.join(",")}`, `${r.name}.m3u8`);
  }
  return lines.join("\n") + "\n";
}

/**
 * Points a stored single-file media playlist at one signed URL: the init
 * segment's map and every segment line. Byte ranges stay as written, so one
 * object needs one signed URL.
 *
 * The URL goes in with function replacements: signatures can hold `$&` and the
 * like, which a string replacement would expand. A quote would end the map's
 * quoted URI early, so it is percent-encoded (the same byte to the server).
 */
export function rewriteMediaPlaylist(text: string, signedUrl: string): string {
  if (!text.startsWith("#EXTM3U")) throw new Error("stored file is not an HLS playlist");
  if (/\s/.test(signedUrl)) throw new Error("signed URL holds whitespace");
  const url = signedUrl.replace(/"/g, "%22");
  return text
    .split(/\r?\n/)
    .map((line) => {
      if (line.startsWith("#EXT-X-MAP:")) return line.replace(/URI="[^"]*"/, () => `URI="${url}"`);
      return line === "" || line.startsWith("#") ? line : url;
    })
    .join("\n");
}

/**
 * Seconds a signed media URL must live. The player holds one URL for the whole
 * video, and a viewer may pause for a while, so: twice the video plus half an
 * hour, never under the usual hour, and capped at 12 hours (the presign limit
 * is 7 days; the unlock cookie lasts 24 hours).
 */
export function signedUrlTtl(durationSec: number | null): number {
  const HOUR = 3600;
  if (durationSec === null || !Number.isFinite(durationSec) || durationSec <= 0) return HOUR;
  return Math.min(Math.max(Math.ceil(durationSec * 2 + 1800), HOUR), 12 * HOUR);
}
