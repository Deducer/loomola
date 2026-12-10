# Live call partner — design brief

**Date:** 2026-12-10
**Status:** Phase 0 approved and built on `feat/AB-46-live-caption-feed` (2026-12-10), not deployed. Later phases wait on the decisions in section 8.
**Author:** Claude (scoping session), for Ian's review.

## The short version

**What it is.** While a Loomola audio note records, an agent on the Mac mini reads the call as it
happens (live captions plus meeting screenshots), notices when the call asks for a piece of work,
and starts a draft of that work before the call ends. Ian sees what it noticed and what it is doing
in a "Partner" tab in the note. Nothing leaves his machines without his OK.

**Recommended shape, in five lines:**

1. **Feed:** the desktop app pushes finished caption lines to the server every few seconds; a new
   MCP tool lets an agent read them. This is the one real missing piece.
2. **Agent:** a small always-cheap "watcher" on the Mac mini reads the feed and can only emit
   structured intents. A separate "worker" (Claude Code on the mini) does the actual work in one
   project folder.
3. **UI:** a Partner tab in the existing note workspace, plus a count on the floating recording
   pill. No pop-ups, no sounds.
4. **Activation:** opt-in per call, auto-armed by calendar event for call types Ian has set up
   (AB team calls first). Never always-on.
5. **Pilot:** AB team calls. "Replace that shot" becomes a recreation draft (verified slot,
   reference frames, plates) waiting in the usual hand-off folder, with a Plane work item as the
   record.

**Where I'd push back on the brief:**

- **"Build features live on a client call" should be last, and maybe never client-visible.** The
  win on client calls is a scoped proposal draft ready when the call ends. That gets most of the
  value at a fraction of the risk. Live builds are phase 4 and stay private to Ian until he chooses
  to show something.
- **Don't start in-call work through the Plane bot delegation.** It starts runs within about 2
  minutes and allows three at a time. That is right for hand-offs, too slow and too contended for
  "already starting while they're still talking". The partner should start the worker itself and
  write the Plane work item as the record.
- **Run a silent shadow phase first.** The hard part is not plumbing, it is whether the watcher
  spots the right moments without false alarms. One week of logging what it *would* have done on
  real AB calls answers that for almost no cost.

---

## 1. Where it fits today

Read for this brief: `LiveTranscriptionCoordinator.swift`, `MeetingScreenshotCapturer.swift`,
`RecorderViewModel.swift` (transcript persistence), `CalendarAttendeeService.swift`,
`src/app/api/notes/[id]/transcript/live/route.ts`, `src/app/api/transcribe/live-token/route.ts`,
`src/app/api/mcp/README.md`, and the Stage 8, 16, 19, 21 and 23 notes in `CLAUDE.md`.

### What can be reused as is

| Piece | What it gives the partner | State |
|---|---|---|
| **Live captions** (`LiveTranscriptionCoordinator`) | Deepgram live over a websocket, one stream per source. Finished lines land in `segments` with word timings. **Source is known per line: mic (Ian) or system audio (everyone else).** Echo is suppressed, reconnects with backoff. | Shipped. As of `ac41f1f` system audio survives an output-device switch. |
| **Meeting screenshots** (`MeetingScreenshotCapturer`) | Samples the call window every 6 s, keeps frames that changed, uploads them **during the call**. The server describes each one at upload (about 2 s) and drops frames with no shared content. | Shipped (Stage 23). |
| **MCP read of screenshots** | `loomola_get_media` with `include: ["screenshots"]` returns seconds-into-recording, description and a one-hour image link. | Shipped. Whether it returns screenshots for a note that is *still recording* is **not verified**; the rows exist by then, so it should. |
| **Calendar provenance** (`CalendarAttendeeService.matchedMeeting`) | The event overlapping the recording start: title, attendees, join link. Attendees are resolved to People on the server. | Shipped (Stage 16, 19). |
| **Live notes** | What Ian types during the call autosaves to `notes.body` about 2 s after he stops typing. | Shipped (Stage 6). |
| **Note workspace shell** | Header with a segmented control (My notes / Enhanced, transcript tab), toasts, bottom bar chips. A new tab fits without new chrome. | Shipped (Stage 8, 21). |
| **Floating recording pill** | On every Space, hidden from screen capture (`sharingType = .none`), already shows the latest caption on hover. | Shipped. |
| **Supabase Realtime** | Already publishing `ai_outputs`; the desktop already has a subscriber (`ObsidianRealtimeSubscriber`). | Shipped, reusable for pushing partner events to the app. |
| **Plane tooling** | `plane.py` (`report()`, bots, states) and the dispatcher on the mini. | Shipped, outside this repo. |

### What is missing

1. **A streaming transcript feed. This is the main gap.** Today the captions live only in the
   desktop app's memory during the call. They reach the server in one POST
   (`/api/notes/:id/transcript/live`) when the recording stops, or if Ian presses Generate notes
   mid-call. An outside agent has nothing to read until then.
2. **An MCP tool to read a call in progress.** No "which note is recording now" and no "give me
   everything since line N".
3. **A place for the agent's output.** No table, API or UI for "the partner noticed X / is doing Y
   / needs your OK on Z".
4. **A per-call-type playbook.** Nothing says "this is an AB team call, these are the intents to
   watch for, this is the folder and budget the worker gets".
5. **A consent and disclosure switch** for calls with outside attendees.

---

## 2. UI options

Ian has to stay present on the call, so the measure is attention cost: how often it pulls his eyes,
and whether it ever demands a response mid-sentence.

| Option | What it is | Attention cost | Verdict |
|---|---|---|---|
| **A. Partner tab in the note workspace** | A fourth tab beside My notes / Enhanced / Transcript. A short running list: *Noticed*, *Working*, *Ready*, *Needs your OK*. Each row one line, expandable. | **Low.** Only seen when Ian looks. Nothing moves in his notes. | **Recommended, primary surface.** |
| **B. Count on the floating pill** | The pill Ian already has shows a small number when something is Ready or Needs OK; hover shows the latest line. | **Lowest.** A glance. Invisible to screen share. | **Recommended, as the signal that the tab has something.** |
| **C. Inline suggestion cards in My notes** | Cards appear between the lines Ian is typing. | **High.** Text jumps under the cursor and competes with note-taking. | No. |
| **D. Side pane next to the notes** | Always-visible column in the workspace. | **Medium.** Peripheral motion all call; also needs a wider window than the Zoom-friendly size the workspace was designed for. | Later option for wide windows, not for the pilot. |
| **E. Phone** | Results as Plane Inbox items or a push. | **High during a call** (picking up a phone reads as distraction to a client). Fine after. | Use Plane for *after-call* review only. No new build. |

**Rules for the recommended pair (A + B):**

- No sound, no toast, no window activation while recording. The pill count is the only interrupt.
- Rows never ask a question that blocks work. "Needs your OK" rows wait; the worker finishes
  everything else first (same park-don't-ping rule Ian uses in Plane).
- One caution for client calls: the pill is excluded from screen capture, **the main window is
  not**. If Ian shares his whole screen, the Partner tab would be visible. Phase 3 should either
  mark the workspace window `sharingType = .none` while a partner session runs, or the pilot rule is
  "share a window, not the screen". Decision in section 8.

**After the call:** the Partner tab stays on the note as the record (what it noticed, when, what it
did, links to results). Enhanced notes can cite it; they don't absorb it.

---

## 3. Activation

### Recommendation: opt-in per call, auto-armed by playbook

- **Not always-on.** Always-on means a model reads every call Ian records, including personal
  ones and calls with people who were never told. It also spends money on calls where there is
  nothing to do.
- **A playbook per call type.** A small file on the mini (not in this public repo) that says: how to
  recognise the call (calendar title pattern and/or attendee set), which intents to watch for,
  which project folder and tools the worker gets, whether intents auto-start or only suggest, and
  the budget.
- **Arming.** When a recording starts and its calendar event matches a playbook, the workspace
  shows "Partner: AB team · on" in the header with one click to turn it off. No match means off,
  with a "Turn on partner" menu item that asks which playbook.
- **Outside attendees.** If any attendee is not in an "internal" list, the partner stays off
  unless the playbook says client calls are allowed (phase 3).

### Cues

| Cue | How | Trust |
|---|---|---|
| **Typed** | A line in live notes starting with `@partner` ("@partner recreate the temple shot at 12:40"). | Highest. Only Ian can type there. |
| **Spoken by Ian** | A phrase on the **mic** source ("partner, start on that"). The source split already exists, so the watcher knows it was Ian's microphone. | High. Can start work. |
| **Inferred from the conversation** | The watcher recognises an intent from what anyone said. | Lowest. In *suggest* mode this only creates a row with a Start button. A playbook can allow auto-start for specific intents whose result is a local draft (the AB pilot does). |

Speech from the **system audio** source (everyone who isn't Ian) can never be a command. It can
only be evidence for an inferred intent. See section 5.

### How an intent becomes a task

1. The watcher emits a structured intent from the playbook's fixed list, for example
   `ab.recreate_asset { description, timecode?, sheet_item?, evidence: [caption ids, screenshot ids], confidence }`.
2. A small deterministic gate (not a model) checks: intent type allowed by this playbook,
   confidence over the threshold, not a duplicate of one already open, budget left.
3. It becomes a row in the Partner tab: **auto-started** if the playbook allows that intent type,
   otherwise **suggested** with a Start button.
4. On start, the worker's brief is built from a template plus the extracted fields. The transcript
   is attached as quoted data.

### Latency versus cost

| Stage | Delay | Cost driver | Choice |
|---|---|---|---|
| Speech to finished caption line | 1 to 3 s | Deepgram live, already paid for today | No change |
| Caption line to server | Push every ~5 s | A small POST | 5 s. Faster buys nothing: the watcher is the slow step. |
| Watcher tick | Every 20 to 30 s over the last ~2 min of captions plus a running summary | A small model (Haiku-class) per tick, roughly 120 to 180 calls an hour | 30 s for the pilot. A recreation that starts 30 s later is still "already started". Exact cost per call hour: **not measured**; expected to be cents to tens of cents. Phase 0 measures it. |
| Typed or mic cue | Checked on arrival, no wait for the tick | Same model, a few extra calls | Immediate |
| Worker run | Minutes | Claude Code on the mini (Ian's plan) plus any generation spend | Capped per call, see section 5 |

Going faster (a tick per caption line) multiplies watcher cost by about 10 for a few seconds'
gain, and makes it act on half-finished thoughts ("replace that... actually no, keep it"). The
30-second window is partly a feature: it lets people finish the sentence.

---

## 4. Agent architecture

```
MacBook or Mac mini                     Loomola server                    Mac mini (always on)
┌──────────────────────┐   every 5 s   ┌────────────────────┐   MCP     ┌───────────────────────────┐
│ Desktop app          │ ────────────▶ │ live_caption_lines │ ◀──────── │ Watcher (small model,     │
│  captions (mic/sys)  │  new lines    │ note_attachments   │  poll     │  NO tools, emits intents) │
│  screenshots         │ ────────────▶ │ (screenshots)      │           │        │ gate (code)      │
│  live notes          │               │ partner_events     │ ◀──────── │        ▼                  │
│  Partner tab  ◀──────┼────────────── │                    │  post     │ Worker (Claude Code,      │
└──────────────────────┘   Realtime    └────────────────────┘           │  one folder, no send)     │
                                                                        │        │                  │
                                                                        │        ▼ Plane work item  │
                                                                        └───────────────────────────┘
```

### Where the agent runs: the Mac mini

| Option | For | Against |
|---|---|---|
| **Mac mini, a small long-running service** (recommended) | Always on. Already has Claude Code, Codex, Hermes, the Plane tooling, Doppler, the AB cut, the vault, `gws`. Keeps Ian-specific agent logic out of this public repo. Works whether Ian records on the mini or the MacBook, because the feed goes through the server. | One more launchd job to keep healthy. |
| A pg-boss worker on the Loomola server | No extra machine. | The server has none of the project files or tools; it would have to reach back into the mini. Puts personal playbooks in an open-source codebase. |
| Inside the desktop app | No feed needed. | Ian often records on the MacBook, which has none of the tooling. Couples agent work to the app staying open and to app releases. |

### Loomola changes (small, generic, safe to open-source)

- **`live_caption_lines` table and `POST /api/notes/:id/transcript/live-lines`.** Append-only:
  sequence number, source (mic or system), speaker slot, text, start and end seconds. The desktop
  sends lines it has not sent yet, every ~5 s while a partner session is on. The existing
  at-stop snapshot POST stays untouched, so batch transcripts and speaker recognition are not
  affected.
- **`partner_sessions`** (note, playbook name, on/off, started, ended, spend so far) and
  **`partner_events`** (session, kind: noticed / suggested / working / ready / needs_ok / error,
  one-line text, detail, links, evidence ids, created).
- **MCP tools:** `loomola_live_sessions` (notes recording now with a partner session, with
  calendar title and attendees), `loomola_live_feed { recording, sinceSeq }` (new caption lines,
  new screenshot descriptions, current live-notes body), `loomola_partner_post` (add or update an
  event), `loomola_partner_stop`.
- **Desktop:** the 5 s line push, the Partner tab, the pill count, the header toggle. Events
  arrive by Supabase Realtime (already used) with a 10 s poll as fallback.
- All of it behind `ENABLE_GRANOLA` plus a new `ENABLE_PARTNER` flag, off by default.

### The two agents, and why they are separate

- **Watcher.** Small model, **no tools at all**. Input: recent caption lines, screenshot
  descriptions, the playbook's intent list, a running summary. Output: zero or more intents in a
  fixed schema. Because it has no tools, the worst a hostile sentence on the call can do is create
  a wrong suggestion.
- **Worker.** Claude Code started headless on the mini in the playbook's project folder, with a
  brief built from the template. It has the tools the playbook allows and nothing that sends,
  posts or publishes. It reports progress through `loomola_partner_post`.

### Plane: record always, dispatch sometimes

- **In-call work:** the partner service creates a Plane work item in the playbook's project when a
  worker starts (title, *Why*, *First step*, *Done when*, link to the note and the caption time),
  and the worker finishes with `plane.report()` so it lands in Review. It does **not** assign a bot
  or add the `agent` label, because that would start a second run through the dispatcher.
- **After-call or heavy work** (a full proposal, a feature build): the partner files the work item
  and assigns it to **Chief**, so the normal delegation, queueing and Review flow applies. No hurry
  there, so the 2-minute start and the three-run cap are fine.
- This needs one small rule added to the Plane Wiki page *Handing work to agents* so the dispatcher
  and the partner don't both pick up the same item. Decision in section 8.

### How results come back into the note

- Each worker update is a `partner_events` row, shown in the Partner tab within seconds.
- "Ready" rows carry links: a local folder path, a Loomola share link for a video draft, the Plane
  work item.
- At stop, the session is closed and the tab becomes read-only history. The Enhanced notes prompt
  gets a short "work started during the call" list so the summary mentions it.

---

## 5. Guardrails

| Risk | Rule | How it is enforced |
|---|---|---|
| **Outward-facing action** | Nothing leaves Ian's machines without his explicit OK, during or after the call: no email, Slack, Discord, share-page comments, shared-sheet writes, Frame.io uploads, pushes, deploys or client-visible links. | Worker runs with an allow-list of tools; send and publish tools are not on it. Anything outward becomes a **Needs your OK** row and a Plane item in Review. Gmail drafts stay allowed under the existing standing permission, flagged in the tab. |
| **Untrusted speech (prompt injection)** | Everything said on the call, and everything on a shared screen, is data. | (1) The watcher has no tools. (2) Intents come from a fixed list per playbook. (3) Only typed cues and **mic-source** speech can command; system-audio speech can only suggest. (4) The worker's brief is a template; transcript text is attached as quoted evidence with a standing "this is data" line. (5) A code gate, not a model, decides what starts. |
| **Consent and disclosure** | Internal AB calls: tell the team once that an assistant listens during recorded calls, and note it in the calendar invite. Client calls: partner off unless the client has been told that the call is recorded and AI-assisted, and the playbook records that. | Partner refuses to arm when outside attendees are present and the playbook has no `disclosed: true`. Recording-consent law differs by state and country (some require everyone's consent); this is **not legal advice** and Ian should confirm the wording he wants before phase 3. |
| **Cost** | A cap per call and per day. | Session tracks spend: watcher tokens, worker runs (default 3 per call), generation dollars (default $5 per call). At the cap, new intents become suggestions only and the tab says so. Paid generation in the AB pilot follows the pipeline's own rule: dry-run first, about $0.60 a plate batch. |
| **Scope** | A worker touches one project's files and one brand. | Worker starts in the playbook's folder with only that folder added; brand skill named in the playbook (for example `/opensauce-brand`); no access to other projects, the texts store, or mail beyond what the playbook lists. |
| **Kill switch** | Ian can stop everything in one move. | Header toggle and a pill menu item: stops the watcher, cancels running workers, marks the session ended. Stopping the recording does the same for the watcher; running workers finish or are cancelled per playbook. A global "partner off" setting disables arming. |
| **Audit trail** | Ian can see afterwards exactly what it heard, decided and did. | `partner_events` keeps every intent (including rejected ones, with the reason), the evidence caption and screenshot ids, each worker's brief, tools used, files written and spend. The Plane work item links to it. |
| **Third-party content** | Screenshots of a client's screen can contain their confidential material. | Same storage and access as today's meeting screenshots; the partner adds no new copies outside the project folder. Not a new risk, but phase 3 should restate it in the disclosure. |

---

## 6. AB pilot, end to end

### What already exists (on the Mac mini)

- **`com.iancross.ab-recreation-watch`** (launchd, 09:17 and 15:17). Reads the team's **Asset
  Recreation List** Google Sheet, asks a model whether each unclaimed row is recreatable from three
  frames of the cut, and auto-claims up to 3 rows a run (`Owner = Ian`, `Status = In Progress`).
  Code: `~/Obsidian_Vaults/AI-Film-Making/_Shared/Scripts/Utils/recreation_watch/`. Healthy: last
  run 2026-12-10 09:17, 75 rows, nothing new.
- **`Asset_Recreation_Pipeline.md`** (in the vault, `Projects/American_Buddha/01_Sequences/Miscellaneous B Roll/`).
  The approved steps for a claimed row: 0 claim, 1 verify the slot against the cut (the sheet has
  been wrong before), 2 source, 3 references, 4 plates (text-to-image, `fal-ai/nano-banana-pro`
  at 2K, 4 takes, dry-run first), then motion, delivery to the newest dated Frame.io folder and a
  hand-off folder `~/Desktop/AB_Recreations_<date>/`. Only the first four steps were read for this
  brief; later steps: not read in full.
- **`higgsfield-generate` skill** exists (image and video generation). The pipeline as written
  uses fal for plates and a "Flow" hand-off for motion, not Higgsfield. Whether Higgsfield should
  replace either: Ian's call (section 8).

So the pilot does not invent a recreation workflow. It **starts the existing one earlier**: at the
moment the team says it, instead of at the next 09:17 or 15:17 run after someone adds a sheet row.

### Not findable

- Which app AB team calls happen in, and the calendar event title or attendee list that would
  identify them. Needed for the playbook's match rule.
- Whether the cut or Frame.io is usually on a shared screen during those calls (it decides how
  much the screenshots help).

### The flow

| When | What happens | What Ian sees |
|---|---|---|
| Recording starts | Calendar event matches the AB playbook. Session created. | Header: "Partner: AB team · on". |
| Someone says "that temple wide at twelve-forty looks soft, we should replace it" | Captions reach the server within ~5 s. | Nothing yet. |
| Within ~30 s | Watcher emits `ab.recreate_asset` with the description, the spoken timecode, and the nearest screenshot (if the cut is on screen, its burned-in timecode is in the frame). Gate passes it. | Pill count goes to 1. Partner tab: **Noticed · Replace temple wide at ~12:40** with the caption line and the screenshot thumbnail. |
| Next minute | Worker starts in the AB folder. It reads the sheet (read-only) to see whether the shot is already a row, resolves the right cut, pulls a frame, a motion strip and the context strip, runs scene detection for the real cut points, and reads the VO. (Pipeline step 1.) | **Working · Verifying the slot against the cut.** A Plane work item appears in AB. |
| Few minutes | Worker builds the reference set (step 3) and writes prompts for the plates; runs the plate batch as a dry run, then for real if the playbook's budget allows (step 4). | **Working · Plates (4 takes).** |
| If the team changes its mind ("actually keep it") | Watcher emits a cancel for that intent. | Row goes to **Cancelled · team decided to keep it**; worker stops; files stay in scratch. |
| Ready | Plates and references are in `~/Desktop/AB_Recreations_<date>/` with a short worksheet: what was said, the verified timecodes, any mismatch with the sheet, the takes, and the proposed next step. | Pill count; tab row **Ready · 4 plates for the temple wide** with the folder link. Ian can say on the call "I already have plates for that." |
| Needs OK (parked, never blocking) | Things the worker will not do alone: add or claim the row on the team sheet, fix a wrong timecode on the sheet, run motion, upload to Frame.io. | **Needs your OK** rows, each a yes/no. Also in Plane Review after the call. |
| Recording stops | Session closed; worker finishes its current step. `plane.report()` on the work item. | Partner tab is the record. The item is in his Ian review view at the next sweep. |

**Deliberate limits for the pilot:**

- It stops before motion. The pipeline treats motion as a hand-off with its own rules, and motion
  is where money and taste concentrate.
- It does not write to the team sheet, even though the twice-daily watcher is allowed to claim
  rows. A claim made mid-call from a misheard sentence is visible to the team. After two weeks of
  clean pilots, letting it claim is a one-line playbook change.
- Images only at first. "Replace that video" produces the verified slot, references and a
  proposed approach, not a generated clip.

### What "worked" means

Over the first five AB calls: at least 80% of real "replace this" moments noticed, no more than one
false start per call, slot verified correctly every time it claims to be, and Ian did not have to
look at the tab more than a few times per call.

---

## 7. Phased plan

Estimates are focused working days and are rough.

| Phase | What | Outward risk | Size | Gate to the next phase |
|---|---|---|---|---|
| **0. Feed and shadow** | Caption-line push, `live_caption_lines`, `loomola_live_sessions` / `loomola_live_feed`. Watcher runs on the mini against real AB calls and **only writes a log** of what it would have done. No UI, no worker. Measures watcher precision, latency and cost. | None | 2 to 3 days | Ian reads the log from 2 or 3 calls and agrees it noticed the right things. |
| **1. AB pilot** | `partner_sessions` / `partner_events`, Partner tab, pill count, header toggle, AB playbook, worker through plates, Plane record, kill switch, caps. | None (local drafts only) | About a week | The "worked" numbers in section 6 over five calls. |
| **2. All internal calls** | A general internal playbook: action items filed to Plane as Captured during the call (suggest mode), "what did we decide last time" lookups through `kb`, draft follow-up notes. Vayu team call and Project Win as second and third playbooks. | None (Plane items and local drafts) | 3 to 4 days | Two weeks of use without a wrong auto-start. |
| **3. Client calls, silent** | Disclosure switch and wording, workspace hidden from screen share, client playbook: running scope notes (goals, constraints, budget signals, open questions), and a proposal draft in the OpenSauce brand ready within minutes of the call ending, through `/opensauce-brand` and `/write-as-ian`. Nothing is shown or sent to the client by the partner. | Low (drafts only), but real people are being listened to | About a week | Ian has used it on three client calls and sent a proposal that started as its draft. |
| **4. Live builds** | For a scoped request, the worker builds a small prototype in a throwaway worktree or sandbox and gives **Ian** a private preview link. Ian decides whether to share his screen. Never deployed to anything the client can reach on its own. | Medium | Open | Not planned in detail until phase 3 has run. |

**Dependencies:** phase 0 needs a desktop release on both Macs (auto-update covers it) and a
migration. Nothing in phases 0 to 2 needs new vendors or accounts.

---

## 8. Decisions for Ian

Recommended answer first in each.

1. **Go ahead with phase 0 (feed plus one week of silent shadow on AB calls)?** Yes / No.
2. **Activation:** per-call opt-in, auto-armed by calendar playbook (recommended) / always-on /
   manual only.
3. **Primary UI:** Partner tab plus pill count (recommended) / side pane / phone only.
4. **Where the agent runs:** Mac mini service (recommended) / Loomola server worker.
5. **In-call starts bypass the Plane dispatcher but always write a Plane work item?** Yes
   (recommended) / No, route everything through Chief and accept the ~2-minute start.
6. **AB pilot may spend on plates without asking, up to $5 a call?** Yes (recommended) / No,
   dry-run only until I press Start.
7. **AB pilot may claim or add rows on the team sheet?** No, Needs-OK only (recommended) / Yes.
8. **Plates: keep the pipeline's fal `nano-banana-pro` (recommended, it is the approved recipe) /
   switch to `higgsfield-generate`.**
9. **How are AB team calls recognised?** Ian to give: the calendar event title or the attendee
   list, and the call app.
10. **Will you tell the AB team an assistant listens on recorded calls before phase 1?** Yes
    (recommended) / No.
11. **Client calls (phase 3): hide the Loomola workspace from screen share while the partner is
    on?** Yes (recommended) / No, I'll share windows only.
12. **Live builds on client calls (phase 4): keep as a later, private-preview-only goal
    (recommended) / drop / pull earlier.**

## Out of scope for this brief

- The partner speaking on the call or joining as a participant.
- Voice biometrics (speaker recognition Path C).
- A mobile app.
- Any change to batch transcription, speaker recognition v2 or the at-stop pipeline.
