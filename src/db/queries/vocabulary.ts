import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { voiceinkDictionaries as imports } from "@/db/schema";
import { listDictionaryTerms } from "./dictionary-terms";
import { mergeVocabulary } from "@/lib/dictionary/vocabulary";

export async function importedDictionary(ownerId: string) {
  const [snapshot] = await db
    .select()
    .from(imports)
    .where(eq(imports.ownerId, ownerId));
  return snapshot;
}

export async function vocabularyFor(ownerId: string) {
  const [manual, snapshot] = await Promise.all([
    listDictionaryTerms(ownerId),
    importedDictionary(ownerId),
  ]);
  return mergeVocabulary(manual, snapshot);
}

export async function syncDictionary(
  ownerId: string,
  data: { words: string[]; corrections: [string, string][]; dryRun: boolean },
) {
  const { words, corrections, dryRun } = data;
  if (dryRun) {
    const old = await importedDictionary(ownerId);
    return (
      JSON.stringify(old?.words) !== JSON.stringify(words) ||
      JSON.stringify(old?.corrections) !== JSON.stringify(corrections)
    );
  }
  const result = await db
    .insert(imports)
    .values({ ownerId, words, corrections })
    .onConflictDoUpdate({
      target: imports.ownerId,
      set: { words, corrections, updatedAt: sql`now()` },
      setWhere: sql`${imports.words} is distinct from excluded.words or ${imports.corrections} is distinct from excluded.corrections`,
    })
    .returning({ id: imports.ownerId });
  return result.length > 0;
}
