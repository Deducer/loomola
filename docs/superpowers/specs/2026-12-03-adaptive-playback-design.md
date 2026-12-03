# Adaptive playback and early viewing

Status: draft, awaiting approval.

## Why
Share links are going to prospects and clients on unknown networks and devices. Playback must start quickly and keep going without the viewer touching anything.

## Goals
- Quality follows the connection; the viewer can still choose 540p, 720p, 1080p or Original.
- A finished upload is watchable without waiting for transcription or AI, and stays watchable if those fail.
- Every existing video keeps playing throughout rollout.

## Non-goals
CDN or DNS move, 4K ladder, live streaming, redesign of the share page.

## Anti-goals
A broken or missing encode must never make a video unplayable. Encoding must not slow the web server. Passwords must not be weakened.

## Approaches considered
- Bitrate cap: smallest, but still needs about 4 Mbps. Two sample clips averaged 3.4-3.7 Mbps.
- 720p plus manual menu: helps only viewers who find it.
- **Adaptive HLS (chosen).** Sample clips: 720p 1.3-1.5 Mbps, 540p 0.7-0.8 Mbps.
- CDN cache: little gain for links opened once; DNS is outside Cloudflare.

## Design
**Encode.** New `hls_renditions` pg-boss job, sent after `playback.mp4` is saved. H.264/AAC in 4 s fMP4 segments with aligned keyframes, using single-file byte ranges, so each rendition is one object and needs one signed URL. Short sides 540/720/1080 (works for portrait); never upscale. Caps about 900k/1.8M/4M. Audio is carried in each rendition. Set an explicit SDR/yuv420p profile for Safari.

**Store.** Versioned prefix `<recording>/hls/<composite hash>/`. Nullable `media_objects.hls` jsonb (prefix, renditions, codecs, bandwidths), set only after every object uploads. A new or appended composite clears it, and a job writes only if the composite key still matches. Trash purge must be shown to remove the prefix.

**Serve.** `GET /api/v/:slug/hls/master.m3u8` and `/:rendition.m3u8`, with the same lock check as `refresh-url`. They rewrite the media URI to a presigned R2 URL. Playlists are `private, no-store`. URL lifetime must outlast the video, with expiry recovery through the current refresh path.

**Play.** Lazy-load hls.js where supported; use native HLS on Safari/iOS. Failure falls back to `playback.mp4` at the same time and play state. The quality menu drives hls.js levels; native HLS stays automatic, plus Original. Original is offered only if the browser can play the source file.

**Early viewing.** Replace the share page's `status === "ready"` gate with `watchable`: upload complete and either `playback.mp4` or an MP4 composite exists. Apply it to refresh-url, thumbnail and compare as well. The status enum is unchanged; transcript and AI areas show their own pending or failed state. WebM waits for `playback.mp4`. Failed/aborted uploads stay unwatchable.

**VPS load.** The server has recorded full swap and near-saturated CPU. Run one ffmpeg encode at a time, `nice`d with two threads and a timeout. The MP4 finishes first, so HLS never delays viewing. Run the backfill on another machine.

**Also fix.** Plyr's skip buttons must respect the drawing lock and trim, like the keys.

## Verification
- Unit: playlist rewriting, lock check, `watchable`, stale-job guard.
- Real browsers: Chrome, Safari, iPhone, Android. Trim, versions, compare sync, frame steps, comments, password, portrait, full screen.
- Before/after on the same videos at 1.5, 3 and 8 Mbps with 150 ms delay: startup time and stall count. Pass: no stalls at 1.5 Mbps or above on the test set after startup, and startup no slower than now.
- Frame accuracy: a comment's frame must match between HLS and MP4.

## Rollout
1. Early viewing and skip-button fix.
2. Encode and serve behind `ENABLE_HLS`, off by default.
3. Turn on for one test recording, run verification, then all new videos.
4. Backfill older videos after approval. Switching the flag off restores MP4 playback.
Before each push, check for active or queued recordings. Each production push is confirmed first.

## Builder's calls
Exact encoder settings after tests on real screen recordings; hls.js buffer settings; menu wording.
