import type { DictionaryTerm } from "@/db/queries/dictionary-terms";
import type { WordTimestamp } from "@/db/queries/transcripts";

export function buildVariantReplacementMap(
  terms: Pick<DictionaryTerm, "id" | "term" | "variantOf">[],
): Map<string, string> {
  const byId = new Map(terms.map((term) => [term.id, term]));
  const replacements = new Map<string, string>();

  for (const term of terms) {
    if (!term.variantOf) continue;
    const canonical = byId.get(term.variantOf);
    if (!canonical) continue;
    replacements.set(term.term.toLowerCase(), canonical.term);
  }

  return replacements;
}

export function collapseDictionaryVariants(
  fullText: string,
  words: WordTimestamp[],
  replacements: Map<string, string>,
): { fullText: string; words: WordTimestamp[] } {
  if (replacements.size === 0) return { fullText, words };

  const keys = [...replacements.keys()]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (!keys.length) return { fullText, words };
  // One pass prevents cascades and treats dollar signs in names literally.
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}_])(?:${keys.map(escapeRegExp).join("|")})(?![\\p{L}\\p{M}\\p{N}_])`,
    "giu",
  );
  const replaceText = (text: string) =>
    text.replace(
      pattern,
      (match) => replacements.get(match.toLowerCase()) ?? match,
    );
  const boundary = (i: number) =>
    i > 0 &&
    (words[i].speaker !== words[i - 1].speaker ||
      words[i].start - words[i - 1].end > 0.9);
  // Align boundaries without rebuilding the text, which may contain paragraphs.
  const lower = fullText.toLowerCase();
  let text = "",
    from = 0,
    cursor = 0;
  for (let i = 0; i < words.length; i++) {
    const term = words[i].word.toLowerCase().replace(/^\p{P}+|\p{P}+$/gu, "");
    if (!term) continue;
    const offset = lower.indexOf(term, cursor);
    if (offset < 0) continue;
    if (boundary(i)) {
      text += replaceText(fullText.slice(from, offset));
      from = offset;
    }
    cursor = offset + term.length;
  }
  text += replaceText(fullText.slice(from));

  const rewritten: WordTimestamp[] = [];
  const span = Math.min(8, Math.max(...keys.map((k) => k.split(" ").length)));
  for (let i = 0; i < words.length; i++) {
    const first = words[i];
    let phrase = "";
    let hit: WordTimestamp | undefined;
    let last = i;
    for (let j = i; j < Math.min(words.length, i + span); j++) {
      const next = words[j];
      if (
        j > i &&
        (first.speaker !== next.speaker || next.start - words[j - 1].end > 0.9)
      )
        break;
      phrase += (j === i ? "" : " ") + next.word;
      const parts = phrase.match(/^([\p{P}]*)(.*?)([\p{P}]*)$/u);
      if (!parts) continue;
      const replacement = replacements.get(parts[2].toLowerCase());
      if (replacement) {
        hit = {
          ...first,
          word: parts[1] + replacement + parts[3],
          end: next.end,
        };
        last = j;
      }
    }
    rewritten.push(hit ?? first);
    i = last;
  }
  return { fullText: text, words: rewritten };
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
