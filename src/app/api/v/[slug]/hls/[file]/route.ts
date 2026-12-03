import { NextResponse } from "next/server";
import { getRecordingRefBySlug } from "@/db/queries/recordings";
import { enableHls } from "@/lib/feature-flags";
import { masterPlaylist, rewriteMediaPlaylist, signedUrlTtl } from "@/lib/playback/playlists";
import { isWatchable } from "@/lib/playback/watchable";
import { getObjectText } from "@/lib/r2/get-object-text";
import { presignGet } from "@/lib/r2/presigned-get";
import { playbackKeyForComposite } from "@/lib/recordings/artifact-keys";
import { canViewRecording } from "@/lib/viewer/can-view";

const NO_STORE = { "Cache-Control": "private, no-store" };

const fail = (error: string, status: number) =>
  NextResponse.json({ error }, { status, headers: NO_STORE });

/**
 * `master.m3u8` and `<rendition>.m3u8` for the share player. Order of answers:
 * unknown slug 404, then the same lock check as refresh-url (403), then every
 * other refusal is a plain 404, so a locked video says nothing about whether it
 * has an encode. Playlists carry signed URLs, so they are never cached.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string; file: string }> }
) {
  const { slug, file } = await params;
  const rec = await getRecordingRefBySlug(slug);
  if (!rec) return fail("not_found", 404);
  if (!(await canViewRecording(request, slug, rec))) return fail("locked", 403);

  const hls = rec.hls;
  if (
    !enableHls(rec.id) ||
    !hls?.renditions.length ||
    !isWatchable(rec) ||
    // Renditions are made from playback.mp4 of one composite; anything the row
    // no longer names (an append, a trim re-encode) must not be served.
    hls.compositeKey !== rec.r2CompositeKey ||
    rec.playbackMp4Key !== playbackKeyForComposite(hls.compositeKey)
  ) {
    return fail("not_found", 404);
  }

  const playlistHeaders = { "Content-Type": "application/vnd.apple.mpegurl", ...NO_STORE };

  if (file === "master.m3u8") {
    return new Response(masterPlaylist(hls), { headers: playlistHeaders });
  }
  const rendition = hls.renditions.find((r) => `${r.name}.m3u8` === file);
  if (!rendition) return fail("not_found", 404);

  try {
    const duration = rec.durationSeconds == null ? null : Number(rec.durationSeconds);
    const [stored, signedUrl] = await Promise.all([
      getObjectText(rendition.playlistKey),
      presignGet(rendition.key, { expiresIn: signedUrlTtl(duration) }),
    ]);
    return new Response(rewriteMediaPlaylist(stored, signedUrl), { headers: playlistHeaders });
  } catch (err) {
    // No details to the viewer; the player falls back to playback.mp4.
    console.error(`[hls] could not serve ${slug}/${file}:`, err);
    return fail("unavailable", 502);
  }
}
