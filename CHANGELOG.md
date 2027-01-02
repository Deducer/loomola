# Changelog

Loomola used date-based release notes while the product was pre-1.0; those
entries are preserved below. From v1.0.0 onward, each release gets a
version section (`## v1.1.0 — 2026-07-01`) accumulated under `## Unreleased`
between tags. GitHub Releases are generated per tag by CI and point here
for the curated notes.

## Unreleased

### Added

- **VoiceInk dictionary.** Import private vocabulary and spelling corrections for live captions, meeting and video transcripts, and new client copy text. Manual entries take priority. Requires migration `0051` and an updated Mac recorder for live captions.

- **Client player.** Branded playback controls, keyboard shortcuts, scrub previews from the shared cut and timestamped private conversations with replies and reactions.
- **Recording workspace.** A larger preview and separate views for editing, preparing client copies, checking activity and downloading files. Video cards link to live copies and visit counts.
- **Mac recorder.** Check camera framing and microphone levels before recording and follow upload progress afterward.

- **Viewer activity.** View play coverage, repeat visits, last playback positions, next-step clicks and optional completion notifications. Fixed the previous five-second credit per thirty-second heartbeat. Requires migration `0049`.
- **Sensitive information review.** New client copies scan draft text and sampled frames for possible private information before publishing. The runtime image includes English Tesseract.
- **Private libraries.** Include selected video copies in a branded library for one verified email. Existing shares are excluded. Requires migration `0050`.

- **Client copies.** Prepare a private draft with a separate filmstrip selection, branded player, new poster, optional fresh transcript and summary, and checks for silence, still frames and audio/video timing. Publish an expiring view-only or email-verified link and revoke it independently. Verified viewers can leave timestamped comments and replies when enabled. Requires migration `0048`.
- **Recipient preview.** Owners can inspect the original visitor layout without adding a view. Existing links and permissions remain unchanged.

- **Default folder brands.** Choose a brand in Folder settings to apply it to newly filed, unbranded videos. Works with desktop and web filing and the optional `folderId` on `loomola_upload_begin`. Existing brands, notes and sharing choices stay unchanged. Requires migration `0047`.

- **Client-facing page, per recording.** Turn it on and visitors to the share link see only the title and the player: no AI summary, action items, chapters, transcript, comments, date, review status or other versions. The withheld data is not sent to their browser, the public transcript and comment routes refuse them, and link previews use the recording's own title. The owner still sees everything, with a note. Set it on the edit page, with `loomola upload --client-facing`, `loomola client-facing <recording> on|off`, or MCP `loomola_upload_begin { clientFacing }` / `loomola_set_client_facing`; a new version inherits it. Off by default, so existing links are unchanged. Needs migration `0046`.
- **Adaptive playback (off by default).** Videos can be encoded into 540/720/1080 HLS renditions that follow the viewer's connection, with a quality menu (Auto, the renditions, Original) and automatic fallback to the MP4. Native HLS on Safari and iOS, hls.js elsewhere. Set `ENABLE_HLS=true`, or `HLS_ONLY_IDS` for single recordings; needs migration `0039` and ffmpeg 5.1+. In local tests it removed stalls on slow links; when play is pressed within the first seconds it shows its first frame later than the MP4, and about even by 8 s (by 5 s except heavy clips on a 1.5 Mbps link), on the lighter local test page (numbers in ROADMAP.md). `scripts/backfill-hls.ts` encodes older videos (dry run by default); `scripts/measure-playback.mjs` compares the two on a throttled link.
- **Visual video trimming.** The web editor now previews the full recording with a filmstrip, draggable start and end handles, keyboard adjustments and playback of the selection. Trims remain reversible.
- **Early viewing.** A share page plays as soon as its upload is watchable instead of waiting for transcription and AI, and stays watchable if those fail. Transcript and summary show their own pending or failed state.
- **Frame.io-style review comments on share pages.** Reviewers can drop a numbered pin or draw with pen, arrow or box on the paused frame (desktop browsers), comment on a range, and reply in threads; the owner resolves comments and filters All / Open / Resolved. Marks are stored as fractions of the picture, so they line up at any player size, in full screen and on 9:16 video. Timecodes are frame-accurate (`m:ss:ff`): Space plays and pauses, ←/→ and `,` `.` step one frame while paused, ⌘Z / ⇧⌘Z undo and redo marks. Seek-bar markers show each commenter's initial with the thread number, range comments as a bar, and appear in full screen. Frame rates are probed at upload (`scripts/backfill-fps.ts` fills older videos). Agents: `loomola_list_comments` returns numbered threads, `loomola_post_comment { parentId }`, `loomola_resolve_comment`. Needs migration `0037`.
- **Version stacks and side-by-side compare.** Drafts of one piece group into a stack (`loomola upload --version-of`, MCP `versionOf`, or the edit page's Versions card). The share page gets a `v1 · v2 · v3` switcher, `?v=N` links and a Compare view with two synced players; the comments column follows the right-hand one. Versions share one password and one unlock. Dashboards and the desktop list show only the latest ready version, badged `vN`. Agents: `loomola_list_versions`, `loomola_set_version_order`.
- **Review status.** The owner marks a video Approved or Needs changes (share page, edit page, `loomola_set_review_status`, `loomola review`); everyone sees it on the share page, the version switcher and dashboard cards. Needs migration `0038`.
- **Comment export for editors.** The edit page downloads every comment as Final Cut Pro markers (FCPXML: a clip whose markers line up with the draft, open comments as to-do, resolved as completed) or a CSV; the API also serves a DaVinci Resolve marker EDL.
- **Remember camera choice on macOS.** Switch Camera off before recording to capture the screen and microphone without a face bubble. The choice persists across launches.
- **Desktop ready alerts.** The macOS app notifies when a video or note finishes processing (or fails) while it's open; click to open the page. Settings → Notifications.
- **Desktop auto-update.** `desktop/scripts/install-auto-update.sh` sets up a LaunchAgent that rebuilds and reinstalls the app from `main` once a day and at login, only when the Mac is idle and never during a recording or upload. `auto-update.sh --force` updates now.
- **Meeting screenshots.** While an audio note records, the desktop app can save a picture of the meeting window each time the shared screen changes (Zoom, Teams, Webex, FaceTime, or a browser window whose front tab is a Meet, Teams or Zoom call). Only that window is captured, never the display. Each picture gets a time into the recording and a short description written by the cheap model; frames that show only participants are dropped before they are stored. The AI notes read those descriptions, so "this slide" and "this screen" resolve to what was actually shown. Screenshots appear in a "Meeting screenshots" row in the desktop note and on the web note page, stay private to the owner (shared pages never show attachments), and are available to agents through MCP `loomola_get_media` with `include: ["screenshots"]`. The call window has to be on screen at full size: macOS renders a window that is minimised or parked in Stage Manager only as a thumbnail, so those are skipped. **Off by default:** turn on **Settings → Meeting screenshots** in the desktop app. Needs a desktop build from this version or later and migration `0036`. Design: [`docs/superpowers/specs/2026-11-22-meeting-screenshots-design.md`](docs/superpowers/specs/2026-11-22-meeting-screenshots-design.md).
- **Share-page player follows phone rotation.** Turning a phone sideways while the player is on screen goes full screen, and turning it back upright leaves again. Tapping full screen with the phone upright turns a landscape video sideways on Android (iOS does not let a page lock orientation). Out of full screen, the player on a sideways phone is capped to the screen height so its controls stay reachable. Portrait videos and tablets are unchanged.

- **Self-hosted Supabase guide ([`docs/self-hosting-supabase.md`](docs/self-hosting-supabase.md)).** A step-by-step Coolify recipe to run Supabase on your own VPS — the $0-forever path with no external account and no usage caps. Loomola needs no code changes; self-hosted Supabase is the same software. `getClaims` auth works against the default HS256 setup (it validates against your own GoTrue).

### Changed

- **A video is "ready" only once it is watchable.** Ready used to arrive when the AI outputs and thumbnail existed, usually before the playback transcode, and a link opened in that gap streamed the raw recording (often Retina size at 8 to 50 Mbps). Ready now also needs `playback.mp4`, so the desktop alert, `loomola upload --wait` (now up to 40 minutes), the dashboard and link previews all wait for it. Recordings that were already ready are unaffected.
- **Playback copies are capped.** New `playback.mp4` files are at most 1080 on the short side with a bitrate ceiling (4 Mbps above 720p) and a keyframe every 4 seconds, so they start faster and stall less on ordinary connections. Frame times are unchanged, so comment timecodes hold. Downloads of the original are untouched; recordings transcoded earlier keep their old copy.
- **Share page waiting state and poster.** A visitor who opens a link before the video is watchable sees "This video is almost ready" instead of internal status words, and never a placeholder title. The player shows the thumbnail as a still frame until the first frame is on screen. The page keeps checking for 200 minutes.
- **Stuck videos repair themselves.** If the playback transcode is lost (a restart mid-encode, a failed job), the watchdog queues it again, once per half hour. A video still without a playable copy after 3 hours (24 while a transcode is queued or running) is marked failed with its own reason. Retry queues only what is missing: it no longer re-runs finished AI outputs or re-transcribes a video with no speech.

- **Visitor comment limit raised from 3 to 10 per 5 minutes**, so a reviewer can leave several notes in a row; the owner's own replies skip the limit and the notification email.

- **Free Supabase cloud is now the documented default.** After the egress fixes below, a single user stays well within the free tier (media is served from your own object storage, never through Supabase). The README spells out the two database/auth options — free cloud (default) vs self-hosted ($0 forever) — and the free-tier caveats.

### Fixed

- **Final Cut export for trimmed recordings** describes the file it names (the composite) rather than the capped playback copy, and reads rotated phone clips with the right width and height.

- **Player skip buttons respect the drawing lock and trim**, like the keys.
- **Removing a note attachment now deletes the stored file.** `DELETE /api/notes/:id/attachments/:attachmentId` used to delete only the database row, leaving the image in object storage where nothing could find it again.
- **Cut Supabase egress on the public share page.** Slimmed the slug → recording lookup so the 5s progress beacon and the view / refresh-url / preview-thumbnail endpoints no longer drag the full AI summary, chapters, and action items out of Postgres on every call. Lengthened the view-progress beacon from 5s to 30s. The transcript word-timing blob is now fetched lazily (only when a viewer scrolls to the transcript) instead of on every share-page load. Together these remove what tripped the Supabase egress quota.

## v1.0.0 — 2026-06-11

### Added

- **One-command self-host.** `docker-compose.yml` bundles MinIO for storage so you can go from `git clone` to a working instance with a single `docker compose up --build`. Supabase (free tier) is the only required external account.
- **Doppler-optional container.** `docker-entrypoint.sh` runs with or without Doppler: `DOPPLER_TOKEN` set → Doppler injects secrets; unset → env vars pass through directly.
- **Generic S3 storage endpoint.** `S3_ENDPOINT` env var lets you point at MinIO, AWS S3, or any S3-compatible store. Existing `R2_*` variable names are unchanged. CSP `media-src` is derived from the resolved endpoint instead of hardcoded to `*.r2.cloudflarestorage.com`.
- **`npm run doctor`.** Live pre-flight checks: database `SELECT 1`, storage HeadBucket + put/delete round-trip, Deepgram key validation, LLM one-token ping. One line per service; first thing the troubleshooting docs point to.
- **Fail-fast env contract.** Container exits with a readable list of missing variables on boot when any core var is absent. LLM, transcription, and email variables are optional and degrade gracefully.
- **Pluggable transcription.** `TRANSCRIBE_PROVIDER=openai-whisper` transcribes synchronously via OpenAI Whisper — no public callback URL, so localhost/LAN self-hosting gets full transcription with zero tunnels. Deepgram remains the default and is unchanged. Whisper transcripts have no speaker labels and cap at ~1 hour (OpenAI 25MB limit); longer recordings fail with a clear reason and a Retry path. `npm run doctor` and boot-time env validation now check the provider choice, including invalid values.
- **Transcript markdown and SRT export.** `GET /api/recordings/[id]/transcript.md` and `.srt` export the full transcript with timestamps.
- **First-run admin setup.** A fresh install with no users routes to `/setup` where the admin creates their account in-browser. No Supabase dashboard required.
- **Password reset.** Self-serve reset link flow via `/login/forgot`. Supabase sends the email; the link exchanges through `/auth/callback` and lands on a password-change form.
- **Invite-based multi-user.** Admins can issue invite links from `/settings/users` (7-day expiry, single-use). Each invited member sees only their own recordings, folders, and notes. If email (Mailgun) is not configured, the invite link is shown in the UI for manual sharing.
- **Users settings page** (`/settings/users`). Lists all accounts on the instance, pending invites, and accepted/expired invite history. Invite revocation is available for pending invites.
- **MCP multi-user guard.** When more than one user exists and `MCP_OWNER_ID` / `MCP_OWNER_EMAIL` are not set, the MCP server now errors with a clear message instead of silently falling back to the first user.
- **Real `/api/health` endpoint.** Reports database status, pg-boss started state, per-queue pending/active/failed counts and oldest-pending age, and the build commit. Returns `"degraded"` (HTTP 200) or `"down"` (HTTP 503). Powers the docker-compose healthcheck and uptime monitors.
- **Stuck-recording watchdog.** pg-boss scheduled job (every 10 min) marks recordings stuck in non-terminal states as `failed` with a human-readable reason: `transcribing` > 2h, `processing` > 1h, `uploading` > 24h.
- **`failure_reason` column.** Written at known pipeline failure points (Deepgram error, LLM auth failure, Whisper size limit, watchdog timeout). Human-readable; does not expose stack traces.
- **Failure UX + Retry.** `failed` recordings show a red badge and the failure reason on dashboard cards, the edit page, and (generically) the share page. The owner Retry button re-enqueues from the correct stage (re-transcribes if no transcript; re-runs AI jobs if transcript exists).
- **Upload retry.** Part PUT requests retry 3× with exponential backoff; each retry requests a fresh presigned URL. A browser unload warning fires if an upload is in flight.
- **Configurable Chrome extension (v0.9.0).** App origin stored in `chrome.storage.sync`; an options page lets self-hosters point the extension at their own instance without editing any source files. Dynamic content-script registration replaces hardcoded manifest matches for the app bridge. Default origin remains `https://loom.dissonance.cloud`.
- **Notarized macOS desktop release workflow.** GitHub Actions workflow on `v*` tags builds, signs, notarizes, and attaches a `.dmg` to the GitHub Release. Falls back to an unsigned `.zip` when notarization secrets are not configured.
- **GHCR Docker image.** `ghcr.io/deducer/loomola` published on every push to `main` and on release tags. Note: `NEXT_PUBLIC_*` vars are baked in at build time; self-hosters should use `docker compose up --build` to embed their own values.
- **Boot-warmed pg-boss, attempt 2.** `src/instrumentation.ts` warms pg-boss at container boot via a dynamic import inside `process.env.NEXT_RUNTIME === 'nodejs'` guard, with `pg-boss`/`pg` in `serverExternalPackages` to prevent webpack bundling. Attempt 1 (May 2026) caused a prod outage; this version is safe.
- **Community files.** CONTRIBUTING.md, SECURITY.md, GitHub issue templates (bug, setup-help, feature), and pull request template.
- **ESLint flat config** (`eslint-config-next` baseline) + `npm run lint`. CI gains lint and `next build` jobs.
- **`docs/self-hosting.md`.** Ops runbook: architecture overview, `/api/health` field reference, uptime monitor wiring, backup procedures, upgrade/rollback procedure, troubleshooting symptom table.
- **`docs/releasing.md`.** Release procedure: CHANGELOG convention, version sync, tag-and-push workflow, GitHub Release generation.
- **v1.0.0.** `package.json` version and `desktop/App/Info.plist` CFBundleShortVersionString synced to `1.0.0`.

### Security

- Auth callback `?next=` parameter is now validated to same-origin paths only, blocking open-redirect tricks (`//evil.com`, `/\evil.com`, absolute URLs).
- CSP `frame-src` and `media-src` derive from `NEXT_PUBLIC_APP_URL` / storage endpoint instead of hardcoded `loom.dissonance.cloud` domain.

### Changed

- `login` page: "Forgot password" link added.
- Dashboard: failed recordings show a reason badge and Retry button; no longer silently stuck.
- Upload coordinator: unload warning while upload is in-flight.

### Fixed

- `alert()` calls replaced with sonner toasts.
- API error responses now have a consistent JSON shape; 500s log server-side and return a generic message (no stack/internal leak).

### Notes

- This is the v1.0.0 milestone: the first release intended for general self-hosting by people other than the maintainer.
- The Abb acceptance test (unassisted stranger setup on a recorded call) is the real gate; tagging happens when that passes.

## 2026-05-21

### Added

- Loomola recording share links now include Slack/Discord-friendly Open Graph and Twitter card metadata with per-recording title, summary, and thumbnail.
- Added a stable public thumbnail route for link unfurls. Public, ready recordings serve the generated video thumbnail; locked, missing, not-ready, or thumbnail-less links show a generic Loomola image instead.

### Notes

- Slack and Discord cache previews by exact URL. Add a query string when retesting a link that was pasted before this release.

## 2026-05-13

### Added

- Real-time Deepgram transcription for desktop audio notes, with the transcript ready when recording stops.
- Manual `Generate notes` / `Regenerate notes` flow for audio notes so AI credits are spent only when the user asks.
- Granola-style live transcript drawer in the desktop note workspace, including copy, collapse, search affordance, speaker-side layout, word count, and transcript-updated note regeneration state.
- Desktop note workspace polish: top chrome alignment, refined transcript cards, cleaner typography, fixed ellipsis hover/click target, wider generated-note editor, and smoother recording controls.
- Changelog for product-style release tracking.

### Changed

- The desktop app now syncs server-backed preferences on sign-in, not only when Settings is opened.
- Settings now only exposes controls that are currently wired to behavior. Deferred transcript-retention, product-update, calendar connector, desktop-only connector, and team-settings placeholders are hidden for now.
- Share-page mobile player overlay now centers the large play button over the visible video area without changing desktop behavior.
- The local desktop installer ignores local Codex settings when deciding whether the installed app build should be stamped as dirty.

### Fixed

- Video recording stop now auto-hides the floating camera bubble.
- Quitting during a recording now offers a clear discard-and-quit path.
- Live transcription startup now uses server-minted Deepgram live tokens and handles refreshed credentials cleanly.
