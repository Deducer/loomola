# Adaptive Playback Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Share links start quickly, adapt to the viewer's connection, and work before transcription and AI finish.

**Architecture:** A pure `watchable` rule replaces the share page's ready gate. A low-priority job makes three single-file HLS renditions; lock-checked routes serve playlists pointing at signed R2 URLs. The player uses hls.js or native HLS and falls back to the existing MP4.

**Tech Stack:** Next.js 15, Drizzle, pg-boss, ffmpeg, R2, Plyr 3, hls.js 1.7.4, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-03-adaptive-playback-design.md`

## Global Constraints

- "A broken or missing encode must never make a video unplayable. Encoding must not slow the web server. Passwords must not be weakened."
- Short sides 540/720/1080, never upscale; caps about 900k/1.8M/4M; 4 s fMP4 segments, aligned keyframes, single-file byte ranges.
- One ffmpeg HLS encode at a time, `nice`d, two threads, with a timeout.
- `ENABLE_HLS` is off by default. Playlists are `private, no-store`.
- Commit locally on branch `adaptive-playback`. Never push without the owner's confirmation of that push; check for active or queued recordings first.
- Tests: `npx vitest run <file>`; before each commit also `npx tsc --noEmit -p .`.

## Review Focus

1. Signed URL expires mid-video: playback resumes at the same second (Task 5).
2. A clip is appended while an old encode runs: the stale result is never published (Task 3).
3. Locked stack: playlist routes return 403 without an unlock cookie (Task 4).
4. Portrait, small, odd-sized or silent video: valid ladder, no upscaling, no audio assumption (Task 3).
5. A failed transcription with a good upload stays playable; a failed upload does not (Task 1).

## File map

- `src/lib/playback/watchable.ts`: who can watch, and which key
- `src/lib/playback/ladder.ts`: rendition choice and ffmpeg args
- `src/lib/playback/playlists.ts`: master and media playlist text
- `src/lib/queue/jobs/hls-renditions.ts`: encode, upload, publish
- `src/app/api/v/[slug]/hls/[file]/route.ts`: authorised playlists
- `src/components/viewer/use-hls.ts`: attach, quality, recovery, fallback

---

### Task 1: Early viewing

**Files:** Create `src/lib/playback/watchable.ts`, `tests/unit/watchable.test.ts`. Modify `src/app/v/[slug]/page.tsx`, `src/app/api/v/[slug]/{refresh-url,thumbnail.jpg,status}/route.ts`, `src/components/processing-status-watcher.tsx`, the edit page.

**Interfaces:** Produces `playbackKeyFor(rec: { status: string; playbackMp4Key: string | null; r2CompositeKey: string | null }): string | null` and `isWatchable(rec): boolean`.

- [ ] **Step 1: Write failing tests**

```ts
const r = (o = {}) => ({ status: "transcribing", playbackMp4Key: null, r2CompositeKey: "a/composite.mp4", ...o });
expect(playbackKeyFor(r())).toBe("a/composite.mp4");
expect(playbackKeyFor(r({ status: "failed" }))).toBe("a/composite.mp4");
expect(playbackKeyFor(r({ playbackMp4Key: "a/playback.mp4" }))).toBe("a/playback.mp4");
expect(playbackKeyFor(r({ r2CompositeKey: "a/composite.webm" }))).toBeNull();
expect(playbackKeyFor(r({ status: "ready", r2CompositeKey: "a/composite.webm" }))).toBe("a/composite.webm"); // as today
expect(playbackKeyFor(r({ status: "uploading" }))).toBeNull();
expect(playbackKeyFor(r({ status: "failed", r2CompositeKey: null }))).toBeNull();
```

- [ ] **Step 2:** Run the test file. Expected: FAIL, module missing.
- [ ] **Step 3:** Implement both functions.
- [ ] **Step 4:** Replace share-page, compare-left, refresh-url and thumbnail `ready` checks with the helpers; the edit page's preview too, leaving its other `isReady` uses alone. The thumbnail still requires a stored thumbnail and no password.
- [ ] **Step 5:** `GET status` adds `watchable: boolean`. `ShareStatusWatcher` refreshes when status **or** watchability changes, and is mounted beside the player while status is non-terminal. Refresh must not reload the video (keep `useState(initialSignedUrl)`).
- [ ] **Step 6:** Empty transcript/summary areas show "Transcript in progress" while non-terminal and "Transcript unavailable" on `failed`. Visitors never see `failureReason`.
- [ ] **Step 7:** Run tests and tsc: PASS. Commit `Share page: play as soon as the upload is watchable`.

### Task 2: Skip buttons respect lock and trim

**Files:** Create `src/lib/playback/skip-target.ts`, `tests/unit/skip-target.test.ts`. Modify `video-player.tsx`.

**Interfaces:** Produces `skipTarget(o: { current: number; delta: number; duration: number; trimStart: number | null; trimEnd: number | null }): number`.

- [ ] **Step 1: Failing tests**

```ts
const b = { current: 10, delta: 6, duration: 100, trimStart: null, trimEnd: null };
expect(skipTarget(b)).toBe(16);
expect(skipTarget({ ...b, current: 2, delta: -6 })).toBe(0);
expect(skipTarget({ ...b, current: 98 })).toBe(100);
expect(skipTarget({ ...b, current: 22, delta: -6, trimStart: 20 })).toBe(20);
expect(skipTarget({ ...b, current: 48, trimEnd: 50 })).toBeCloseTo(49.95);
expect(skipTarget({ ...b, duration: Infinity })).toBe(16);
```

- [ ] **Step 2:** Run: FAIL. **Step 3:** Implement; use in `skip()`, reading trim through refs.
- [ ] **Step 4:** Route Plyr's buttons through `skipRef` using Plyr's `listeners: { rewind, fastForward }` option, returning `false` to cancel its own seek.
- [ ] **Step 5:** In a browser: buttons do nothing while `lockFrame`, and stop at both trim points. Commit `Player: skip buttons respect the drawing lock and trim`.

**Release gate A:** Tasks 1-2 can ship alone. Run the full unit suite, confirm in-progress recordings are clear, ask the owner, push.

### Task 3: Ladder, storage and encode job

**Files:** Create `ladder.ts`, `hls-renditions.ts`, `drizzle/0039_hls.sql`, `tests/unit/{hls-ladder,hls-job}.test.ts`. Modify `drizzle/meta/_journal.json`, `schema.ts`, `feature-flags.ts`, `boss.ts`, `transcode-playback.ts`, `append-clip.ts`, `upload-bytes.ts` callers only if needed.

**Interfaces:** Produces
```ts
type HlsRendition = { name: "540" | "720" | "1080"; width: number; height: number; bandwidth: number; codecs: string; key: string; playlistKey: string };
type HlsInfo = { compositeKey: string; prefix: string; renditions: HlsRendition[] };
chooseLadder(width: number, height: number): Array<{ name: HlsRendition["name"]; width: number; height: number; maxrateK: number }>;
hlsArgs(o: { input: string; outDir: string; rung: ReturnType<typeof chooseLadder>[number]; fps: number; hasAudio: boolean }): string[];
enableHls(mediaObjectId: string): boolean; // ENABLE_HLS=true, or the id is in HLS_ONLY_IDS
runHlsRenditionsJob(data: { mediaObjectId: string; compositeKey: string }): Promise<void>;
enqueueHlsRenditions(data): Promise<void>;
```

- [ ] **Step 1: Failing tests**

```ts
expect(chooseLadder(1920,1080).map(x=>[x.name,x.width,x.height])).toEqual([["540",960,540],["720",1280,720],["1080",1920,1080]]);
expect(chooseLadder(1080,1920).map(x=>[x.width,x.height])).toEqual([[540,960],[720,1280],[1080,1920]]);
expect(chooseLadder(1280,720).map(x=>x.name)).toEqual(["540","720"]);
expect(chooseLadder(641,361)).toEqual([{ name:"540", width:640, height:360, maxrateK:900 }]); // source size, even
expect(chooseLadder(1919,1079).every(x=>x.width%2===0&&x.height%2===0)).toBe(true);
expect(chooseLadder(1919,1079).every(x=>x.width<=1919&&x.height<=1079)).toBe(true);
const a = hlsArgs({ input:"in.mp4", outDir:"/o", rung: chooseLadder(1280,720)[0], fps:30, hasAudio:false }).join(" ");
expect(a).toContain("-threads 2"); expect(a).toContain("-hls_time 4"); expect(a).toContain("single_file");
expect(a).toContain("expr:gte(t,n_forced*4)"); expect(a).not.toContain("-c:a");
```

- [ ] **Step 2:** Run: FAIL. **Step 3:** Implement. H.264 High, yuv420p, SDR bt709, CRF 23 under the cap, bufsize 2x, `-sc_threshold 0`, keep source frame timing (no fps filter), AAC 128k when present.
- [ ] **Step 4:** Migration: `ALTER TABLE "media_objects" ADD COLUMN IF NOT EXISTS "hls" jsonb;` plus journal idx 39 with a later `when`; `hls: jsonb("hls").$type<HlsInfo>()`.
- [ ] **Step 5:** Job tests with injected/mocked encode, upload, db and delete: publishes only after every upload; the update's WHERE requires the same composite key and not deleted; zero rows updated deletes the new prefix; an upload failure leaves `hls` untouched and deletes the partial prefix; flag off does nothing.
- [ ] **Step 6:** Implement. Input is `playback.mp4` (exists by then). Prefix is `<recording>/hls/<first 16 hex of sha256(compositeKey)>/`, with a random run suffix so a retry never deletes live files. Spawn `nice -n 15 ffmpeg`; kill at 90 minutes; always remove the temp dir. Compute average and peak bandwidth from segment byte ranges; read the codec string from the encoded profile and level.
- [ ] **Step 7:** Queue `hls_renditions` with batch size 1, one worker, expiry 2 h, one retry. Enqueue at the end of the transcode job; enqueue failure is logged and never fails the transcode. Append sets `hls: null`.
- [ ] **Step 8:** Confirm `purge-deleted.test.ts` covers `<slug>/`, which contains the HLS prefix; add an assertion if not.
- [ ] **Step 9:** Run tests and tsc. Encode one landscape, one portrait and one silent clip locally; `ffprobe` must read every playlist. Commit `HLS: encode 540/720/1080 renditions`.

### Task 4: Playlist routes

**Files:** Create `playlists.ts`, `hls/[file]/route.ts`, `tests/unit/hls-{playlists,route}.test.ts`. Modify `presigned-get.ts`, `getRecordingRefBySlug`.

**Interfaces:** Produces `masterPlaylist(info: HlsInfo): string` (relative URIs `<name>.m3u8`), `rewriteMediaPlaylist(text: string, signedUrl: string): string`, `signedUrlTtl(durationSec: number | null): number`, `canViewRecording(request, slug, rec): Promise<boolean>` extracted from refresh-url. `presignGet` gains `expiresIn?: number`.

- [ ] **Step 1: Failing tests**

```ts
expect(signedUrlTtl(null)).toBe(3600); expect(signedUrlTtl(600)).toBe(3600);
expect(signedUrlTtl(7200)).toBe(16200); // duration x2 + 30 min
expect(signedUrlTtl(40000)).toBe(43200);
const m = '#EXTM3U\n#EXT-X-MAP:URI="x.m4s",BYTERANGE="809@0"\n#EXT-X-BYTERANGE:10@809\nx.m4s\n#EXT-X-ENDLIST\n';
expect(rewriteMediaPlaylist(m, "https://s/x?a=1&b=2")).not.toContain("x.m4s");
expect(rewriteMediaPlaylist(m, "https://s/x?a=1&b=2").match(/https:\/\/s\/x\?a=1&b=2/g)).toHaveLength(2);
```
Also assert the master has `BANDWIDTH`, `AVERAGE-BANDWIDTH`, `RESOLUTION`, `CODECS` per rung.

- [ ] **Step 2:** Run: FAIL. **Step 3:** Implement the pure functions.
- [ ] **Step 4:** Route tests: 404 for unknown slug, unknown file, flag off, no `hls` or not watchable; 403 when locked; 200 for owner and for an unlocked sibling; content type `application/vnd.apple.mpegurl`; cache `private, no-store`; an `hls.compositeKey` differing from the recording's is 404.
- [ ] **Step 5:** Implement; only names listed in `hls.renditions` are readable. Run all. Commit `HLS: lock-checked playlist routes`.

### Task 5: Player

**Files:** Create `use-hls.ts`, `src/lib/playback/quality.ts`, `tests/unit/hls-quality.test.ts`. Modify `video-player.tsx`, `viewer-shell.tsx`, `page.tsx`, `package.json`, refresh-url.

**Interfaces:** Produces `qualityOptions(o: { names: string[]; original: boolean; native: boolean }): number[]` with `0` Auto and `9999` Original. `VideoPlayer` gains `hls?: { url: string; names: string[] } | null` and `originalType?: string | null`. `POST refresh-url?source=original` returns the composite under the same lock check.

- [ ] **Step 1: Failing tests**

```ts
expect(qualityOptions({ names:["540","720","1080"], original:true, native:false })).toEqual([9999,1080,720,540,0]);
expect(qualityOptions({ names:["540"], original:false, native:true })).toEqual([0]);
```

- [ ] **Step 2:** Run: FAIL; implement. `npm i hls.js@1.7.4`, imported dynamically only when `hls` is set.
- [ ] **Step 3:** Attach: hls.js when `Hls.isSupported()`, else native when `canPlayType("application/vnd.apple.mpegurl")`, else MP4. When `hls` is set the initial `<video src>` is empty so the MP4 is not fetched too. The effect follows the live video element, since Plyr may replace it on rebuild, and destroys its instance on cleanup.
- [ ] **Step 4:** Plyr `quality: { default: 0, options, forced: true, onChange }` with labels Auto and Original. Original shows only if `video.canPlayType(originalType)` is non-empty. Every source switch keeps time, rate and play state.
- [ ] **Step 5:** Recovery: on a fatal network error, reload the master once at the same time (fresh signed URLs); on media error call `recoverMediaError` once; a second fatal error within 30 s falls back to MP4 for the session. Native errors follow the same sequence. `handleError` must not also fire its own refresh.
- [ ] **Step 6:** The edit page and compare view pass no `hls` and stay on MP4, keeping frame sync unchanged.
- [ ] **Step 7:** Browser tests with Playwright: expire a signed URL mid-play (route returns 403) and confirm the same second resumes; kill the playlist route and confirm MP4 plays; comment post does not restart video; trim, frame step and full screen still work. Commit `Player: adaptive HLS with MP4 fallback`.

### Task 6: Measure and document

**Files:** Create `scripts/measure-playback.mjs`, `scripts/backfill-hls.ts`. Modify `CLAUDE.md`, `AGENTS.md`, `ROADMAP.md`, `CHANGELOG.md`.

- [ ] **Step 1:** Measurement script: Chromium with CDP throttling at 1.5, 3 and 8 Mbps and 150 ms, playing 60 s, five runs each; prints median startup and stall count for MP4 and HLS. Run it on two moving clips and two real screen recordings.
- [ ] **Step 2:** Pass: no stalls after startup at 1.5 Mbps or above, and startup no slower than MP4. If it fails, tune segment length or start level and re-run; do not enable.
- [ ] **Step 3:** Compare frames at 10 timestamps between MP4 and each rendition; each must match the same source frame.
- [ ] **Step 4:** Manual checklist on Safari, iPhone and Android: start, seek, full screen, password, portrait, lock screen and return.
- [ ] **Step 5:** Backfill script: dry run by default, `--execute`, `--id`, `--limit`; runs encodes locally; same publish guard. Do not execute without approval.
- [ ] **Step 6:** Check VPS load and swap during one encode while loading a share page. Page time must stay within 20% of baseline; otherwise encode elsewhere before enabling.
- [ ] **Step 7:** Update docs. Commit `HLS: measurement, backfill and docs`.

**Release gate B:** ask the owner before each of: pushing the code with the flag off; enabling it for one test recording (`HLS_ONLY_IDS`, with `ENABLE_HLS` unset); enabling it for new videos; the backfill.
