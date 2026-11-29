"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { cn } from "@/lib/cn";
import { REVIEW_STATUS_LABEL, type ReviewStatus } from "@/lib/review/review-status";

const TONE: Record<ReviewStatus, string> = {
  approved: "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  needs_changes: "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400",
};

export function ReviewStatusBadge({ status, className }: { status: ReviewStatus | null; className?: string }) {
  if (!status) return null;
  return (
    <span className={cn("rounded-full border px-2 py-px text-xs font-medium", TONE[status], className)}>
      {REVIEW_STATUS_LABEL[status]}
    </span>
  );
}

/** Small dot for a version pill (title carries the words). */
export function ReviewStatusDot({ status }: { status: ReviewStatus | null }) {
  if (!status) return null;
  return (
    <span
      aria-label={REVIEW_STATUS_LABEL[status]}
      title={REVIEW_STATUS_LABEL[status]}
      className={cn("ml-1 inline-block h-1.5 w-1.5 rounded-full align-middle", status === "approved" ? "bg-emerald-500" : "bg-amber-500")}
    />
  );
}

/** Owner control: set or clear a video's review status. */
export function ReviewStatusControl({ recordingId, status }: { recordingId: string; status: ReviewStatus | null }) {
  const router = useRouter();
  const [value, setValue] = useState<ReviewStatus | "">(status ?? "");
  const [busy, setBusy] = useState(false);
  async function change(next: ReviewStatus | "") {
    const previous = value;
    setValue(next);
    setBusy(true);
    try {
      const res = await fetch(`/api/recordings/${recordingId}/review-status`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: next === "" ? null : next }),
      });
      if (!res.ok) throw new Error(String(res.status));
      router.refresh();
    } catch {
      setValue(previous);
      toast.error("Couldn't update the review status.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <select
      aria-label="Review status"
      value={value}
      disabled={busy}
      onChange={(e) => void change(e.target.value as ReviewStatus | "")}
      className={cn(
        "rounded-full border px-2 py-px text-xs font-medium",
        value ? TONE[value] : "border-border bg-transparent text-text-muted"
      )}
    >
      <option value="">No status</option>
      <option value="needs_changes">Needs changes</option>
      <option value="approved">Approved</option>
    </select>
  );
}
