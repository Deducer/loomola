import { describe, expect, it } from "vitest";
import { mergeGenerated, type ExistingRow } from "@/lib/action-items/merge";

const row = (id: string, text: string, over: Partial<ExistingRow> = {}): ExistingRow => ({
  id, text, origin: "ai", state: "suggested", editedAt: null, ...over,
});

describe("mergeGenerated", () => {
  it("replaces untouched AI suggestions with the new list", () => {
    const result = mergeGenerated([row("a", "Send the cut")], [{ text: "Book the room" }], false);
    expect(result).toEqual({ deleteIds: ["a"], insert: [{ text: "Book the room" }] });
  });

  it("keeps approved, rejected, edited, manual and live rows", () => {
    const existing = [
      row("a", "Approved one", { state: "approved" }),
      row("b", "Rejected one", { state: "rejected" }),
      row("c", "Edited one", { editedAt: new Date() }),
      row("d", "Typed one", { origin: "manual", state: "approved" }),
      row("e", "Heard live", { origin: "live" }),
      row("f", "Plain suggestion"),
    ];
    expect(mergeGenerated(existing, [], false).deleteIds).toEqual(["f"]);
  });

  it("does not bring back something the owner rejected, or duplicate a kept row", () => {
    const existing = [row("a", "Send the cut.", { state: "rejected" }), row("b", "Book the room", { state: "approved" })];
    const result = mergeGenerated(existing, [{ text: "send the cut" }, { text: "Book the room!" }, { text: "Call Sam" }, { text: "Call Sam." }], false);
    expect(result.insert).toEqual([{ text: "Call Sam" }]);
  });

  it("changes nothing once the meeting is finalised", () => {
    expect(mergeGenerated([row("a", "Plain suggestion")], [{ text: "New" }], true)).toEqual({ deleteIds: [], insert: [] });
  });
});
