export const REVIEW_STATUSES = ["approved", "needs_changes"] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export const REVIEW_STATUS_LABEL: Record<ReviewStatus, string> = {
  approved: "Approved",
  needs_changes: "Needs changes",
};

/** `null` clears; anything else must be a known status. */
export function parseReviewStatus(raw: unknown): { ok: true; status: ReviewStatus | null } | { ok: false } {
  if (raw === null) return { ok: true, status: null };
  return typeof raw === "string" && (REVIEW_STATUSES as readonly string[]).includes(raw)
    ? { ok: true, status: raw as ReviewStatus }
    : { ok: false };
}
