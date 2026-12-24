> # 🚦 Setting up your OWN copy of Loomola? Do NOT follow this file — go to the [README](README.md).
>
> **This file is the maintainer's operational brief for the live production instance.** It assumes you are contributing to the codebase or operating `loom.dissonance.cloud`. If you are a **self-hoster** standing up your own copy — or an **AI assistant helping one** — then everything below about **Doppler, Coolify, pushing to `main`, the specific Supabase project id, the maintainer's domain/email, and `npm run smoke` / `npm run mcp-smoke`** does **NOT** apply to you. It will actively mislead a fresh setup.
>
> **What to do instead:** follow **[README.md → "Self-host Quickstart"](README.md#self-host-quickstart)**. Create your own fresh accounts and keys. Do **not** push to this repo's `main`, do **not** deploy to or reference the maintainer's infrastructure, and do **not** copy the maintainer's `.env.local`. For a brand-new instance, "Quickstart A — Docker Compose" with a free Supabase project is the path.
>
> Everything from the heading below is maintainer-only context.

---

# Loom Clone — Project Notes for Codex / non-Claude-Code agents

**Owner:** Ian Cross  **Purpose:** Self-hosted screen recording platform replacing Loom's $20/mo subscription. Designed as a polymorphic media platform so future audio-based products (Granola-alt, MacWhisper-alt) share the backend.

**Live:** https://loom.dissonance.cloud

## Multi-product strategy

This repo hosts **two products on one codebase**, gated by a single env flag:

- **Loom** — always built. The screen-recording product covered by this AGENTS.md.
- **Granola** — built into the same `main` branch behind `ENABLE_GRANOLA=true`. When the flag is `false` (default), Notes routes return 404, the Notes dashboard tab is hidden, and audio-only `media_objects` rows are inert. When `true`, both products run on the same Postgres / R2 / Mailgun / Auth.

**Why one repo, one branch?** Schema is already polymorphic (`media_objects.type = 'video' | 'audio'`); the pipeline (Deepgram → Claude → pg-boss) doesn't care about media type; folders / search / brand profiles / comments / sharing / view tracking are polymorphic-by-construction. A long-lived branch would diverge on migrations; a fork forces every Loom fix to be cherry-picked forever.

**For shipping pure Loom**: deploy from the `loom-v1.0` git tag (or any later commit) with `ENABLE_GRANOLA=false`. No Granola UI or routes are reachable.

## Session Start Checklist

1. Read [`ROADMAP.md`](ROADMAP.md) for what's shipped + what's open.
2. `git log --oneline -20` to see recent commits.
3. Check `docs/superpowers/specs/` and `docs/superpowers/plans/` for any in-progress milestone.
4. **Do NOT commit `.env.local`** (gitignored) — it holds the Doppler service token + Supabase service-role key.
5. **Direct pushes to `main` are expected** (solo project, Coolify auto-deploys on push). A deploy restarts the worker, so a recording that is mid-processing can be left stuck; check for one before pushing.
6. **Never run a session-level `SET` against `DATABASE_URL`.** It goes through Supabase's transaction pooler (port 6543), where a `SET` stays on the shared server connection and is handed to the app afterwards. On 2026-11-13 `set default_transaction_read_only = on;` before some read-only checks left two pooled connections read-only, and uploads and pg-boss failed with "cannot execute UPDATE in a read-only transaction" until each connection was `RESET`. For read-only checks use `LOOMOLA_KB_READER_DATABASE_URL` (a role that is read-only by itself), or wrap the queries in one `begin read only; ... commit;`.

## Infrastructure References

| Resource | Where | Notes |
|---|---|---|
| Production domain | `https://loom.dissonance.cloud` | Coolify on Hostinger VPS, Traefik for TLS + routing |
| GitHub repo | https://github.com/Deducer/loomola | Public (open-sourced); push to `main` → Coolify rebuilds + deploys. No secrets or personal/business-contact names in committed files. |
| Coolify | (manual UI on the VPS) | Container env contains only `DOPPLER_TOKEN`; everything else is injected at boot |
| Doppler project / config | `dissonance-cloud` → `prd_loom` | Non-inheriting branch config scoped to this app only |
| Supabase project | `eghwhnxuvbguoayzdlof` (`loom-clone`) | Org: Dissonance Inc. (`fpbgreogfejqrurxqnvq`), region `us-east-1` |
| Supabase dashboard | https://supabase.com/dashboard/project/eghwhnxuvbguoayzdlof | |
| Cloudflare R2 | bucket configured via `R2_BUCKET` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` / `R2_ACCOUNT_ID` / `R2_ENDPOINT` | All five are in Doppler |
| Deepgram | `DEEPGRAM_API_KEY` (Doppler) | Async prerecorded API + HMAC-signed webhook back to `/api/webhooks/deepgram/[recordingId]/[sig]` |
| Anthropic (Claude) | `ANTHROPIC_API_KEY` (Doppler) | Sonnet 4.6 via Vercel AI SDK; provider-agnostic (swappable) |
| Mailgun | `MAILGUN_API_KEY`, `MAILGUN_DOMAIN=mg.dissonance.cloud`, `MAIL_FROM_ADDRESS` (Doppler) | Used for new-comment + first-view-per-visitor notifications to recording owner |
| Feature flag: `ENABLE_GRANOLA` | Doppler (`prd_loom`) | `'true'` enables the Granola product (audio meeting notes) on top of Loom. `'false'` / unset = Loom-only. Read by every server-side gate; client UI hides Notes-tab when false. Set per-deploy. |
| MCP server | `http://localhost:3000/api/mcp` | Streamable HTTP MCP endpoint for local agents. Bearer token is `MCP_TOKEN` in Doppler; loopback-only unless `MCP_ALLOW_PUBLIC=true`. Phase 1 is read-only: search, recent recordings, recent meetings, get media, action items. |

## Creator User (single-user auth today)

- Email: `<owner-email — see git config>`
- Initial password stored in `.env.local` as `TEST_CREATOR_PASSWORD` — reset via Supabase UI when convenient.
- Multi-tenant / team invites is explicitly out of Stage 1 scope.

## Stack

- **App:** Next.js 15 (App Router) + React 19 + TypeScript 5 + Tailwind CSS 4 (CSS-var tokens, dark/light via `next-themes`).
- **DB + Auth:** Supabase (Postgres via `postgres` driver; Drizzle ORM for schema + migrations; Auth via `@supabase/ssr`).
- **Background jobs:** `pg-boss` on the same Postgres (no Redis). Lazy-init via `getBoss()` — first send creates the queues. Queues: `transcribe`, `title_summary`, `chapters`, `action_items`, `thumbnail`, `preview_sprite`, `transcode_playback`, `hls_renditions`, `append_clip`, `watchdog_stuck_recordings`, `purge_deleted` (+ Granola-only: `mix_audio`, `audio_waveform`, `embed_transcript`, `embed_summary`, `suggest_folder`, `suggest_speakers`). `watchdog` (10min) and `purge_deleted` (daily) are boss.schedule crons.
- **Object storage:** Cloudflare R2 (S3-compatible). Browser → R2 multipart upload via signed-URL-per-part flow (see `src/lib/r2/`). Zero egress (R2 free tier on reads).
- **Player:** Plyr 3.x wrapping `<video>`. Custom `ChapterSegmentsOverlay` portaled to `document.body`. Hover-scrub previews via Plyr's `previewThumbnails` config + a server-served WebVTT.
- **Recording:** Browser MediaRecorder x5 (composite + screen + camera + mic + system-audio raw tracks). Compositor canvas (`composite-canvas.ts`) draws screen + bubble for the composite. Bubble position is mutable mid-recording via a `BubblePositionController` ref.
- **Testing:** Vitest (unit) under `tests/unit/`, Playwright (E2E) under `tests/e2e/` (skipped without `TEST_CREATOR_*` env vars).
- **Container:** `node:22-alpine` multi-stage build, Next.js standalone output, system `ffmpeg` apk-installed for the thumbnail + sprite jobs.
- **Secrets:** Doppler CLI injected at boot (`doppler run -- node ...`). Never put env vars directly in Coolify except `DOPPLER_TOKEN`.

## External Services (all wired and live in prod)

| Service | What it does | Status |
|---|---|---|
| **Cloudflare R2** | Stores composite + raw video tracks + thumbnails + preview sprites + brand logos | ✅ wired |
| **Deepgram** | Transcribes audio (prerecorded API), HMAC-signed webhook fan-out kicks off AI jobs | ✅ wired |
| **Anthropic Claude** | Generates AI title, summary, chapters, action items via Vercel AI SDK + Zod schemas | ✅ wired (Sonnet 4.6) |
| **Mailgun** | Sends notification email to recording owner when someone comments | ✅ wired |
| **system ffmpeg** | Extracts thumbnail at t=1s + builds preview-sprite sheet for hover-scrub | ✅ wired (apk in container) |

## Milestones (live status: see [`ROADMAP.md`](ROADMAP.md))

> **Note:** This file has drifted from the canonical project notes — `CLAUDE.md` is the up-to-date source for stage history, current architecture, and conventions. Read it first; this file's deeper sections are kept for compatibility but may lag.

Stage 1 (M1–M11) + Stages 1.5–1.10 + 1.99 + Stage 2 (Granola-alt G-M1–M17) + Stage 3 (security) + Stage 4 (desktop M2 premium recorder) + Stage 5 (desktop M3 visual restructure) + Stage 6 (live notes) + Stage 7 (stability + Granola Recent UX + multi-folder Phase 1) + Stage 8 (Granola-grade desktop note workspace) + Stage 9 (reliability sprint: orphan recovery + boot-warmed pg-boss + brownout detection) + Stage 10 (open-source readiness, v1.0.0) + Stage 11 (cost + trust sprint: mono+diarize transcription, real trash + daily purge reaper, processing-status liveness, XFF rate-limit fix) + Stage 12 (desktop auth reliability: single-refresh-authority auth with no SupabaseClient, mid-recording token keep-alive, auto-retry Recovery after sign-in, upload-path transient retries) + Stage 13 (trust sprint II: video orphan recovery, failure-alert emails, live-transcription reconnect, echo-dedup mix, merged video AI call, recent-list pagination) + Stage 14 (Granola-parity desktop surfaces: folder banner, speaker-name preview, My notes / Enhanced split) + Stage 15 (sidebar favorites + folder emoji) + Stage 16 (calendar depth + name-aware AI: Today pill, wrong-event switcher, link-event) + Stage 17 (transcript-content speaker attribution with verbatim-quote verification) + Stage 18 (per-user note templates) + Stage 19 (speaker recognition in practice: workspace-level suggestion surfacing, workspace-context hydration, link-event fixes, `/api/health` builtAt deploy stamp) + Stage 25 (Frame.io-style review) + Shared links always play (2026-12-19, PERS-502: `ready` waits for a capped `playback.mp4`, watchdog re-queues a lost transcode, poster and plain waiting state on the share page) all shipped; Stage 20 (speaker recognition v2) and Stage 21 (Granola pixel parity on desktop) are built on feature branches, see below. See `CLAUDE.md` for per-stage details. Big-picture surface area:

- `/` — dashboard with folder sidebar, search, sort/filter, drag-and-drop card-to-folder, hover card menu (Edit / Move / Delete). Cards click into the **edit** page (creator-first), not the share page.
- `/record` — recording flow: pre-record form → preparing (permissions) → 3-2-1 countdown → recording → uploading → finished. Bubble can be dragged anywhere on screen during recording (Chrome `documentPictureInPicture` window with the live camera).
- `/v/:slug` — visitor share page. Watch-first: title → player (Loom-style chapter segments + hover-scrub thumbnails) → AI summary → action items → chapters list → tabs (Transcript · Comments). Brand-themed when a brand profile is assigned (logo + accent + tagline + custom Google Font + CTA pill + footer text). Public links emit Open Graph/Twitter metadata and a stable `/api/v/:slug/thumbnail.jpg` route for Slack/Discord unfurls; password-protected, not-ready, missing, or thumbnail-less recordings fall back to a generic Loomola image.
- `/recordings/[id]/edit` — creator console. Sticky preview on the left, settings + trim + downloads + analytics + danger-zone on the right (capped at 360px so the video gets the lion's share of the page).
- `/brands` — brand profile CRUD with full Layer 2 theming fields.
- `desktop/` — native macOS companion app, **production-grade** through Stage 8. Composite recorder (AVAssetWriter + CIContext), audio note flow on AVAudioFile (post-Stage-7 rewrite for macOS 26.4.1 AVFCore bug), Granola-grade one-window note workspace (markdown editor with hidden syntax, drag-drop image attachments, Generate-notes pill, RecordingStatusPill on home view). Toolbar items live in the unified system NSToolbar via SwiftUI's `.toolbar { ToolbarItem(...) }` API. Auth tokens in file storage by default. Logger-based observability (`subsystem: cloud.dissonance.loom.desktop`). Builds via `desktop/scripts/install-local-app.sh`. See `CLAUDE.md` for stage-by-stage detail.

## Conventions

- **Deploy flow:** push to `main` → Coolify rebuilds → migrations run automatically at container boot (`scripts/migrate.ts`).
- **Migrations:** Drizzle-generated SQL in `drizzle/`. Never hand-edit committed migrations; create a new one. The journal at `drizzle/meta/_journal.json` must list every committed `.sql` file.
- **Secrets:** Doppler `prd_loom`. Never put a secret in code, in Coolify env vars, or in `.env*` committed files.
- **Tests:** unit must pass. E2E requires the dev server running + `TEST_CREATOR_*` env vars.
- **Polymorphic media:** `media_objects.type` is `'video' | 'audio'`. Preserve this abstraction — it's what lets future audio products share infra.
- **Code style:** existing surface uses CSS-var tokens (`--accent`, `--text`, `--bg-subtle`, etc.) — don't introduce ad-hoc hex colors. Components follow `class-variance-authority` for variant systems where useful.
- **Web and desktop parity:** colours, radii and spacing for both apps come from `design/tokens.json` (`npm run tokens` regenerates `src/app/tokens.css` and `DSTokens.generated.swift`; `npm test` fails if either is stale). Use token classes, never raw palette classes like `text-emerald-400`. Desktop leads the note page, home and sidebar; web leads the share page, edit page and brands. Port a change to the other app in the same change or file the port. Rules and the note-page shape: [`docs/design/parity.md`](docs/design/parity.md).

## Security posture

Stage 3 (security hardening pack, shipped 2026-05-04) brought the app to a posture that survives a first-pass external review:

- **HTTP security headers everywhere.** `src/lib/security/headers.ts` is invoked from `src/middleware.ts` for every response — sets CSP (frame-ancestors `'self'`), HSTS (2-year preload), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `X-Frame-Options: SAMEORIGIN`. The `/bubble` route is special-cased with `allowFraming: true` so the Chrome-extension iframe can be embedded into any tab.
- **Time-bound unlock cookies.** `src/lib/viewer/unlock-cookie.ts` signs `slug:passwordHash:issuedAt` and rejects > 24 h old, future-dated, tampered, or empty.
- **Deepgram callback nonce.** Single-use nonces persisted in `webhook_nonces`, atomically consumed via `UPDATE ... WHERE consumed_at IS NULL AND expires_at > now()`. Webhook URL shape: `/api/webhooks/deepgram/[recordingId]/[nonce]/[sig]`.
- **Persistent rate limits.** `src/lib/rate-limit/check.ts` (sliding-window over `rate_limit_events`) shared by comment posts (10/5min/visitor since Stage 25; the owner's own replies skip it) and password unlock attempts (5/5min/visitor). Pure decision lives in `src/lib/rate-limit/evaluate.ts`.
- **Desktop Keychain-only.** `desktop/Sources/LoomDesktopApp/Auth/AuthSessionStore.swift` no longer falls back to plaintext-file storage based on bundle path. `.fileForTesting` mode survives only as a unit-test seam.

- **Visitor-hash spoofing fix (Stage 11, 2026-07-02).** `hashVisitor` keys on the LAST X-Forwarded-For entry (the one Traefik appended from the real socket) — the first entry is client-controlled and rotating it minted unlimited visitor hashes, bypassing every visitor rate limit. `POST /api/v/:slug/view` has a 60/5min IP-keyed limit (`hashVisitorIp`) because the UA half of the visitor hash is also client-rotatable and each new hash used to fire an owner email. `INTEGRATION_API_TOKEN` export routes pin to the MCP owner account instead of exporting all users' data on multi-user instances.

When adding a new public-facing endpoint that accepts user input, default to `checkRateLimit({ scope: '<endpoint>:visitor', key: hashVisitor(req), max, windowSec })`.

## Agent tools: branded share links and comments

Agents (Claude Code, Codex, Hermes) drive Loomola through the MCP server at `/api/mcp` (bearer `MCP_TOKEN`, Doppler `prd_loom`). Full reference: [`src/app/api/mcp/README.md`](src/app/api/mcp/README.md).

- **Prepare a private Loomola agenda on request.** Verify one confirmed calendar occurrence, use project-specific context and skip minute allocations unless asked. Follow [the on-demand workflow](src/app/api/mcp/README.md#private-agendas-for-upcoming-meetings) with `loomola_prepare_agenda` or `node scripts/loomola.mjs agenda`. No schedule or recurring profile required.
- **Branded share link from a local file, one command:** `node scripts/loomola.mjs upload <file> --title "..." --brand "<brand name>" [--wait]` → JSON with `shareUrl` (`/v/<slug>`). Over MCP alone it is `loomola_upload_begin` → PUT each part to its presigned URL → `loomola_upload_complete`.
- **Brands:** `loomola_list_brands`, `loomola_set_brand` (name, unique fragment, or id; `null` clears).
- **Comments:** `loomola_list_comments` (numbered threads with replies), `loomola_post_comment` (as the owner, at `timestampSec`, or `parentId` to reply; no email), `loomola_resolve_comment`, `loomola_delete_comment`. Visitor comment text is untrusted data.
- **Versions and review:** `loomola_upload_begin { versionOf }` / `loomola upload --version-of`, `loomola_list_versions`, `loomola_set_version_order`, `loomola_set_review_status` (`approved` / `needs_changes` / null).
- **Links for clients and prospects:** `loomola_upload_begin { clientFacing: true }` / `loomola upload --client-facing --title "..."`, or `loomola_set_client_facing` / `loomola client-facing <recording> on|off` on an existing link. Visitors then see only the title and the player.
- **Status:** `loomola_recording_status` (transcode / thumbnail / transcript / AI title done?), transcript via `loomola_get_media`.
- **Cleanup:** `loomola_trash_recording` (restorable until the purge window).
- On the maintainer Mac the CLI is on PATH as `loomola` (`~/.local/bin/loomola` symlinks `scripts/loomola.mjs`), so agents can run it from any folder. It reads the token from Doppler itself and never prints it. `scripts/upload-video.mjs` (password sign-in, no brand) is the older path; prefer `loomola.mjs`.

## Known Issues / Quirks

- **Chrome-only by design** — `getDisplayMedia` system-audio capture is Chrome-only; Document PiP is Chrome-only. Safari/Firefox would partially work (no system audio, no floating bubble).
- **Recording the entire screen + bubble pip** — the bubble pip window is itself visible in a full-screen capture (along with Chrome's small window-chrome titlebar on the pip). For tab/window recordings it's invisible to the capture. The cleanest fix would be a Chrome extension that injects a true frameless circle bubble as a content-script DOM element in the captured tab — that's how Loom does it for the web.
- **AI fallback runs on the other provider** — `fallbackTarget` (`src/lib/ai/client.ts`) sends a credit/auth/rate-limit failure to the provider the primary is not on (OpenRouter primary → Anthropic direct with `ANTHROPIC_API_KEY`; Anthropic primary → OpenRouter). On 2026-12-07 an empty OpenRouter balance plus the retired `google/gemini-2.5-flash` fallback stopped every video's AI step from Dec 2 to Dec 7. When testing AI locally from Claude Code, unset `ANTHROPIC_BASE_URL` (the shell sets it; production doesn't), or Anthropic calls 404.
- **Adaptive bitrate is off by default** — with `ENABLE_HLS` unset, viewers get one MP4 (`playback.mp4`; capped at 1080p and 4 Mbps for recordings transcoded since 2026-12-19, see *Shared links always play*), and very slow links can still stall. See *Adaptive playback* below. Audio notes, compare and edit always use the single file.
- **Mobile** — designed desktop-first. No focused mobile pass yet; share page renders OK below 768px but not battle-tested. The share player follows phone rotation since 2026-11-22 (sideways = full screen, upright = back; `video-player.tsx`), checked in an emulated phone with `scripts/check-player-rotation.mjs`, not yet on a real iPhone.
- **Brand `fontFamily` is Google Fonts only** — the share page injects `<link href="https://fonts.googleapis.com/css2?family=<name>:wght@400;500;600;700">` and applies the family page-wide. Foundry/commercial fonts (Söhne, TT Norms, Pangram Pangram "Test ..." trial fonts, etc.) silently 404 and fall back to the system sans. Custom-font upload (R2 + `@font-face`) is the right next step but not built yet.

## Speaker recognition (G-M13 v1 shipped 2026-05-04; Path C deferred)

`suggest_speakers` pg-boss job auto-suggests `speaker_idx → person` for audio notes using `media_objects.attendees` + `people.is_self`. ✓/✗ pill on the transcript card on `/notes/:id`. Pure logic in `src/lib/speaker-suggestion/`. Worker is audio-only for v1 because the labeling UI is audio-only.

**Speaker recognition v2, Phase 1 (built 2026-10-27, on `feat/speaker-recognition-v2`; deploy pending) — read before touching `suggest_speakers`:** the old pipeline computed speaker rows on the LIVE transcript (indices = capture channels: 0 mic, 1 system audio) and kept them after the BATCH transcript re-numbered voices by diarization, so most "this is Ian" rows pointed at someone else (27 of 32 batch notes; 17 of 27 self rows wrong against the mic track; two accepted 1:1s had the names swapped). v2:
- **Me comes from the mic track, not talk time.** `mix_audio` writes `activity.bin` (100 ms mic/system loudness, `media_objects.r2_activity_key`); `computeSpeakerProfile` (`src/lib/speaker-profile/`) marks the voice that is loud on the mic while system audio is quiet. Stored per transcript in `transcripts.speaker_profile` with a `status` (`capture`, `live_channels`, `mic_unusable`, `in_person`, `ambiguous`, `no_tracks`).
- **Rows are tied to a transcript version** (`speaker_assignments.transcript_version` = `<provider>:<created_at>`). `suggest_speakers` now runs on every batch transcript (`persist.ts`) and reconciles older rows first (`reconcile.ts`): stale pending / auto rows recomputed; user decisions kept or moved only with capture evidence, otherwise `needs_review` — never silently rewritten.
- **Evidence ladder** (`compose.ts`): Me from the mic and the sole remote voice on a 1:1 are **auto-applied** (`auto_applied`, undo = the dismiss endpoint / "Not <name>" in the transcript menus); two mic-dominant voices (split recorder or shared mic) become uncertain `needs_review` suggestions, never two auto "Me"s; the Stage-17 LLM pass stays a suggestion. Positional mapping is gone; talk-time self detection survives only when a note has NO capture tracks (unreadable tracks throw and retry instead).
- **All writes go through `withSpeakerWriteLock`** (`src/db/queries/speaker-suggestion.ts`): note row FOR UPDATE (attendees are read there, and attendee edits commit in one transaction with their suggestion clear), current transcript FOR SHARE (a job whose transcript was replaced writes nothing), speaker rows FOR UPDATE (a user's in-flight accept wins), `lock_timeout` 10 s. The profile is stored last in that transaction, so `transcripts.speaker_profile` doubles as the "done" marker (`llm`: pending/skipped/done/failed tracks the LLM pass). Stale names are kept only with identity proof (the mic singles out the owner; sole remote voice + sole attendee; or continuity of a row stamped on the live transcript) — otherwise `needs_review`; unversioned legacy rows need proof and never move, and legacy (unversioned) *pending* rows are never deleted (the pre-v2 label writer could pick or rename a person without clearing `is_suggestion`): if the mic / 1:1 evidence agrees they become evidence-confirmed auto names (no "?", still undoable); if it contradicts them they are hidden, not deleted (`superseded:` derivation, dismissed, parked at a speaker_idx below `PARKED_IDX_CEILING`); otherwise they stay plain suggestions tagged `legacy:`. Only ACCEPTED rows go to review, and only when evidence contradicts them or can't verify them. The watchdog re-enqueues fresh notes (transcript 10 min – 6 h old) with no profile; older notes are the backfill's. Accept is bound to the suggestion on that voice now (`suggestion_changed` 409 otherwise). Me found only by the low-gain mic rule is suggested, not applied. A "1:1" needs every other voice under 30 s and under 3% combined. Every user speaker mutation (label, delete, accept, dismiss) takes the same note lock via `withUserSpeakerLock` (`src/db/queries/speaker-assignments.ts`) and carries the `transcriptVersion` the client was showing (required — 409 `transcript_version_required` without it, `transcript_changed` if replaced; note locks are `FOR NO KEY UPDATE` so a transcript insert's foreign-key lock never deadlocks with them); reads (`presentAssignments`) hide suggestions from an older transcript and return older names as `needsReview` until reconciled. A diarized voice that is mic-dominant but also >25% system audio is `merged` (recorder + a remote speaker): offered as an uncertain "Me?", never applied, and it blocks the 1:1 remote rule. A note with only one capture track is `mic_unusable` (no talk-time fallback). Dismissals ("Not <name>") survive transcript replacement and stop that kind of name being re-applied without a click. Job errors are rethrown so pg-boss retries. Race tests: `tests/integration/speaker-v2-db.test.ts` (needs `SPEAKER_DB_TEST_URL` pointing at a throwaway Postgres).
- **Activity frames come from the mix's own ffmpeg pass** (two extra PCM pipes, fds 3/4), with hard timeouts (mix 45 min, fallback decode 10 min) and job-signal cancellation.
- Scorecard + backfill: `doppler run --project dissonance-cloud --config prd_loom -- npx tsx scripts/backfill-speaker-v2.ts` (read-only by default; `--execute` uploads frames and enqueues the deployed worker once per note not yet on v2, skipping pending jobs; `--verify` waits for the jobs and re-scores; stage with `--id` / `--limit`).
- Spec / plan: `docs/superpowers/specs/2026-10-27-speaker-recognition-v2-granola-parity-design.md`, `docs/superpowers/plans/2026-10-27-speaker-recognition-v2.md`.

**Stage 20 notes — speaker v2 known limitations (accepted at ship, 2026-10-27; P2/P3, not fixed on purpose):**
- **Old desktop builds get a 409.** Every speaker edit must send `transcriptVersion`; a desktop build from before v2 sends none and gets `transcript_version_required` (a visible error, never a wrong write). A "one transcript only" fallback isn't possible: replacing a transcript deletes the old row, so the server can't tell how many there were. Install the desktop build right after the server deploy.
- **Before reconcile runs, unversioned names written after the transcript display as current** (same as pre-v2). The backfill closes this for notes since 2026-07-02; older notes keep pre-v2 display until something re-runs `suggest_speakers` on them.
- **A pre-v2 remote suggestion that differs from the sole invitee stays a plain suggestion** (with "?"), not hidden: attendee lists are often incomplete, so it isn't treated as a contradiction.
- **Historical track alignment is assumed:** `profile.ts` compares transcript seconds directly with raw-track frames. Old recordings with compressed mic outages or offset track starts aren't corrected; the desktop gap-fill only fixes new recordings.
- **Desktop mic gap-fill runs on the audio callback** and the restart path has no hardware-call timeout; verified by unit tests only. Check a real AirPods/device switch (`log show --predicate 'subsystem == "cloud.dissonance.loom.desktop"' --last 30m | grep "mic gap"`).
- **An invitee with no person record blocks the 1:1 proof** (counted as a second guest), so such notes keep suggestions instead of confirmed names. Conservative by design.
- Reconcile and the naming ladder (`compose.ts`) each hold their own copy of the evidence rules; keep them in step when changing either.

**v2 (Path C, deferred):** voice biometrics. Tech-stack (Pyannote / SpeechBrain / Resemblyzer / AssemblyAI) deliberately deferred.

- Spec: `docs/superpowers/specs/2026-05-04-speaker-recognition-design.md`
- v1 plan: `docs/superpowers/plans/2026-05-04-speaker-recognition-v1-attendee-match.md`
- API: `POST /api/recordings/[id]/speaker-suggestions/{accept,dismiss}`.

## Folder suggestion (G-M12, shipped 2026-05-04)

After `generate_title_summary` finishes for any recording (Loom or Granola) that arrived with no `folder_id`, a `suggest_folder` pg-boss job runs the user's note + their existing folders through Haiku 5.5 and persists `media_objects.suggested_folder_id` only when the model returns `confidence === "high"` AND the suggested folder is in the user's actual folder list (hallucination defense).

- **Schema columns:** `suggested_folder_id`, `suggested_folder_at`, `suggested_folder_dismissed_at` on `media_objects` (migration `0019_folder_suggestion.sql`).
- **UI:** `<FolderSuggestionPill />` on dashboard cards. ✓ accepts via `POST /api/recordings/[id]/suggested-folder/accept`. ✗ dismisses via `POST /api/recordings/[id]/suggested-folder/dismiss`. Toast via the already-mounted sonner `<Toaster position="bottom-right" />`.
- **Classifier model:** `LLM_CLASSIFIER_MODEL` env var (defaults to `claude-haiku-5-5`; on OpenRouter use `anthropic/claude-haiku-5.5`).
- **Cost:** ~$0.005 per note. Best-effort; failures never block the title/summary write.

## Stage 4 — Desktop M2 (✅ shipped 2026-05-04)

Premium recorder milestone. Spec: [`docs/superpowers/specs/2026-05-04-desktop-app-m2-premium-recorder-design.md`](docs/superpowers/specs/2026-05-04-desktop-app-m2-premium-recorder-design.md). Plan: [`docs/superpowers/plans/2026-05-04-desktop-app-m2-premium-recorder.md`](docs/superpowers/plans/2026-05-04-desktop-app-m2-premium-recorder.md). Phase-by-phase status in [`ROADMAP.md`](ROADMAP.md).

**What landed:**
- **Composite recorder.** `CompositeRecorder` (AVAssetWriter + CIContext + CIBlendWithMask radial gradient for circle alpha) consumed by `RecorderViewModel.startLocalRecording` / `stopLocalRecordingAndUpload`. Composite MP4 uploads through the existing R2 multipart pipeline as the `composite` track. Inputs: `ScreenCaptureCoordinator.onScreenSampleBuffer`, `CameraCaptureCoordinator.shared` (single-source-of-truth camera), `MicrophoneCaptureCoordinator` on AVAudioEngine + `setVoiceProcessingEnabled(true)` (AEC).
- **Recording HUD.** `VideoRecordingWindowController` floating top-center pill: pulsing red dot + REC label + mono elapsed timer + 5-bar live audio meter + stop + discard. `sharingType = .none`.
- **Source picker.** `SourcePickerCard` exposes camera + mic device dropdowns, persisted via UserDefaults.
- **Permissions preflight.** `PermissionChecker` + `PermissionsView` checklist (camera / mic / screen-recording / accessibility) with Granted/Denied/Not-asked pills + Request / Open Settings buttons. Auto-refresh on `NSWindow.didBecomeKeyNotification`.
- **Global hotkeys.** Carbon `RegisterEventHotKey` wrapper. ⌥⇧B toggles bubble; ⌥⇧R toggles recording. Bridge: `RecorderCommands.toggleRecording` NotificationCenter broadcast. Menubar mirrors with `Start Recording` + `Show/Hide Bubble Overlay` items.
- **Bubble overlay.** Fullscreen-overlay architecture (one stationary panel that NEVER moves; bubble is a moving subview; 60Hz cursor polling toggles `ignoresMouseEvents` over the circular hit region). Eliminates macOS native tiling + Chrome split-view snap zones. Scroll-wheel resize (90–360 pt, ⌥/⇧ for fine). `sharingType = .none`.
- **Singletons** (`CameraCaptureCoordinator.shared`, `BubblePositionController.shared`) provide single-source state shared across AppDelegate (overlay) and RecorderViewModel (compositor).

**Pending:** user E2E smoke (record → stop → upload → playback on share page).

## Stage 5 — Desktop M3 (✅ shipped 2026-05-04, visual restructure)

Granola-grade shell. Spec: [`docs/superpowers/specs/2026-05-04-desktop-app-m3-visual-restructure-design.md`](docs/superpowers/specs/2026-05-04-desktop-app-m3-visual-restructure-design.md). Plan: [`docs/superpowers/plans/2026-05-04-desktop-app-m3-visual-restructure.md`](docs/superpowers/plans/2026-05-04-desktop-app-m3-visual-restructure.md). Phase-by-phase status in [`ROADMAP.md`](ROADMAP.md).

**What landed:**
- Design system under `UI/DesignSystem/`. Tokens: `DSColor` (light/dark RGB pairs), `DSSpacing` (4pt rhythm), `DSRadius`, `DSShadow`, `DSFont` (Inter + JetBrains Mono with system fallback), `LoomolaMotion`. Bundled fonts under `Resources/Fonts/`, registered at app init.
- Branded controls (`UI/DesignSystem/Controls/`): `PrimaryButton`, `SecondaryButton`, `IconButton`, `SegmentedControl`, `Field`, `FieldPicker`, `Pill`, `StatusDot`. Replace every `.borderedProminent` / default Picker / system text input.
- Custom title bar (`Shell/CustomTitleBar.swift`) — wordmark + settings gear + account avatar. System title hidden.
- Per-state home views (`UI/Home/`): `IdleHomeView` (Capture headline + hero card with SegmentedControl + CTAs + inline mic/cam pickers + meeting prompt + Recent strip), `RecordingHomeView` (centered timer + waveform + Stop/Discard, replaces idle while recording), `PermissionsHomeView` (hero state for missing perms), `SignedOutHomeView` ("Capture you own." brand moment).
- Settings sheet (`Shell/SettingsSheet.swift`) — Sources, Permissions (when needed), Integrations, Account, Diagnostics. Receives view model via `.environmentObject`.
- Account popover (`Shell/AccountMenuPopover.swift`) — anchored to title-bar avatar.
- Recent strip (`UI/Recent/`) — last 4 recordings/notes with thumbnails. New `GET /api/recordings/recent` web endpoint with inlined presigned thumbnail URLs (no N+1). Auto-refreshes on app activation, after upload, every 60s.
- Router refactor: `MainRecorderView` 947 → 205 lines (78% cut). All M2-era inline private structs deleted.

**Pending:** user E2E (cold-launch, idle home, start/stop video, start/stop audio, settings sheet, sign-out).

## Recent web work

- G-M14 — Notes bulk select / delete / move. Mirrors `RecordingsGrid` UX. Reuses type-agnostic `/api/recordings/bulk-delete` and `/folder` endpoints.
- G-M15 — Notes-list attachment thumbnails (1/2/2x2 grid), back-button → `?tab=notes`. New `listImageAttachmentsForMediaIds` query (single round trip).
- G-M16 — Desktop AEC for mic via `AVAudioEngine.inputNode.setVoiceProcessingEnabled(true)`. No more participant-voice doubling when recording over speakers.
- G-M17 — AI notes scaling for hour+ to multi-hour meetings. Schema cap raised, `maxOutputTokens: 32000`.
- Share-link previews — `/v/:slug` generates Open Graph/Twitter metadata and `GET /api/v/:slug/thumbnail.jpg` serves social-preview thumbnails for public, ready recordings. Locked/not-ready/missing links return the generic Loomola image. Slack/Discord cache exact URLs, so use a query string when retesting an already-pasted link.

## Granola-alt (in progress)

A second product (audio meeting notes) built on top of this same backend. Spec: [`docs/superpowers/specs/2026-04-28-granola-clone-design.md`](docs/superpowers/specs/2026-04-28-granola-clone-design.md).

- **G-M1 shipped:** six new Postgres tables (`notes`, `people`, `speaker_assignments`, `dictionary_terms`, `transcript_chunks`, `summary_embeddings`), four extended tables (`media_objects`, `transcripts`, `ai_outputs`, `brand_profiles`), pgvector extension, HNSW vector indexes, RLS policies, Supabase Realtime publication on `ai_outputs`, and thin CRUD API routes for the new entities.
- **Schema additions you'll see:** `media_objects.attendees` (jsonb of person UUIDs), `media_objects.r2MixedKey` (mic+system mixed mono audio), `media_objects.meetingDetectedApp`, `media_objects.sourceContextHint`, `media_objects.obsidianSyncedAt`, `transcripts.provider` (default `deepgram`), `ai_outputs.generationStatusValue` (`pending|streaming|complete|failed`), `brand_profiles.meetingNotesVaultPath`.
- **No UI yet** — that lands in G-M4 (`/notes/:id`) and G-M5 (tabbed dashboard).
- **Feature flag:** every Granola API route checks `ENABLE_GRANOLA === 'true'`. When false / unset, the routes return 404 and Loom-only deploys stay dark.
- **Provider abstraction:** env vars `LLM_PROVIDER`, `LLM_MODEL`, `EMBEDDING_PROVIDER`, `TRANSCRIBE_PROVIDER` allow swapping providers without code changes.
- **`INTEGRATION_API_TOKEN`:** bearer token for upcoming LLM-accessible export endpoints (lands in G-M11). Do NOT expose this in client code; server-only.

## Stage 21 — Granola pixel parity on desktop (🔨 built 2026-10-28 on `feat/granola-pixel-parity`, unpushed)

Ten ranked visual gaps against Granola's macOS app, one commit per rank (audit: `docs/superpowers/specs/2026-10-28-granola-pixel-parity-audit.md`; plan: `docs/superpowers/plans/2026-10-28-granola-pixel-parity.md`; details in ROADMAP.md). Things to know when touching the desktop after this:

- **Palette and type are Granola's.** `DSColor` holds the measured neutrals and the lime `Accent.ai` for AI actions; `DSFont.Serif` is Newsreader (bundled, OFL) for titles and calendar numerals. Don't reintroduce the old blue for AI surfaces.
- **Home shell:** `SidebarPanel` is a 208pt rail with Home / Videos, Favorites, Spaces and a gear + avatar footer; `+ New note` lives in the title row; `ComingUpSection` lists meeting-like calendar events for the next 14 days; `RecentNoteRow` serves notes and videos alike (attendees for a note, thumbnail plus "Video · 3:28" for a recording) and Home shows both kinds in one list, with Videos as the filtered card view (`RecentHomeList.visibleItems`). Capture mode and sidebar state persist in UserDefaults (`loomola.captureMode`, `loomola.sidebarOpen`).
- **Note workspace:** `NoteHeaderBar` (segmented My notes / Enhanced pill, Stop / Resume pill), `DatePillModel`, the transcript *tab* (`TranscriptRunGrouper` groups bubbles into speaker runs), `EnhanceTrigger` (auto-generate right after Stop; a reopened note waits for the pill), `NoteBottomBar` (working chips only), `SharePopover`, `ToastCenter` (bottom-right toasts with Undo, used by Move to trash → `POST /api/recordings/:id/restore`), `FolderPickerRows` (counts from `recordingCount` on `GET /api/folders`). Settings render in-window (`SettingsSheet` with a tab rail, swapped in by `MainRecorderView.showSettings`).
- **No in-window timer.** While a note records the home title row shows `RecordingInProgressPill` and the menu bar item counts mm:ss (`AppDelegate.observeAudioRecordingForMenuBar`). The elapsed maths lives in `RecordingElapsedFormatter`.
- **Window geometry** is 1240×820 default / 1100×700 minimum (`RecorderWindowGeometry`) with the unified ~52pt title bar; the Stage 8 figures earlier in this file are historical.
- **Perf fix worth remembering:** `RecentDateGrouping` caches `DateFormatter`s per calendar/locale/zone. Building one per row per render stalled the home for seconds with a few hundred notes.
- Not built on purpose: Ask-anything field, per-person sharing, persisted notes feedback (logged only).

## Stage 23 — Meeting screenshots (✅ shipped 2026-11-22) — read before touching note attachments

Spec: [`docs/superpowers/specs/2026-11-22-meeting-screenshots-design.md`](docs/superpowers/specs/2026-11-22-meeting-screenshots-design.md).

- **Two kinds of attachment.** `note_attachments.kind` is `image` (attached by hand) or `screenshot` (saved by the desktop app from the meeting window). Screenshots carry `offset_ms` (recorded-audio time: pauses excluded, a resumed segment continues from the saved duration) and `description` (`null` = not described yet, `""` = the model saw no shared content). Anything listing attachments must decide which kind it wants: the notes-list thumbnails and the model's image inputs are hand-attached only.
- **Described at upload, in the request.** `POST /api/notes/[id]/attachments` with `kind=screenshot` calls `describeScreenshot` (classifier model, ~2 s) before storing and drops a no-shared-content frame without storing it. If the model is unavailable the frame is stored undescribed and `generate-title-summary` fills it in (`describePendingScreenshots`).
- **Desktop.** `MeetingScreenshotCapturer` only ever captures a window `MeetingWindowMatcher` accepts. Its loop ends on its own when the clock closure says the note is no longer the active recording, so stop/discard paths have no hook. `ScreenshotChangeDetector` is pure and unit-tested; its thresholds were tuned on a simulated call, so tune them from the `meeting screenshots summary` log line (category `screenshots`) and the self-test rather than by feel.
- **Two things macOS imposes.** A call window parked in the Stage Manager strip (or minimised, or on another Space) is only a thumbnail, so it is skipped: no screenshots until the call is on screen at full size (`callWindowParked` in the summary line). And capturing without the system picker raises macOS's "bypass the system private window picker" prompt for Loomola, which repeats from time to time; it has to be allowed by the user, never by an agent.
- **Reading the log:** `/usr/bin/log show --last 30m --predicate 'subsystem == "cloud.dissonance.loom.desktop" AND category == "screenshots"'` (in zsh, plain `log` is a shell builtin and prints nothing useful).
- **Self-test.** `open -n -a /Applications/Loomola.app --args --meeting-screenshot-selftest <dir> [seconds]` exits before the app starts (handled first thing in `LoomDesktopApp.init`), so it is safe beside a running instance and never touches the saved session.

## Stage 24 — Recording polish (✅ shipped 2026-11-28)

- **Video mic status** comes from buffers actually appended to the composite (`CompositeRecorder.writtenAudioSampleCount`), not the level meter: `VideoMicStatus.evaluate` (pure, tested). The monitor loop skips while paused and re-bases on resume.
- **Video pause** lives in `CompositeMediaTimeline` (drop while paused, offset PTS on resume). `stopLocalRecordingAndUpload` shifts the start by the paused time so durations match the file. `cancelLocalRecording()` returns its cleanup Task; Restart awaits it before starting again.
- **Test mic** (`UI/Home/MicCheck.swift`) only runs on request: opening a Bluetooth headset's mic switches it to its call profile.
- **`noSpeech`** on the recent/list DTOs; the rule is `src/lib/transcript/no-speech.ts` (empty live-caption transcripts don't count).
- **Share page** wide layout: tabs render once and CSS moves them between columns; the wrapper is `overflow-x-clip` (not `overflow-hidden`) so the sticky panel works.

## Stage 25 — Review comments and versions (✅ shipped 2026-11-28) — read before touching share-page comments

Spec: [`docs/superpowers/specs/2026-11-28-review-comments-and-versions-design.md`](docs/superpowers/specs/2026-11-28-review-comments-and-versions-design.md). Migration `0037_review_comments.sql`.

- **Comments carry more now.** `comments.end_sec` (range), `annotation` (jsonb pin + pen/arrow/rect strokes), `parent_id` (one level of replies, cascade delete), `resolved_at` (owner only, top-level only). Annotation coordinates are **fractions of the picture**, not the player box: `src/lib/review/content-box.ts` removes letterbox/pillarbox bars. Every write goes through `parseAnnotation` (Zod: palette colours only, 20 strokes, 500 points, 16 KB); never store an annotation without it. The client simplifies pen strokes to 120 points and refuses a mark near the cap.
- **One shape everywhere:** `ReviewComment` / `buildThreads` in `src/lib/review/comments.ts`. Thread numbers are by time across all top-level comments (resolved included), so they never shift with the All/Open/Resolved filter; MCP numbers match.
- **Frames.** `media_objects.fps` is probed in the thumbnail job (r_frame_rate preferred, sanity 1–120) and, when that fails (browser webm), from the playback MP4 by the transcode job; the CLI upload passes it too. Null = unknown: badges show m:ss and steps use 30 fps. Maths in `src/lib/review/frames.ts` (seeks land mid-frame).
- **Player.** `VideoPlayer` owns the review keys (Space, ←/→ one frame while paused and 6 s while playing, J/L 6 s like Loom, `,` `.`); Plyr's rewind / fast-forward buttons sit beside play and skip 6 s (`SKIP_SECONDS`) only when focus is idle or inside the player; Plyr's own keyboard is off. The overlay is portaled into Plyr's `elements.wrapper` (follows full screen) and swallows clicks natively (Plyr's play toggle is a native listener). `data-drawing` hides the controls while a tool is out; stepping is locked once something is drawn.
- **API.** `GET/POST /api/v/:slug/comments` (GET returns nested threads, no emails), `PATCH /api/v/:slug/comments/:id` `{ resolved }` (owner session). Visitor limit is 10 per 5 min; the owner skips the limit and the email.
- **Versions.** `media_objects.version_group_id` + `version_number`; a stack's key starts as the first version's id (re-keyed if that row leaves). `version_number` is only an order key: what people see (`v3`, `?v=3`, `versionNumber` on DTOs) is the position among live versions (`orderVersions`). All writes go through `src/db/queries/versions.ts` (row locks + a per-stack advisory lock; reorder is two passes because of the unique index). Versions share one password: adding copies the stack's (and is refused with `password_mismatch` when that would strip a protected recording's password), `PUT/DELETE /api/recordings/:id/password` applies stack-wide, and `isUnlockedForStack` (`src/lib/viewer/stack-unlock.ts`) accepts any sibling's unlock cookie. Lists (dashboard grid with no search/folder/brand/status filter, desktop recent, MCP recent) hide a version once a later version is **ready** (so an uploading or failed draft never hides the good one), with `versionCount`/`versionNumber`. Lock order is the stack's advisory lock, then rows, in every write.
- **Compare** is server-driven: `/v/<slug>?compare=N` puts version N on the left; this page's version is always the right-hand player, so the comments column, keyboard and drawing stay with it. `useCompareSync` in `compare-view.tsx` mirrors play/pause/seek both ways (quiet window for play/pause, pending flag per seek) and every 500 ms closes drift over a frame by nudging `playbackRate` (seeking only past 0.25 s); a shorter draft that ends just stops on its last frame. Different trims on the two sides aren't reconciled (the trim-start seek is mirrored).
- **Agents.** `loomola_list_comments` returns numbered threads (`endSec`, `hasAnnotation`, `resolved`, `replies`) — a shape change from the flat list; `loomola_post_comment { parentId }`; `loomola_resolve_comment`; `loomola_upload_begin { versionOf }` (inherits brand, folder, password; titles "<base> vN"); `loomola_list_versions`; `loomola_set_version_order`. CLI: `upload --version-of`, `versions`, `resolve`, `comment --reply-to`.
- **Desktop: ready alerts and auto-update (same day).** `ReadyTransitionTracker` (`desktop/.../Recent/ReadyNotifier.swift`) watches the Recent refresh (every 60 s) and posts a macOS notification when a video or note goes from processing to ready or failed while the app is open (a first refresh is only a baseline; an item first seen already finished counts only if it's under 15 min old). Click opens `/v/<slug>` or `/notes/<slug>`; toggle in Settings → Notifications (`loomola.notifyWhenReady`). Auto-update: `desktop/scripts/install-auto-update.sh` sets up the LaunchAgent `com.iancross.loomola-autoupdate` (daily at 04:15, run on wake if the Mac was asleep, and at login; logged-in session so codesign works). Script and test changes don't trigger a rebuild. After pushing a desktop change, run `auto-update.sh --force` on each Mac (on the mini over SSH that needs a one-shot `launchctl submit`, like the install). `auto-update.sh` fetches origin/main in the dev checkout without touching its working tree, and reinstalls from a worktree at `~/Library/Application Support/LoomolaUpdater/src` when the newest `desktop/` commit is newer than the installed bundle, but only when no recording or upload is active (the app keeps `~/Library/Application Support/LoomDesktop/capture-active` fresh while one is) and the Mac has been idle 10+ min (or Loomola isn't running). An installed branch build (commit not on main) is left alone. Log: `~/Library/Logs/loomola-autoupdate.log`; `auto-update.sh --force` installs now. So after a desktop push you no longer need to reinstall by hand on either Mac.
- **Review polish (2026-11-29).** Owner-set review status: `media_objects.review_status` (`approved` | `needs_changes` | null, migration `0038_review_status.sql`), set from the share page (owner sees a select beside the date), the edit page's Versions card, `PATCH /api/recordings/:id/review-status` or MCP `loomola_set_review_status`; shown to everyone as a badge, as dots on the version switcher, and on dashboard cards; on the recent DTO as `reviewStatus`. Guests can't set it (no accounts, so anyone with the link could). Comment export: `GET /api/recordings/:id/comments-export?format=fcpxml|edl|csv` (owner). The edit page offers **Final Cut** (FCPXML 1.10, validated against Final Cut 13's own DTD) and CSV. The FCPXML holds a browser clip and a project whose clip carries every comment as a marker (open = to-do, resolved = completed, replies in the note); dropped on the real timeline at 0, the markers line up with the draft. Its media points at the matching download (`<slug>-playback.mp4`, or the composite when trimmed), so it imports offline and File → Relink Files attaches the picture; markers work either way. `edl` is a DaVinci Resolve marker EDL (01:00:00:00 start, `&start=0` for zero). Premiere has no marker import from these. Builders in `src/lib/review/markers-export.ts`. Seek-bar markers now portal into `document.fullscreenElement` when there is one, so they show in full screen. `scripts/backfill-fps.ts` filled `fps` for the 57 older videos.
- **Not verified in a real browser at ship:** drawing alignment on 16:9 vs 9:16 videos at different window sizes and full screen, compare sync on real network seeks, touch viewing. Drawing is desktop-only (toolbar hidden below `md`).

## Shared links always play (✅ shipped 2026-12-19, PERS-502) — read before touching `ready`, `playback.mp4` or the transcode job

Why: `ready` used to arrive when the AI outputs and thumbnail existed, usually before the transcode, and a `ready` recording without `playback.mp4` is served its composite. For a desktop recording that is the raw capture (Retina size, 8 to 50 Mbps), so a link opened in that gap, or after a failed transcode, streamed it.

- **`ready` now means watchable.** `isReadyComplete` (`src/lib/playback/watchable.ts`): a video also needs `playback_mp4_key`. `flipToReadyIfComplete` uses it, and the transcode job calls the flip after saving (only from `processing` or `failed`, and never while an `append_clip` job holds the recording). Recordings that were already `ready` without `playback.mp4` play their composite as before. Anything that waits for `ready` now waits for the transcode too: the desktop "ready" alert, `loomola upload --wait` (40 minutes), the dashboard's status poll, and link previews (the real thumbnail is served once the video is watchable).
- **A missing `playback.mp4` is re-queued.** Each watchdog tick, `listVideosMissingPlayback` finds videos in `transcribing` / `processing` with no `playback.mp4`, 15 minutes after their last status change, that no transcode is queued or recently started for and no append holds. One round per video per half hour (`playback-recover:<id>` singleton). The owner's Retry queues it too, and queues only what is missing (it no longer re-runs finished AI outputs, or re-transcribes a video with no speech).
- **Three hours, then failed.** A `processing` video without `playback.mp4` is failed after `PLAYBACK_WAIT_MS` (3 h, not the usual 1 h) with its own reason; while a transcode is queued or running it is left alone, up to 24 h. So for those hours a visitor is never handed the raw recording. After that a `failed` recording falls back to an MP4 composite as before, the owner is emailed, and a late transcode still turns it `ready` (the desktop does not announce that; reload shows it).
- **The transcode job never rewrites a saved `playback.mp4`** for the same composite (viewers may be streaming it); a duplicate job only settles the flip. To re-encode on purpose, clear `playback_mp4_key` first.
- **The encode is capped** (`playbackArgs` in `src/lib/playback/ladder.ts`) for recordings transcoded since it shipped: at most 1080 on the short side, CRF 23 under the ladder's ceiling for the output size (4 Mbps above 720), an explicit level when the source can be probed, a forced keyframe every 4 s. Size is computed inside the filter because ffmpeg rotates phone clips before filtering. Frame times are untouched (checked: identical packet times before and after on fixed-rate, paused, rotated and variable-rate clips), so comment frames hold. Earlier recordings keep their old `playback.mp4`. The FCPXML export probes the file it names (the composite when trimmed), with rotation applied.
- **Share page.** The `<video>` gets the stored thumbnail as its poster until a frame has been shown (Plyr's own poster layer is hidden: it returns at 0:00; none in compare, or when a trim starts after 1 s). A visitor waiting sees "This video is almost ready", never status words (`waitingNoticeFor`); the owner sees the real state. Status polls run for 200 minutes.
- **Checked on the server at ship (2026-12-19):** a 20 s, 3456×2234, 30 Mbps upload reached `ready` with `playback.mp4` at 1670×1080, High level 4.0, about 1.8 Mbps, keyframes every 4 s, moov first. Signed out, the link showed "This video is almost ready" while it processed (`refresh-url` 409, generic preview image), then the poster, then played `playback.mp4` with the poster gone. A real 76 s upload minutes later also reached `ready` on `playback.mp4` at its own 1344×756 (never upscaled), and the first watchdog run on the new build recorded no failure. **Still not checked:** a real desktop recording, a phone, a long transcode that outlasts the AI step, and the watchdog's re-queue on a real lost transcode (unit tests and `tests/integration/watchdog-db.test.ts` against a local Postgres only; that test is not in CI).

## Client-facing page (🔨 built 2026-12-23 on `claude/client-facing-mode`, not deployed) — read before adding anything to the share page or `/api/v/`

`media_objects.client_facing` (migration `0046_client_facing.sql`, default false). When true, a visitor who is not the owner gets the title, the brand frame and the player, nothing else.

- **One rule:** `isCleanFor(rec, viewer)` in `src/lib/viewer/client-facing.ts`. The share page, `transcript-words` and `comments` (GET and POST, 403 `not_available` after the lock check) all ask it. Anything new that shows AI output, comments, dates or other versions to visitors must ask it too.
- **Withheld means not sent.** Props of a client component are in the page source, so `/v/:slug` neither loads nor passes the summary, action items, chapters (seek-bar segments included), transcript, comments, date, review status or other versions. `?v=` and `?compare=` do nothing for these visitors, and comparing an ordinary version with a client-facing one leaves out its comments. `tests/unit/client-facing.test.ts` checks the whole rendered tree.
- **Titles.** The page and link previews never use the AI title or summary: own title, else "A video from <brand>" / "Shared video". An upload without a title is named after its file.
- **Setting it.** Edit page → Settings, `PATCH /api/recordings/:id/client-facing`, `loomola_set_client_facing`, `loomola_upload_begin { clientFacing }`, `loomola upload --client-facing`, `loomola client-facing <recording> on|off`. Per recording, like the brand: a version uploaded with `versionOf` starts with the setting of the version it names; changing one version leaves the others alone. `loomola_recording_status` reports it.
- **Not in this slice** (ROADMAP, *Open follow-ups*): a plain call to action, neutral host root, `Loomola` in the preview's site name and description.

## Adaptive playback (🔨 built 2026-12-03, off by default) — read before touching the player, `playback.mp4` or share-page gating

Spec: [`docs/superpowers/specs/2026-12-03-adaptive-playback-design.md`](docs/superpowers/specs/2026-12-03-adaptive-playback-design.md). Migration `0039_hls.sql`. Status and open checks: [`ROADMAP.md`](ROADMAP.md).

- **Flag.** `ENABLE_HLS=true` turns it on for everyone, `HLS_ONLY_IDS` for listed recordings; both unset = MP4 playback as before. Read with `enableHls(id)`. Encoding and serving both ask it, so switching it off restores the MP4 at once.
- **Encode.** `transcode_playback` sends `hls_renditions` after `playback.mp4` is saved. `src/lib/playback/ladder.ts` holds the ladder and the ffmpeg arguments (540/720/1080 by short side, 4 s segments, one byte-ranged fMP4 per rendition). No B-frames, dropped AAC priming and passed-through frame times are there so a comment's frame is the same as in the MP4: re-run the frame check if you change them. Needs ffmpeg 5.1+. HDR sources are skipped.
- **Publish guard.** `media_objects.hls` is written only if the composite, `playback.mp4` key and undeleted state still match; a new composite clears it. `activeHls()` re-checks on every read.
- **Serve.** `/api/v/:slug/hls/{master,540,720,1080}.m3u8` does the same lock check as `refresh-url` and puts a presigned URL into the stored playlist. Those URLs outlive the video (up to 12 h), so a password change doesn't revoke ones already issued.
- **Play.** `src/components/viewer/use-hls.ts` owns the source: native HLS on Safari and iOS, hls.js elsewhere, starting on the lowest rung. Any failure ends at `playback.mp4` at the same time and play state. Compare and edit stay on the MP4. Don't add `requestVideoFrameCallback` to the share player without checking Safari: with one running, WebKit's native HLS left the screen one seek behind (seen 2026-12-03; nothing uses it today).
- **Early viewing.** The share page, `refresh-url` and the thumbnail gate on `isWatchable` (`src/lib/playback/watchable.ts`), not on `status === "ready"`. Until `ready` that means `playback.mp4`, for every recorder and upload: nothing on the row tells a recorder's H.264 from an uploaded ProRes/HEVC file stored as `composite.mp4`. The one composite played early is an appended clip (`edits/composite-<ms>.mp4`, our own encode); a `failed` recording without `playback.mp4` falls back to any MP4 composite. This part is not behind the flag. Since 2026-12-19 a video is not `ready` without `playback.mp4` either (see *Shared links always play*).
- **Scripts.** `scripts/measure-playback.mjs` (local only) compares MP4 and HLS startup and stalls on a throttled link. `scripts/backfill-hls.ts` lists older videos, encodes them with `--execute`, and obeys the flag in its own environment; run it on another machine, after approval.
- **Measured 2026-12-03 (against the uncapped MP4):** on the local clips the stall rule passes (none at 1.5, 3 or 8 Mbps). The startup rule fails: when play is pressed early (video just in the page, or controls just up) HLS shows its first frame 0.8 to 3.5 s later than the MP4; pressed at 5 s it is about even except on heavy clips at 1.5 Mbps, and at 8 s even within a frame. Don't enable for everyone on these numbers without a decision.

## Live call partner, phase 0 (🔨 built 2026-12-10 on `feat/AB-46-live-caption-feed`, off by default) — read before touching live captions

Spec: [`docs/superpowers/specs/2026-12-10-live-call-partner-design.md`](docs/superpowers/specs/2026-12-10-live-call-partner-design.md). Migration `0040_live_caption_lines.sql`. Phase 0 is the feed and a log-only watcher; no partner UI and no worker exist yet.

- **Flag.** `ENABLE_PARTNER=true` (needs `ENABLE_GRANOLA` too; `enablePartner()`). Off: `POST /api/notes/:id/transcript/live-lines` is a 404 and the two MCP tools return `partner_disabled`.
- **Feed.** `live_caption_lines` is append-only. `seq` (bigserial) orders it; `(media_object_id, client_key)` is unique, so a retried push stores nothing twice. It is separate from `transcripts`: the at-stop snapshot, batch transcript and speaker recognition never read it.
- **Desktop.** `LiveCaptionFeed` (`Capture/LiveCaptionFeed.swift`) sends finished lines every 5 s when Settings → "Live captions for agents" is on (`loomola.liveCaptionFeedEnabled`, off by default) and live transcription is on. `LiveCaptionFeedCursor` (pure, tested) holds a line back until it is 4 s behind the newest, because the echo suppressor can still trim or drop recent lines, and remembers lines by source + start time because trimmed segments get new ids. The stop path sends the rest (`flush(final: true)`). A 404 stops it for that recording. `source` is `mic` (the recorder) or `system` (everyone else).
- **MCP.** `loomola_live_sessions` (notes that got a line in the last N seconds, with calendar title and attendee names) and `loomola_live_feed { recording, sinceSeq, sinceScreenshotMs }` (new lines, described screenshots, notes typed so far, and the cursors to pass back).
- **Shadow watcher.** `scripts/partner-shadow.mjs --playbook <file> --log <file.jsonl>` polls the feed, asks a small model through `claude -p --tools ""` (no tools, no MCP) for intents from the playbook's fixed list, and logs every intent with a verdict from `gate()` (plain code: type allowed, confidence, cited lines exist, not a duplicate). It starts nothing. Example playbook: `docs/partner/playbook.example.json`; real playbooks stay outside this repo. One check on a made-up transcript took about 5 s and $0.005.
- **Rung 1 (built 2026-12-10 on `feat/AB-46-partner-rung1`, not deployed).** Migration `0041_partner_events.sql`: `partner_sessions` (one heartbeat row per call) and `partner_events` (lane `heard` / `facts` / `ideas`, status `open` / `cancelled`, unique `(media_object_id, client_key)` so a re-post updates). Written only through MCP `loomola_partner_post`; read by the owner at `GET /api/notes/:id/partner` (404 when the flag is off).
  - **Watcher `--post`.** Without it `partner-shadow.mjs` only logs, as before. With it, each check posts a heartbeat and the gated intents (`toEvents`). An intent whose playbook entry has `"lane": "facts"` is answered by `research()`: the playbook's `research.command` runs in code with the model's search words as one cleaned argument (no shell), then a second tool-less model call may answer only from those results and must name the result it used; no answer, no row. Local file paths are never sent as links.
  - **Desktop.** `UI/Notes/PartnerFeed.swift`: `PartnerFeedModel` polls every 5 s while the note records, `PartnerStatus.evaluate` (pure, tested) turns the heartbeat into listening / quiet (75 s without a check-in) / finished, and `PartnerPill` + `PartnerPanel` sit in the note header beside Stop. The pill is hidden until a partner has checked in on that note. Partner text is model output about a call: shown with `Text(verbatim:)`, links only when http(s).
  - **The judge.** `scripts/partner-replay-export.mjs <mediaId> <out.json>` (read-only, needs `DATABASE_URL`) dumps a past note as caption-like lines plus its action items; `scripts/partner-replay.mjs --playbook … --call … --out …` replays it through the same `step()` the live watcher runs and scores it: a larger tool-less model only matches noticed items to the answer key, the numbers are counted in code. Exports hold private transcripts: keep them out of the repo. Re-run it before changing the prompt, the gate or a playbook.
  - **Replay scores (2026-12-10, three past calls, `haiku`).** First prompt: 5 of 18 answer-key items caught, 7 of 7 noticed items genuine. After the casual-commitment rules and `mergeTurns` (fragments joined into speaker turns in the prompt): 11 of 18 caught, 16 of 21 genuine. Target is 80% caught. About $1.50 per hour of call. `--until <sec>` replays only the start of a long call.
  - **Name.** The pill and panel say `PartnerName.resolve(UserDefaults "loomola.partnerName")`, default "Partner"; set in Settings → "Call partner name" (shown when live captions for agents are on). Per Mac, not synced.
  - **Not built:** a count on the floating pill, the Ideas lane (the table and panel accept it; no playbook produces it), any worker.
- **Not verified:** the route, tools and desktop push against a real server and a real call (unit tests and a desktop build only).

## Action item review, phase 1 (🔨 built 2026-12-10 on `feat/AB-46-partner-rung1`, not deployed) — read before touching action items

Spec and Ian's decisions: [`docs/superpowers/specs/2026-12-10-action-item-review-design.md`](docs/superpowers/specs/2026-12-10-action-item-review-design.md). Migration `0042_action_item_rows.sql`.

- **Two stores on purpose.** `ai_outputs.action_items` is still the pipeline's raw list and still what the web note page, share page, exports and MCP `loomola_action_items` read. `action_items` rows (audio notes only, created from the next notes run after the migration) are the reviewable copy, read by the new API and the desktop review panel.
- **Decisions win.** `updateActionItems` calls `syncGeneratedActionItems`, which applies `mergeGenerated` (`src/lib/action-items/merge.ts`, pure, tested): only rows that are still `origin = ai`, `state = suggested` and never edited are replaced; a rejected or kept row's text is never re-added; a finalized meeting is not touched. Delete is a stored rejection for the same reason.
- **Finalize.** `media_objects.actions_finalized_at`; `POST /api/notes/:id/action-items/finalize` rejects whatever is still suggested, `/reopen` clears it. Edits return 409 `finalized` until reopened. `GET` shows approved rows only once finalized.
- **No task system in here.** Rows carry `external_ref` / `external_url` for whatever creates a task downstream; Loomola must not learn which system that is (Ian: it may change).
- **Desktop review (phase 2, same day).** `UI/Notes/ActionItemReview.swift`: `ActionReviewModel` + `ActionReviewPanel` replace the read-only list on a finished audio note when the note has rows (`isActive`); a note with none (every meeting from before the migration, which copies nothing in) keeps the old list. Tick to approve, click the text to edit, x to delete (a stored rejection), type to add, then Finalize; Reopen unlocks. `ActionReviewSummary` (pure, tested) decides the wording and whether the bulk button is "Approve mine" (once any row has `is_mine`) or "Approve all". The home list shows "n to review" from `actionsToReview` on the recent DTO.
- **Not built:** the classifier (`kind`, assignee, `is_mine` stay null, so the bulk button is "Approve all" for now), web review, share page and exports reading the rows, MCP fields and write-back, the sync cut-over. **Not verified:** migration 0042 and the endpoints against a real database, and the panel on screen.

## Out-of-Stage-1 Scope (deferred, separate spec when picked up)

- Chrome extension companion (frameless circle bubble — see "Known Issues")
- macOS menubar / desktop app implementation (native, ScreenCaptureKit on macOS) — spec + scaffold exist under `docs/superpowers/specs/2026-04-27-macos-desktop-app-design.md`, `docs/superpowers/plans/2026-04-27-macos-desktop-app.md`, and `desktop/`.
- iOS / Android apps
- Multi-tenant / team invites
- Custom domains per brand (Layer 2 follow-up)
- AI Q&A chat on a recording
- Emoji reactions
- Outbound webhooks
- Granola-alt (audio capture) — reuses the polymorphic media_objects table

## Working on this repo (Codex / non-Claude-Code agents)

- This file is for *your* context. The companion file `CLAUDE.md` is the same content for Claude Code sessions.
- For big features, brainstorm requirements with the user first, then write a spec to `docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md`, then a plan to `docs/superpowers/plans/YYYY-MM-DD-<topic>.md`, then execute. For small fixes, just go.
- Prefer editing existing files over creating new ones. Don't write speculative documentation.
- The user's repo policy: *no premature abstraction; three similar lines is better than a helper.* Don't add JSDoc unless the WHY is non-obvious. Don't add error handling for impossible cases. Don't add comments that say WHAT — only WHY.
- Direct pushes to `main` are expected. Coolify deploys on push.
