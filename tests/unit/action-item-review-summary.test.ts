import { describe, expect, it } from "vitest";
import { reviewSummary, safeExternalUrl, type ReviewItem } from "@/lib/action-items/review-summary";

function item(id: string, state: ReviewItem["state"], isMine: boolean | null = null): ReviewItem {
  return { id, text: `Item ${id}`, timestampSec: null, origin: "ai", state, isMine, assigneeLabel: null, externalRef: null, externalUrl: null };
}

describe("reviewSummary", () => {
  it("offers Approve all when nobody knows whose items are whose", () => {
    const s = reviewSummary(false, [item("a", "suggested"), item("b", "approved"), item("c", "suggested")]);
    expect(s.bulkTitle).toBe("Approve all (2)");
    expect(s.bulkIds).toEqual(["a", "c"]);
    expect(s.headline).toBe("2 to review");
    expect(s.finalizeTitle).toBe("Finalize (1)");
  });

  it("offers Approve mine once the server marks ownership", () => {
    const s = reviewSummary(false, [item("a", "suggested", true), item("b", "suggested", false)]);
    expect(s.bulkTitle).toBe("Approve mine (1)");
    expect(s.bulkIds).toEqual(["a"]);
  });

  it("offers no bulk button when none of the suggestions are mine", () => {
    const s = reviewSummary(false, [item("b", "suggested", false)]);
    expect(s.bulkTitle).toBeNull();
  });

  it("reads as finalized with nothing waiting", () => {
    const s = reviewSummary(true, [item("a", "approved")]);
    expect(s.headline).toBe("1 action, finalized");
    expect(s.waiting).toBe(0);
    expect(s.bulkTitle).toBeNull();
  });

  it("says Ready to finalize and Finalize with none when everything is decided and nothing kept", () => {
    const s = reviewSummary(false, []);
    expect(s.headline).toBe("Ready to finalize");
    expect(s.finalizeTitle).toBe("Finalize with none");
  });
});

describe("safeExternalUrl", () => {
  it("keeps http(s) and drops other schemes", () => {
    expect(safeExternalUrl("https://example.com/t/1")).toBe("https://example.com/t/1");
    expect(safeExternalUrl("javascript:alert(1)")).toBeNull();
    expect(safeExternalUrl("not a url")).toBeNull();
    expect(safeExternalUrl(null)).toBeNull();
  });
});
