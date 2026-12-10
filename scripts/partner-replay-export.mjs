#!/usr/bin/env node
// Dump one past audio note as a replay file for scripts/partner-replay.mjs:
// its transcript cut into caption-like lines, its screenshot descriptions and
// the action items the notes pipeline produced after the call (the answer key).
//
//   DATABASE_URL=... node scripts/partner-replay-export.mjs <mediaId> <out.json>
//
// Read-only. The output holds a private transcript: keep it out of the repo.

import { writeFileSync } from "node:fs";
import postgres from "postgres";

/** Words → lines roughly the size live captions arrive in: one speaker, one sentence or ~12 s. */
export function wordsToLines(words, selfSpeakers = new Set()) {
  const lines = [];
  let current = null;
  const flush = () => {
    if (current) lines.push({ ...current, seq: lines.length + 1, text: current.text.trim() });
    current = null;
  };
  for (const word of words) {
    const speaker = word.speaker ?? 0;
    if (current && (current.speakerIdx !== speaker || word.start - current.endSec > 1.5 || word.end - current.startSec > 12)) flush();
    current ??= {
      speakerIdx: speaker, speaker, source: selfSpeakers.has(speaker) ? "mic" : "system",
      text: "", startSec: word.start, endSec: word.end,
    };
    current.text += ` ${word.word}`;
    current.endSec = word.end;
    if (/[.?!]$/.test(word.word)) flush();
  }
  flush();
  return lines.map(({ speakerIdx: _drop, ...line }) => line);
}

async function main() {
  const [mediaId, out] = process.argv.slice(2);
  if (!mediaId || !out || !process.env.DATABASE_URL) {
    console.error("usage: DATABASE_URL=... partner-replay-export.mjs <mediaId> <out.json>");
    process.exit(1);
  }
  const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false });
  try {
    const [media] = await sql`select id, title, calendar_event_title, duration_seconds from media_objects where id = ${mediaId}`;
    const [transcript] = await sql`select word_timestamps from transcripts where media_object_id = ${mediaId} order by created_at desc limit 1`;
    const [ai] = await sql`select summary, action_items from ai_outputs where media_object_id = ${mediaId} limit 1`;
    const self = await sql`select sa.speaker_idx from speaker_assignments sa join people p on p.id = sa.person_id where sa.media_object_id = ${mediaId} and p.is_self and sa.dismissed_at is null`;
    const shots = await sql`select offset_ms, description from note_attachments where media_object_id = ${mediaId} and kind = 'screenshot' and coalesce(description, '') <> '' order by offset_ms`;
    if (!media || !transcript) throw new Error("no such note, or it has no transcript");
    const lines = wordsToLines(transcript.word_timestamps ?? [], new Set(self.map((row) => row.speaker_idx)));
    writeFileSync(out, JSON.stringify({
      id: media.id, title: media.title, calendarEventTitle: media.calendar_event_title,
      durationSeconds: Number(media.duration_seconds ?? lines.at(-1)?.endSec ?? 0),
      lines,
      screenshots: shots.map((s) => ({ atSec: Math.round(s.offset_ms / 1000), description: s.description })),
      actionItems: ai?.action_items ?? [],
      summary: ai?.summary ?? "",
    }, null, 1));
    console.log(JSON.stringify({ out, lines: lines.length, screenshots: shots.length, actionItems: (ai?.action_items ?? []).length }));
  } finally {
    await sql.end();
  }
}

if (process.argv[1]?.endsWith("partner-replay-export.mjs")) await main();
