export const progressStates = [
  "completed", "in_progress", "review", "waiting", "pending", "canceled", "unavailable",
] as const;
export type ProgressState = typeof progressStates[number];

const labels: Record<ProgressState, string> = {
  completed: "Completed", in_progress: "In progress", review: "In review",
  waiting: "Waiting", pending: "Pending", canceled: "Canceled", unavailable: "Unavailable",
};

type LinkedItem = {
  externalRef: string | null;
  externalUrl: string | null;
  externalStatus: string | null;
  externalCheckedAt: Date | null;
};

export function progressLabel(status: string | null) {
  return status && Object.hasOwn(labels, status) ? labels[status as ProgressState] : null;
}

/** Never infer completion from approval, delivery, or a missing work item. */
export function progressSummary(items: LinkedItem[], now = Date.now()) {
  const linked = items.filter(item => item.externalRef && item.externalUrl);
  const counts = new Map<string, number>();
  let oldest = Infinity;
  for (const item of linked) {
    const label = progressLabel(item.externalStatus) ?? "Not synced";
    counts.set(label, (counts.get(label) ?? 0) + 1);
    if (item.externalCheckedAt) oldest = Math.min(oldest, item.externalCheckedAt.getTime());
  }
  if (!Number.isFinite(oldest)) return null;
  const message = [...Object.values(labels), "Not synced"]
    .filter(label => counts.has(label))
    .map(label => `${counts.get(label)} ${label.toLowerCase()}`).join(" · ");
  return { message, stale: now - oldest > 2 * 60 * 60 * 1000, checkedAt: new Date(oldest).toISOString() };
}
