import { expect, it } from "vitest";
import { progressLabel, progressSummary } from "@/lib/action-items/progress";

const now = Date.now();
function row(externalStatus: string | null, age = 0) {
  return { externalStatus, externalCheckedAt: externalStatus ? new Date(now - age) : null,
    externalRef: "DEMO-1", externalUrl: "https://example.org/DEMO-1" };
}

it("counts linked statuses independently of acceptance and delivery", () => {
  const report = progressSummary([row("completed"), row("completed"), row("in_progress"),
    row("canceled"), row("waiting"), row("review"), row(null), { ...row("completed"), externalUrl: null }], now);
  expect(report?.message).toBe("2 completed · 1 in progress · 1 in review · 1 waiting · 1 canceled · 1 not synced");
  expect(report?.stale).toBe(false);
  expect(progressSummary([row(null)])).toBeNull();
  expect(progressLabel("approved")).toBeNull();
});

it("uses the oldest check to flag stale information and reflects reopened work", () => {
  const reopened = row("pending", 3 * 3600000);
  const report = progressSummary([row("unavailable"), reopened], now);
  expect(report).toEqual({message:"1 pending · 1 unavailable", stale:true, checkedAt:reopened.externalCheckedAt?.toISOString()});
});
