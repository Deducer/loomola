import { z } from "zod";
import type { DictionaryTerm } from "@/db/queries/dictionary-terms";
import { buildVariantReplacementMap } from "./transcript-rewrite";

const key = (text: string) =>
  text.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
const spelling = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[\p{L}\p{M}\p{N} .’'&-]+$/u)
  .refine(
    (s) =>
      /\p{L}/u.test(s) &&
      !/\d{4}|[A-Za-z0-9]{28}/.test(s) &&
      s.split(" ").length <= 8 &&
      s.trim() === s &&
      !s.includes("  "),
  );
const correction = spelling.refine((s) => !/\.[a-z]{2,}(?:$| )/i.test(s));
export const syncPayload = z
  .object({
    words: z.array(spelling).min(1).max(1000),
    corrections: z.array(z.tuple([correction, correction])).max(1000),
    dryRun: z.boolean(),
  })
  .strict()
  .refine(({ words, corrections }) => {
    const targets = new Set(
      [...words, ...corrections.map(([, right]) => right)].map(key),
    );
    const sources = new Set(corrections.map(([wrong]) => key(wrong)));
    return (
      sources.size === corrections.length &&
      corrections.every(
        ([wrong, right]) =>
          !targets.has(key(wrong)) &&
          wrong.length >= 2 &&
          right.length <= Math.max(12, wrong.length * 3),
      )
    );
  });

type Snapshot = Omit<z.infer<typeof syncPayload>, "dryRun">;
export function mergeVocabulary(
  manual: Pick<DictionaryTerm, "term" | "id" | "variantOf">[],
  imported?: Snapshot,
) {
  const preferred = new Map(
    manual.filter((t) => !t.variantOf).map((t) => [key(t.term), t.term]),
  );
  const reserved = new Set(manual.map((t) => key(t.term)));
  const replacements = buildVariantReplacementMap(manual);
  for (const word of imported?.words ?? []) {
    if (!reserved.has(key(word)) && !preferred.has(key(word)))
      preferred.set(key(word), word);
  }
  for (const [wrong, right] of imported?.corrections ?? []) {
    if (
      reserved.has(key(wrong)) ||
      (reserved.has(key(right)) && !preferred.has(key(right)))
    )
      continue;
    const canonical = preferred.get(key(right)) ?? right;
    preferred.set(key(right), canonical);
    replacements.set(key(wrong), canonical);
  }
  return { terms: [...preferred.values()], replacements };
}

// Prioritise attendees and handwritten names. Bound encoded query size too.
export function speechHints(terms: string[], attendees: string[] = []) {
  const seen = new Set<string>();
  const hints: string[] = [];
  let remaining = 3600;
  for (const term of [...attendees, ...terms]) {
    if (hints.length >= 100) break;
    if (!term.trim() || seen.has(key(term)) || /[:,\r\n]/.test(term)) continue;
    const size = encodeURIComponent(term).length + 10;
    if (size > remaining) continue;
    remaining -= size;
    hints.push(term);
    seen.add(key(term));
  }
  return hints;
}
