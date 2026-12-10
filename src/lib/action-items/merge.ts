// What happens to a note's reviewable rows when the notes pipeline produces
// a fresh list. The owner's decisions always win: only rows that are still
// untouched AI suggestions are replaced.

export type ExistingRow = {
  id: string;
  text: string;
  origin: string;
  state: string;
  editedAt: Date | null;
};

export type GeneratedItem = { text: string; timestamp_sec?: number | null };

export const normText = (text: string) =>
  text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const untouched = (row: ExistingRow) =>
  row.origin === "ai" && row.state === "suggested" && row.editedAt === null;

export function mergeGenerated(
  existing: ExistingRow[],
  generated: GeneratedItem[],
  finalized: boolean
): { deleteIds: string[]; insert: GeneratedItem[] } {
  // A finalised meeting is the record. Regenerating its notes changes nothing here.
  if (finalized) return { deleteIds: [], insert: [] };
  const kept = existing.filter((row) => !untouched(row));
  const taken = new Set(kept.map((row) => normText(row.text)));
  const insert: GeneratedItem[] = [];
  for (const item of generated) {
    const key = normText(item.text ?? "");
    // Skips duplicates and anything the owner already approved, rejected or rewrote.
    if (!key || taken.has(key)) continue;
    taken.add(key);
    insert.push(item);
  }
  return { deleteIds: existing.filter(untouched).map((row) => row.id), insert };
}
