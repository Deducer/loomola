// What the action item review panel's header and buttons say. Same rules as
// the desktop's `ActionReviewSummary` (desktop/.../Notes/ActionItemReview.swift):
// keep the two in step.

export type ReviewItem = {
  id: string;
  text: string;
  timestampSec: number | null;
  origin: string;
  state: "suggested" | "approved" | "rejected";
  isMine: boolean | null;
  assigneeLabel: string | null;
  progress?: string | null;
  externalRef: string | null;
  externalUrl: string | null;
};

export type ReviewSummary = {
  finalized: boolean;
  approved: number;
  waiting: number;
  bulkTitle: string | null;
  bulkIds: string[];
  headline: string;
  finalizeTitle: string;
};

export function reviewSummary(finalized: boolean, items: ReviewItem[]): ReviewSummary {
  const approved = items.filter((item) => item.state === "approved").length;
  const suggested = items.filter((item) => item.state === "suggested");
  const waiting = finalized ? 0 : suggested.length;
  let bulkTitle: string | null = null;
  let bulkIds: string[] = [];
  if (!finalized && suggested.length > 0) {
    if (items.some((item) => item.isMine !== null)) {
      const mine = suggested.filter((item) => item.isMine === true);
      if (mine.length > 0) {
        bulkTitle = `Accept mine (${mine.length})`;
        bulkIds = mine.map((item) => item.id);
      }
    } else {
      bulkTitle = `Accept all (${suggested.length})`;
      bulkIds = suggested.map((item) => item.id);
    }
  }
  const headline = finalized
    ? approved === 1
      ? "1 accepted · Review finalized"
      : `${approved} accepted · Review finalized`
    : waiting > 0
      ? waiting === 1
        ? "1 to review"
        : `${waiting} to review`
      : "Ready to finalize";
  const finalizeTitle = approved === 0 ? "Finalize without items" : `Finalize review (${approved})`;
  return { finalized, approved, waiting, bulkTitle, bulkIds, headline, finalizeTitle };
}

/** Only http(s) links from a task system are shown as links. */
export function safeExternalUrl(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}
