# Action item review in Loomola

**Status:** design brief, 2026-12-10. Nothing built. Follows the live call partner (`2026-12-10-live-call-partner-design.md`); meeting prep is a separate brief to come.

## The short version

Today a meeting's action items are a read-only list of sentences. The decision about which ones are real happens somewhere else: in a review work item on the task board, or in a team tool. This brief moves that decision into the note. After a call you approve, edit, delete or add items in Loomola and press Finalize. Only finalized items are the record, and anything downstream (task boards, team tools) is created from them.

## 1. What exists

- `ai_outputs.action_items` is a jsonb array of `{ text, timestamp_sec }`. No id, owner, project or state. Regenerating notes replaces the whole array.
- Shown read-only on the desktop note (`actionItemsPanel`), the web note page, the share page and in exports. MCP `loomola_action_items` lists them with `status: "open"` and `attributedTo: null` always.
- Outside this repo, a sync job reads that MCP tool, classifies each item (kind of evidence, owner, project, readiness) with the transcript, and writes one review item with tick boxes to the task board. A second agent turns ticked boxes into tasks. So the review step exists, but two systems away from the meeting.

## 2. What changes

### Rows, not a blob

New table `action_items`, one row per item:

| Column | Notes |
|---|---|
| `id`, `media_object_id`, `owner_id` | |
| `position` | display order |
| `text`, `timestamp_sec` | editable text; timestamp links to the moment |
| `origin` | `ai` (notes pipeline), `live` (noticed during the call), `manual` |
| `state` | `suggested`, `approved`, `rejected` |
| `kind` | `commitment`, `recommendation`, `decision`, `question`, `reference` (advisory) |
| `assignee_person_id`, `assignee_label` | a Person when known, else free text; null = unknown |
| `is_mine` | the assignee is the note owner (`people.is_self`) |
| `project` | free-text key, defaults from the note's folder |
| `due_on` | optional |
| `edited_at` | set when the user changes text, assignee, project or due date |
| `external_ref`, `external_url` | written back by whatever created a task from it |

`media_objects.actions_finalized_at` marks the meeting as reviewed. Reopening clears it.

`ai_outputs.action_items` stays as the pipeline's raw output. Every reader (desktop, web, share page, exports, MCP) moves to the rows: before finalizing they show suggested and approved rows; after, approved only.

### Regeneration never undoes a decision

When notes are regenerated, only rows that are still `suggested`, `origin = ai` and never edited are replaced. Approved, rejected, edited, manual and live rows stay. A new AI item that matches a rejected row's text is not re-added.

### Classification moves into the pipeline

The notes job already has the transcript, attendee names and speaker names. One more structured call per meeting fills `kind`, the assignee and `is_mine` for each item, with the same questions the outside classifier asks today. Advisory only: it sets defaults, never state. If the model is unavailable the rows are created without it.

### The review surface

On the desktop note, the action items panel becomes the review:

- Each row: a tick (approve), the text (click to edit), an assignee chip, a project chip, and delete.
- **Approve mine**: one click ticks every row where `is_mine` and `kind` is a commitment. This is the default path and should take seconds.
- Add a row by typing at the bottom.
- **Finalize (n)**: locks the list. Unticked rows become rejected. The button says how many items will be kept.
- A finished note that has not been finalized shows "n actions to review" on its row in the home list, and at the top of the note.
- After finalizing: approved rows only, each with a link to the task created from it once one exists. "Reopen" is in the menu.

The web note page gets the same rows and buttons, without the keyboard polish, so a call can be finalized from a phone.

### What the live partner adds

Items the partner noticed during the call (`partner_events`, lane `heard`) are matched to the pipeline's items when the notes arrive. A match marks the row `origin = live`; an unmatched one is added as its own suggested row. They are never pre-approved.

### Different calls, different handling

Two layers, kept apart on purpose:

- **In Loomola (generic):** a review profile per folder, with an optional calendar-title pattern for a call type. It sets defaults only: which rows "Approve mine" selects (mine only, or everyone's), the default project, and whether videos in that folder get action items at all. Stored per user.
- **Outside Loomola (specific to one person's setup):** where finalized items go. The sync job reads finalized meetings and applies its own routing, e.g. "my items from this folder become tasks in this project; other people's items from team calls go to the team board". That keeps destinations, board ids and people's names out of this public repo.

### API and MCP

- `GET /api/recordings/:id/action-items`, `POST` (add), `PATCH /:itemId` (text, state, assignee, project, due), `DELETE /:itemId`.
- `POST /api/recordings/:id/action-items/finalize` and `/reopen`.
- MCP `loomola_action_items` gains `state`, `finalized` and the new fields, and a `finalizedOnly` filter. New `loomola_action_item_link { id, externalRef, externalUrl }` so the sync can write back the task it made.

## 3. The downstream change (outside this repo)

The sync stops creating a review item. It reads `finalizedOnly` meetings, creates one task per approved item under its routing rules, and writes the link back. Meetings recorded before the cut-over keep their existing review items; nothing is backfilled.

## 4. How to tell it works

The outside judge is history: past review items on the task board record which extracted items were ticked.

- **Defaults:** replay those meetings through the new classifier. Pass = "Approve mine" would have selected at least 90% of the ticked items and no more than 1 in 10 of the unticked ones.
- **Speed:** finalizing a typical call takes under a minute, measured on real calls for two weeks.
- **Safety:** unit tests that regeneration cannot change an approved, rejected or edited row, and that nothing is exposed as finalized before the button is pressed.

## 5. Phases

1. **Rows and API.** Table, migration that copies existing items in as `suggested`, endpoints, readers moved over. No visible change.
2. **Desktop review.** The panel, Approve mine, Finalize, the "to review" marker.
3. **Classifier in the pipeline**, scored against history before it sets any default.
4. **Sync cut-over** and write-back. The review item on the task board goes away.
5. **Web review**, review profiles, live-partner matching.

## 6. Decisions (Ian, 2026-12-10)

1. **One task system downstream, and it may change.** Finalized items go to the task board only; the team tool is no longer a destination. Loomola must not know which task system it is: it exposes finalized items and accepts a link back (`external_ref`, `external_url`), nothing more. Swapping task managers means changing the sync, not Loomola.
2. **Other people's items stay in the note.** Nothing is sent anywhere for them, for now.
3. **Share page shows approved items only** once a meeting is finalized.
4. **Old meetings are left as they are.** Nothing before the cut-over is marked finalized.
5. **Audio notes only to start.** Screen recordings keep today's read-only list. Revisit if reviewing them would improve accuracy enough to be worth the extra step.
6. **No auto-finalize.** An unreviewed meeting sends nothing downstream, so the UI has to make "not reviewed yet" hard to miss: the marker on the home list and at the top of the note, and a count of meetings waiting.
