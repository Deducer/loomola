# Loomola

> **Capture you own.**

Self-hosted screen recording + AI meeting notes. Open-source alternative to Loom + Granola, in one product.

> Active dev. Invite-based multi-user. The live instance at [loom.dissonance.cloud](https://loom.dissonance.cloud) is what I use daily as my own Loom + Granola replacement.

## What it is

- **Screen recording.** Record in a Chromium browser or the [macOS app](desktop/README.md). The optional [Chrome extension](extension/) keeps the camera bubble visible across tabs. For a screen-only video with microphone audio in the Mac app, turn **Camera** off beside the microphone before recording. The app remembers the choice on that Mac.
- **Video review and delivery.** Trim a recording, apply a brand, compare versions, collect timestamped feedback and check playback. Send a separate expiring copy when a client needs a different cut or private comments.
- **Meeting notes.** Set `ENABLE_GRANOLA=true` to enable audio notes on macOS. Take notes alongside a live transcript, organize meetings in folders, identify speakers and generate a summary when ready. Meeting screenshots are optional and off by default. Video recording works with this flag off.

[Set up your own instance](#self-host-quickstart) · [Install the Mac app](desktop/README.md#install-on-a-new-mac) · [Release notes](CHANGELOG.md)

## Sharing videos

The recordings grid shows live client copies and playback visits beside each video that has them. Select either count to open the corresponding editor section. **Edit** holds the original preview, trim and sharing settings. Use **Client copies** for separate links, **Viewer activity** for playback history and **Files** for available downloads. **Copy original link** always refers to the source recording.

| What you want | Where to start | What the viewer gets |
|---|---|---|
| Review a draft together | Original share link | Timestamped threads, pins, drawings, ranges and replies. Compare versions when available. |
| Simplify the original page | Turn on **Client-facing page** in the editor | The same link and access rules, with the summary, transcript, chapters, comments, review status and date hidden. |
| Share a different cut or limit access | [Client copies](#share-a-separate-client-copy) | A separate, expiring link. Choose a verified mailbox for private replies or a forwardable link for viewing only. |
| Keep updates together | [Private library](#give-a-client-a-private-library) | One link for selected, published copies sent to the same verified email under the same brand. |

**Preview as recipient** shows the original visitor layout without counting a view. Action items on original video pages are visible only to the owner. Changing the layout or setting a folder brand does not restrict access to the original video.

### Default brand for a folder

After migration `0047`, open a folder in **Recordings → Folder settings**. Pick a **Default brand** and save. Choose **No default** to clear it. Only the folder owner can select a brand they own.

An unbranded video gets the brand when you file it from the desktop or web, or pass `folderId` to `loomola_upload_begin`. An explicit or inherited brand wins. Filing in more folders or removing the video keeps its brand. Changing a default leaves existing videos alone. Deleting a brand clears its folder defaults.

Meeting notes and per-video client-facing settings are independent. Check the sharing options before sending a link.

### Trim a video

Open the recording’s edit page and choose **Trim video**. Drag either handle while watching the preview. Scrub the filmstrip to check the section you’re keeping. With a handle focused, use the arrow keys for small adjustments or Shift + arrow to move one second.

Choose **Preview** to play from the current position to the end of the selection. **Save trim** updates shared playback. To undo it, choose **Edit trim → Reset → Remove trim**. Cancel discards any unsaved changes.

Trimming is reversible. Full-length source files, transcripts and other generated content remain intact. Keep the original link private if it contains material you need to exclude. To share only a selected range, prepare a separate client copy.

### Share a separate client copy

Open **Client copies** on a ready video's edit page. Choose Prospect demo, Client update or Training. Set the title, introduction, access, expiry and optional next step. Choose **Trim this copy**, adjust the handles and click **Use selection**. The original stays unchanged. **Prepare private draft** re-encodes that range into a separate video and creates the poster from the new file. Optional text generation is off by default. Enabling it sends the new cut to Deepgram for transcription and the transcript to the configured language model for a summary. This step uses Deepgram even if the original recording used Whisper.

Use **Preview and publish** to watch the cut. Check flagged stills, silence and audio/video timing differences. A static desktop or a pause can be intentional. Check lip sync yourself and [review the privacy warnings](#review-private-details-before-publication). Choose **Publish link** when ready, then copy the new link. Publishing sends no invitation.

- **One verified email** sends a ten-minute access code on request. A verified browser can return for up to 24 hours while the link is active. When private feedback is enabled, typing a comment pauses playback and pins the time. Select a marker to return to a thread. A reaction posts immediately at the current time without pausing. Replies stay with the original comment. The presenter can open the conversation from Client copies. Owner comment notifications honor the existing preference.
- **Anyone with this link** permits forwarding and disables discussion. Password-protected sources require a named recipient for new copies.
- **Revoke** closes the copy to new requests. Expiry runs from draft creation. Data already buffered or saved can remain accessible. Copies and conversations remain stored until the source is purged. Original links retain their own access and can still expose original footage. Keep those links private and protect the source separately.

On a client copy, use Space to play or pause and J or L to skip six seconds. While paused, use the arrow keys to step a frame. Hover over the timeline to preview a frame from the shared cut. On phones the conversation sits below the player.

For hosting requirements, see [Client copy setup](#client-copy-setup).

### Follow up on shared videos

Open **Viewer activity** on the original video’s edit page to see up to 500 recent visits across the original link and its client copies. Select a timestamp to revisit a stopping point, or expand **Visit history** to see returns and next-step clicks.

Only verified copies identify a mailbox in the activity panel. Anyone with access to that mailbox could have watched. Original and forwardable links group visitors by an anonymous estimate based on network address and browser. Previously anonymous plays stay anonymous.

- Coverage combines sections actually played. Watch time measures playback time, while replay time counts repeated footage. A completed video needs at least 95% coverage and playback near the end. Playback does not establish attention. Skips, blocked requests and closing a device abruptly can leave incomplete results.
- The visitor sees a disclosure. Owner previews are excluded. Earlier aggregate view counts remain available. Detailed visit history starts after the upgrade. Activity is stored on the server until the recording or copy is purged.
- **Settings → Notifications** controls first-play and completion emails to the owner. Completion alerts start off. Existing first-view preferences still apply.

### Review private details before publication

New client drafts check the title, introduction, next step, optional generated text and sampled video frames. A local Tesseract process reads English text from up to 91 frames roughly four seconds apart, or farther apart on long videos. The draft stores the warning category and timestamp without retaining the extracted frame text. Screenshots are temporary. The optional transcript and summary retain their own content as before. The scan looks for sign-in details, email addresses, phone numbers and possible payment or ID numbers. Select a screen warning to jump to its timestamp. If the scan flags anything or stops early, the owner must acknowledge the warnings before publishing.

The check can miss brief appearances, small text and spoken information. It does not redact anything. Review the whole cut, remove any private details and prepare a replacement draft if needed. See [Client copy setup](#client-copy-setup) for scanner requirements.

### Give a client a private library

Choose **One verified email** and tick **Include in the private library** when preparing each new copy. Publish the reviewed draft, then choose **Copy library link**. The library groups published copies for the same owner, recipient and brand at creation. Unbranded copies use a separate group. A library link stays stable for that group, so future additions will appear there. No existing copy joins automatically.

Each video retains its own expiry and revocation controls. A single verification grants access to that library while the verified session and the copy used to verify remain valid. A separate verified copy outside the library requires its own code. A library with no available videos displays an unavailable message.

## Why this vs. the alternatives

Loomola combines the screen recording and review workflow of Loom with meeting notes like Granola. You choose where to run the app, database and media storage and handle upgrades and backups yourself. You pay for the hosting, storage, transcription, language model and email services you use. See the [setup options](#self-host-quickstart) for the services each workflow needs.

## How this came to exist

I got excited the day I found Cap. Shared it around, dug in, spent a few hours trying to get the transcription path working on real meeting audio. It wasn't behaving the way I expected. I submitted my findings to the repo, a couple of other people chimed in saying they were seeing the same thing, and no fix arrived. Solo OSS with finite time, totally fair. Real respect for what Richie has built, no shade at all.

But I needed something that worked, and I also wanted Granola-shape meeting notes living alongside the screen recordings. That combination didn't exist anywhere I could find on the OSS side, so I started building Loomola. It's been my daily driver for a couple of months now.

If you pay for both Loom AND Granola today, this is the package that replaces both at once.

## Tech stack

**Web.** Next.js 15, React 19, TypeScript, Tailwind 4 and Plyr. Supabase provides Postgres, Auth and Realtime. Drizzle handles database access and pg-boss runs background jobs. Media lives in S3-compatible storage such as Cloudflare R2 or MinIO. See [transcription options](#transcription-deepgram-vs-openai-whisper) for provider differences.

**Desktop (macOS).** The native SwiftUI app uses ScreenCaptureKit, AVAudioEngine, AVAssetWriter and Core Image for video capture and meeting notes.

**Chrome extension.** The Manifest V3 extension displays a draggable camera bubble in an extension iframe on supported tabs.

**Deploy.** One Node 22 Alpine container runs migrations at startup, then starts the web app and worker. It includes FFmpeg, ffprobe and Tesseract. Doppler is optional.

## Self-host Quickstart

This is the path for a friend cloning the repo and running their own Loomola.
Create your own accounts and keys. Keep local settings out of version control.

### Easiest path: let an AI assistant walk you through it

Not a developer? You don't have to follow the steps below by hand. Open this
repository in an AI coding assistant (Claude Code, Cursor, Codex, etc.) and say:

> Help me set up my own private copy of Loomola from scratch. Follow the
> README's "Self-host Quickstart" using the Docker Compose path with a free
> Supabase project. Walk me through it one step at a time. This is my own fresh
> instance — don't push anything to the repo, and don't use anyone else's
> infrastructure (no Doppler, no Coolify, no existing domain).

The assistant will read this README and walk you through creating accounts,
filling in config, launching, and testing. Everything below is the same path
written out for humans — read on if you'd rather do it yourself.

Two choices up front:

- **Loom-only or Loom + Granola.** Start with `ENABLE_GRANOLA=false` if you only want screen recordings. Set it to `true` and configure `OPENAI_API_KEY` for meeting note embeddings. The live transcript drawer also requires `DEEPGRAM_API_KEY`.
- **Local or deployed.** `http://localhost:3000` is enough to open the app and test auth/UI — and, with `TRANSCRIBE_PROVIDER=openai-whisper`, for the full record-to-transcript pipeline. Deepgram transcription callbacks, public share links, and social unfurls still need a public HTTPS app URL. Use a deploy, ngrok, or Cloudflare Tunnel if you want those.

**Database & auth — two options:**

- **Hosted Supabase.** The quickstart uses a Supabase project for Postgres and authentication. Media uses separate object storage. Check your plan’s limits before sharing with clients.
- **Self-hosted Supabase.** Run Supabase on your own server with [the self-hosting guide](docs/self-hosting-supabase.md). External transcription, AI and mail services still need their own configuration.

### Quickstart A — Docker Compose (recommended)

Needs **[Docker Desktop](https://www.docker.com/products/docker-desktop/)** (or Docker Engine + Compose) installed and running. Bundled MinIO for storage; you bring a [Supabase](https://supabase.com) project (Postgres + auth) and an [Anthropic](https://console.anthropic.com) key for AI summaries. For transcription you choose **OpenAI Whisper** (works on localhost immediately) or **Deepgram** (needs a public URL) — see the note after the commands.

**Getting your Supabase values:** create a free project at [supabase.com](https://supabase.com), then from the dashboard copy the **Project URL**, **anon key**, and **service-role key** (Settings → API) and the **database connection string** (Settings → Database). Those four fill the Supabase + `DATABASE_URL` lines in `.env.compose`. You don't need to create a user — Loomola's first-run screen does that.

```bash
git clone https://github.com/Deducer/loomola.git
cd loomola
cp .env.compose.example .env.compose
```

Before starting the containers, edit `.env.compose`.

1. Fill in the Supabase and database settings. Repeat the project URL and anon key in the corresponding `NEXT_PUBLIC_*` fields. Keep the service-role key server-side.
2. Generate separate values for `VIEW_UNLOCK_SECRET`, `VISITOR_HASH_SALT` and `MINIO_ROOT_PASSWORD` by running `openssl rand -hex 32` once for each.
3. For localhost, set `TRANSCRIBE_PROVIDER=openai-whisper` and configure `OPENAI_API_KEY`. Loomola sends extracted audio to OpenAI’s hosted service. The default Deepgram flow requires a public HTTPS callback URL, a reachable media URL, `DEEPGRAM_API_KEY` and a separate `DEEPGRAM_CALLBACK_SIGNING_SECRET`.
4. For AI summaries with the default model provider, set `ANTHROPIC_API_KEY`.

```bash
docker compose --env-file .env.compose up -d --build
```

Open [localhost:3000](http://localhost:3000) and create your admin account at the first-run prompt. Migrations run automatically. Check the app, database and worker with the following commands.

```bash
docker compose --env-file .env.compose ps
docker compose --env-file .env.compose logs --tail 50 app
curl -fsS http://localhost:3000/api/health
```

Record and play a short test video to verify storage and processing. The optional `npm run doctor` command is for a local Node installation. It loads `.env.local` or `.env`. Compose supplies additional storage settings inside the container.

### Client copy setup

- **Database and worker.** Run all migrations through `0051`. Folder brands use `0047`, client copies `0048`, viewer activity `0049`, private libraries `0050` and vocabulary imports `0051`. Docker runs migrations on startup. For a manual install, run `npm run db:migrate` before starting the app. Keep the background worker running while drafts render.
- **Video and screen checks.** The Docker image includes FFmpeg with libx264, ffprobe and Tesseract with English data. For a manual install, check `ffmpeg -encoders`, `ffprobe -version` and `tesseract --list-langs` for the required tools, encoder and `eng` data.
- **Verified access and notifications.** Serve client links over HTTPS. Configure `MAILGUN_API_KEY`, `MAILGUN_DOMAIN` and `MAIL_FROM_ADDRESS` for verification codes and owner alerts. Keep `VIEW_UNLOCK_SECRET` and `VISITOR_HASH_SALT` stable across restarts.
- **Optional transcript and summary.** Configure `DEEPGRAM_API_KEY` and a language model provider. Deepgram must be able to fetch the signed media URL. For MinIO, the default `S3_PUBLIC_ENDPOINT` on localhost is only reachable locally. Leave text generation off unless the provider can reach the media.

### Optional VoiceInk dictionary

Use a trusted Mac to publish preferred words and enabled spelling corrections. Imported entries appear read-only in Dictionary. Manual Loomola entries take precedence. Recognition hints go to the configured speech provider. Explicit corrections apply to live captions, new transcripts and text generated from a client cut. Sync leaves existing transcripts and shared links alone.

Send a full snapshot to `POST /api/mcp/voiceink` over HTTPS with the same bearer token and network restrictions as the Model Context Protocol (MCP) endpoint. Set `Content-Type: application/json` and include the content length (maximum 256 KiB). The server selects the configured owner. Keep credentials, personal terms and dictation history out of source control.

```json
{"dryRun":true,"words":["BluMoon"],"corrections":[["Blue Moon","BluMoon"]]}
```

Preview with `dryRun` set to `true` to check whether anything would change. Set it to `false` to replace the last import. Omit removed words and disabled corrections from the next snapshot. An empty word list or invalid request leaves the last import intact.

### Prebuilt image (GHCR)

`ghcr.io/deducer/loomola` is published only when a `v*` release tag is pushed
or someone runs the "Publish Docker image" workflow manually. Routine pushes
to `main` still run CI and leave the public image unchanged.

Next.js inlines `NEXT_PUBLIC_*`
(your Supabase URL and anon key) into the JavaScript bundle **at build
time**, and the public image is built with placeholders — so sign-in in
the browser cannot work with it as-is. There is no runtime override.

- **Self-hosting?** Use `docker compose --env-file .env.compose up -d --build` to build the image with
  your values from `.env.compose`. This is the supported path.
- **Want your own prebuilt image?** Fork the repo and run the
  "Publish Docker image" workflow with your `NEXT_PUBLIC_*` values as
  inputs; it publishes to your fork's GHCR namespace.
- The public image is still useful as a build-cache source and for
  poking at the container layout.

### Quickstart B — Manual (npm run dev)

#### 1. Install Local Prerequisites

On macOS:

```bash
xcode-select --install
brew install node@22 ffmpeg tesseract git
```

Use Chrome or another Chromium browser for the full web recording workflow.

#### 2. Create Service Accounts

Choose the services your instance uses. Check each provider’s current limits and costs.

1. [Supabase](https://supabase.com) for Postgres, Auth and Realtime.
2. [Cloudflare R2](https://www.cloudflare.com/products/r2/) for object storage.
3. [Deepgram](https://deepgram.com) for transcription and optional client copy text.
4. [Anthropic](https://console.anthropic.com) for titles, summaries and chapters with the default model provider.
5. [OpenAI](https://platform.openai.com) for hosted Whisper or embeddings and search when meeting notes are enabled.
6. [Mailgun](https://mailgun.com) for verification codes, notifications and contact emails.

Supabase setup:

- Create a project.
- Copy the Project URL, anon key, service-role key, and database connection string.
- In Supabase Auth, make sure Email/password auth is enabled.
- No manual user creation needed: the first time you open the app it walks you
  through creating your admin account in-browser.
- In URL Configuration, set Site URL to your app origin. Add redirect URLs for `http://localhost:3000/auth/callback` and, if deployed, `https://your-domain.com/auth/callback`.

Cloudflare R2 setup:

- Create a bucket, for example `loomola`.
- Create R2 S3 API credentials with read/write access to that bucket.
- Add a CORS policy to the bucket. Include both local and production origins if you use both:

```json
[
  {
    "AllowedOrigins": ["http://localhost:3000", "https://your-domain.com"],
    "AllowedMethods": ["GET", "PUT", "POST", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

`ExposeHeaders: ["ETag"]` matters. Browser multipart uploads read each R2 part's `ETag`; without it, uploads fail even though the PUT request may look successful.

#### 3. Clone and Configure

```bash
git clone https://github.com/Deducer/loomola.git
cd loomola
npm install
cp .env.example .env.local
```

Fill in `.env.local`. Generate the random secrets with:

```bash
openssl rand -hex 32
```

Run the command separately for `VIEW_UNLOCK_SECRET`, `VISITOR_HASH_SALT` and each enabled integration’s secret (`DEEPGRAM_CALLBACK_SIGNING_SECRET`, `INTEGRATION_API_TOKEN` or `MCP_TOKEN`).

Deleted recordings go to an in-app trash and are permanently purged (storage + database) after `TRASH_RETENTION_DAYS` days — default 30. See [docs/self-hosting.md → Deletion and the trash](docs/self-hosting.md#deletion-and-the-trash).

For local UI-only testing, `NEXT_PUBLIC_APP_URL=http://localhost:3000` is fine. For Deepgram callbacks, set it to a public HTTPS URL.

```bash
# Example with ngrok
ngrok http 3000
# Then set NEXT_PUBLIC_APP_URL=https://the-ngrok-url.ngrok-free.app
```

Restart `npm run dev` after changing `NEXT_PUBLIC_APP_URL`; Deepgram receives the callback URL when the transcribe job is created. Alternatively, set `TRANSCRIBE_PROVIDER=openai-whisper` to transcribe synchronously without any public callback URL — localhost works as-is.

#### Transcription: Deepgram vs OpenAI Whisper

| | `deepgram` (default) | `openai-whisper` |
|---|---|---|
| How it runs | Async — Deepgram calls your instance back | Synchronous inside the job — no callback |
| Works on `http://localhost` / LAN, no tunnel | No — needs a public HTTPS app URL | **Yes** |
| Speaker labels (diarization) | Yes | No — whole transcript is one speaker |
| Recording length | Subject to provider limits | ~1 hour (OpenAI 25MB audio cap); longer recordings fail with a clear reason and can be retried after switching providers |
| Live in-meeting transcript drawer (`ENABLE_GRANOLA`) | Yes | Still requires a Deepgram key |
| Keys needed | `DEEPGRAM_API_KEY` + `DEEPGRAM_CALLBACK_SIGNING_SECRET` | `OPENAI_API_KEY` |

Set `TRANSCRIBE_PROVIDER=openai-whisper` if you are self-hosting on a LAN or
just don't want to run a tunnel for local dev transcription. Everything
downstream (titles, summaries, chapters, action items, search) is identical.
The optional transcript for a [client copy](#client-copy-setup) uses Deepgram regardless of this setting.

#### 4. Migrate and Run

```bash
npm run db:migrate
npm run dev
```

Open [localhost:3000](http://localhost:3000), create your admin account on first launch, and record a short test. Run `npm run doctor` from the repository root to check the configured services.

Expected flow:

1. `/record` creates an upload row.
2. Browser uploads media parts directly to R2.
3. Server completes the multipart upload.
4. Deepgram calls back with the transcript, or the worker receives it directly from OpenAI Whisper.
5. pg-boss workers generate the title, summary, chapters, action items, thumbnails, preview sprite, and downloads.

If the recording stays in `transcribing`, the most common cause is `NEXT_PUBLIC_APP_URL` pointing at localhost or another URL Deepgram cannot reach.

### 5. Install the macOS Desktop App

The desktop app is optional for Loom-style browser recording, but it is the best way to use the Granola-style audio meeting notes and the native recorder.

Make sure `.env.local` contains:

```text
LOOM_API_BASE_URL=http://localhost:3000
LOOM_SUPABASE_URL=<your Supabase project URL>
LOOM_SUPABASE_ANON_KEY=<your Supabase anon key>
```

For a deployed instance, use `LOOM_API_BASE_URL=https://your-domain.com`.

Then:

```bash
cd desktop
./scripts/install-local-app.sh
```

That builds, locally signs, installs, and launches `/Applications/Loomola.app`.
In video mode, select a microphone and use **Test mic** to check the input level. With **Camera** on, use **Preview** to check framing. Hiding the preview keeps the camera enabled for recording. Turn **Camera** off for a screen-only recording. The app remembers that choice.

Grant Microphone, Screen Recording and Accessibility permissions when prompted. Camera access is only needed for video with the camera enabled. If you change Screen Recording permission, quit and relaunch the app.

Desktop details live in [`desktop/README.md`](desktop/README.md).

### 6. Chrome Extension for the Polished Bubble

The web recorder works without the extension, but the extension gives you the frameless Loom-style camera bubble.

Load the `extension/` folder as an unpacked Chrome extension at `chrome://extensions` (Developer mode on → Load unpacked → select `extension/`). No source editing needed — point it at your instance from the built-in options page (right-click the extension icon → Options) and enter your app origin. More detail is in [`extension/README.md`](extension/README.md).

### Inviting more users

Loomola supports multiple accounts on one instance. As the admin, open
`/settings/users` on your instance to send invite links (7-day expiry,
single use). Each user sees only their own recordings, folders, and notes.
If email isn't configured, copy the invite link from the UI and send it
yourself. Password resets are self-serve from the sign-in page.

### Production Deploy Notes

The container supports Doppler as an optional secrets manager: when the host sets a single `DOPPLER_TOKEN` env var, Doppler injects everything else before migrations and `server.js` run. Without it, env vars pass through directly.

Recommended production path with Doppler:

1. Create a Doppler project/config for Loomola.
2. Copy the same values from `.env.local` into Doppler.
3. In your host/Coolify app, set only `DOPPLER_TOKEN` as the runtime secret.
4. Set Docker build args for `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `NEXT_PUBLIC_APP_URL` because Next.js inlines public env vars at build time.
5. Point DNS at the host, enable HTTPS, and set `NEXT_PUBLIC_APP_URL=https://your-domain.com`.
6. Add the production origin to R2 CORS and Supabase Auth URL settings.

The container no longer requires Doppler: with `DOPPLER_TOKEN` set it injects
secrets at boot (the maintainer's setup); without it, env vars pass through
directly (`docker compose` / `docker run --env-file`).

For ongoing ops — health monitoring, backups, upgrades, and a full
troubleshooting table — see [`docs/self-hosting.md`](docs/self-hosting.md).

### Common Setup Failures

| Symptom | Likely cause | Fix |
|---|---|---|
| Anything at all | Misconfigured service | For Compose, check `docker compose --env-file .env.compose logs app` and `/api/health`. For a manual install, run `npm run doctor`. |
| `DATABASE_URL is not set` | `.env.local` missing or command run from the wrong folder | Run commands from repo root and fill `.env.local` |
| Upload fails with missing `ETag` | R2 CORS does not expose `ETag` | Add `ExposeHeaders: ["ETag"]` to bucket CORS |
| Recording stuck in `transcribing` | Deepgram cannot reach `NEXT_PUBLIC_APP_URL` | Use deployed HTTPS, ngrok, or Cloudflare Tunnel — **or set `TRANSCRIBE_PROVIDER=openai-whisper` (no callback needed)** |
| Whisper recording fails with "over OpenAI's 25MB limit" | Recording longer than ~1 hour | Switch to `TRANSCRIBE_PROVIDER=deepgram` and press Retry on the recording |
| Screen scan incomplete | The worker could not read the video frames | Check FFmpeg, Tesseract and the English language data on the worker. Review the full cut before publishing. |
| Verification email unavailable | Mailgun configuration missing | Check all three [mail settings](#client-copy-setup) and restart the app. |
| Login fails | Supabase user does not exist or is not confirmed | Open your instance — first visit routes to `/setup` to create the admin account |
| Desktop app connects to the wrong instance | `LOOM_API_BASE_URL` left at default | Set `LOOM_API_BASE_URL` or `LOOM_DESKTOP_API_BASE_URL` before installing |
| Extension pill says not detected | Extension not pointed at your instance | Right-click extension icon → Options → enter your app origin and save |

## Releases

GitHub Releases are created automatically on every `v*` tag push. Each release includes:

- **macOS `.dmg`** — signed and notarized when the repo secrets are configured; unsigned `.zip` otherwise. Download it from the Release page, or build locally via `desktop/scripts/install-local-app.sh`.
- **GHCR Docker image** — `ghcr.io/deducer/loomola:<version>`. See the GHCR caveat in the Prebuilt image section above for the `NEXT_PUBLIC_*` constraint.

For the tag and CHANGELOG convention, see [`docs/releasing.md`](docs/releasing.md).

## What's shipped (rough roadmap)

See [Sharing videos](#sharing-videos) for visual trimming, folder brands, client copies, privacy checks, viewer activity and private libraries. The [macOS app](desktop/README.md#record-without-a-camera) also remembers your camera choice.

- **Stage 1 (M1–M11)**: full Loom-shape product. Recording flow, R2 multipart uploads, Deepgram pipeline, AI title/summary/chapters/action-items, share pages with social previews, comments, view tracking, trim and downloads, polish.
- **Stage 2 (G-M1–G-M17)**: full Granola-shape product. Audio capture, real-time transcripts, AI summaries, attendees, folder organization, multi-folder Phase 1, speaker recognition v1.
- **Stage 3**: security hardening. CSP, HSTS, signed Deepgram callbacks with single-use nonces, rate limits, time-bounded unlock cookies.
- **Stages 4–7**: macOS desktop app. Premium composite recorder, Granola-grade visual shell, live notes side panel, pause/resume, orphan recovery.
- **Stage 8**: Granola-grade desktop note workspace.
- **Stage 9**: reliability. Orphan recovery, Coolify brownout detection, boot-warmed pg-boss.
- **Stage 10 (open-source readiness)**: one-command self-host (`docker compose`), bundled MinIO, `npm run doctor`, first-run admin setup, password reset, invite-based multi-user, failure UX with Retry, real `/api/health`, pluggable transcription (Deepgram + Whisper), configurable Chrome extension with options page, notarized desktop release workflow, GHCR image publishing, v1.0.0.
- **Stage 23**: meeting screenshots. Automatic shared-screen pictures during an audio note, described by the model and fed to the AI notes (off by default; desktop Settings).
- **Stage 24**: recording polish. Live mic badge and a "Test mic" check before recording, pause/restart on the video HUD, an always-visible Record video button, a "No speech" tag for silent recordings, and a share page with the transcript beside the player on wide screens.
- **Stage 25**: Frame.io-style review. Pins and pen/arrow/box drawings on the paused frame, range comments, replies, resolve with an All/Open/Resolved filter, frame-accurate timecodes with frame stepping, version stacks with a version switcher and side-by-side compare of two drafts, owner-set review status (Approved / Needs changes), and comment export as Final Cut Pro markers. The desktop app gained ready notifications and a daily auto-update.
- **Playback readiness (Dec 2026).** New videos reach “ready” once a playback copy exists and processing finishes. The worker caps the short side at 1080 pixels, limits the bitrate and retries lost transcodes. Early visitors see a poster and an “almost ready” message until playback is available.
- **Client-facing page (Dec 2026)**: a per-recording switch, off by default, that hides AI output, the transcript, comments and date. The brand and playback disclosure remain visible.
- **Migration tools**: Granola to Loomola CLI (`migrate/`) using the official Granola Business API. Imports notes, transcripts, summaries, attendees, folders, speaker attribution. Loom import is the next major build.

See [`ROADMAP.md`](ROADMAP.md) for the full status table.

For user-facing release notes, see [`CHANGELOG.md`](CHANGELOG.md).

## What's NOT here yet

- **Team workspaces / sharing between users.** Invite-based multi-user exists (each user manages their own recordings, folders, and notes in isolation). Shared folders, cross-user permissions, and team-level workspaces are not built yet.
- **iOS / Android / Windows desktop.** macOS only for native capture. Use desktop Chrome for the web recorder.
- **Loom's advanced editing surface.** The filmstrip editor supports start and end trims and separate client cuts. Filler-word removal, edit-by-transcript, AI silence-removal, speed ramps, cursor-zoom — none built yet. (Drawing on a frame exists for review comments, not for editing the video.)
- **Voice-biometric speaker recognition.** ("Here's this teammate's voice across all my recordings.") Spec'd, deferred. See [`docs/superpowers/specs/2026-05-04-speaker-recognition-design.md`](docs/superpowers/specs/2026-05-04-speaker-recognition-design.md).
- **Loom migration tool.** The Granola migrator (`migrate/`) is shipped; Loom import is a separate piece of work.
- **Custom share-page domains** per brand profile (something like `videos.acme.com` mapping to a Loomola brand). Pairs with Brand Layer 2.

## A few honest notes

- **Invite-based multi-user.** The live instance at loom.dissonance.cloud is invite-only. Self-hosting gives you full control: the first-run flow creates your admin account, and you invite others from `/settings/users`.
- **Actively maintained.** I use Loomola every day, so improvements ship often. I'm not making any uptime guarantees, but the project isn't going dormant. If something breaks for you, file an issue.
- **Not affiliated** with Loom, Atlassian, Granola, or Cap. Just a builder who doesn't want to pay $40 per seat per month.
- **License is AGPL-3.0**, same as Cap. You can self-host freely. Anyone running a modified version as a hosted service has to publish their changes. The paid walkthrough video is a separate product, not part of the AGPL-licensed code.

## Author

[Ian Cross](https://github.com/Deducer), solo builder. Find me on X: [@theiancross](https://x.com/theiancross). Live instance at [loom.dissonance.cloud](https://loom.dissonance.cloud).

Issues and PRs welcome. I'm using Loomola every day and contributing to it almost as often, so things keep moving. Happy to entertain help, suggestions, or "this is broken in my setup" reports.
