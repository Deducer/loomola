# Web and desktop parity

Loomola has two clients on one backend: the Next.js web app (`src/`) and the
macOS app (`desktop/`). This page says how they stay looking and working like
one product.

## One token file

`design/tokens.json` holds every colour, radius and spacing value for both
apps. `npm run tokens` writes:

- `src/app/tokens.css`: CSS variables, imported by `src/app/globals.css` and
  mapped to Tailwind classes (`bg-bg`, `text-text-muted`, `bg-ai`, ...).
- `desktop/.../UI/DesignSystem/Tokens/DSTokens.generated.swift`: read by
  `DSColor`, `DSRadius` and `DSSpacing`.

Never edit either generated file. `npm test` (`tests/unit/design-tokens.test.ts`)
fails when one is stale.

Fonts are the same families on both sides: Newsreader for note titles and
display headings, Inter for text, a mono for timecodes. Web loads them with
`next/font` in `src/app/layout.tsx`; desktop bundles them.

In components use the token classes only. No raw palette classes
(`text-emerald-400`, `bg-red-500/10`) and no hex. Brand theming on share
pages is the one exception: it comes from the brand profile.

## Which side leads

| Surface | Leads | The other side follows |
|---|---|---|
| Note page (header, tabs, transcript, action item review, generate) | Desktop | Web |
| Home list, sidebar, favorites | Desktop | Web |
| Share page `/v/:slug`, comments, versions | Web | Desktop links out |
| Edit page, brands, settings for users and invites | Web | n/a |

"Leads" means: design the change there first, then port it in the same
change or file the port as a follow-up the same day.

## The note page, on both sides

- **Title:** Newsreader, about 30 px, no border.
- **Header row:** a segmented `[My notes | Transcript]` pill. Clicking the
  active notes segment toggles My notes and Enhanced once notes are
  generated. While the note records, the transcript segment shows three
  breathing dots.
- **Date pill** on the right: "Today", "Yesterday" or "Mon, Oct 26"
  (`datePillLabel` on web, `DatePillModel` on desktop, same tests).
  Attendees live in its popover.
- **Top right:** more actions, folder, copy link.
- **Transcript** is a tab of the same pane, not a drawer.
- **Action items:** once a note has reviewable rows, both sides show the
  review (tick to approve, edit, delete, add, Finalize, Reopen) with the same
  wording (`reviewSummary` on web, `ActionReviewSummary` on desktop). Older
  notes keep the read-only list.
- **Generate notes:** a floating accent pill above the bottom bar. It hides
  once notes match the chosen template.
- **Bottom bar:** player, then Copy text and Save to Obsidian.

## Copy

Use the same words on both sides: "Videos" (not Recordings) for the video
library, "New note", "My notes", "Enhanced", "Transcript", "finalize" (US
spelling).

## Known gaps

- Web has no "Coming up" calendar list: calendars are read by the desktop
  app only.
- Web home keeps separate Notes and Videos tabs; desktop shows both kinds
  in one list.
- Web still has the top navigation bar; desktop's rail also holds settings
  and the account menu.

## Checking a change

Every pull request that touches either client answers the parity questions
in `.github/PULL_REQUEST_TEMPLATE.md`. There are no automated screenshot
diffs: look at both apps.
