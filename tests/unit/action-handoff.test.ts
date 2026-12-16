import { describe, expect, it } from "vitest";
import { handoff, NOTE_ONLY, type Routing } from "@/lib/action-items/handoff";

const cfg: Routing = { name: "Tracker", projects: ["FILM", "OPS"], folders: { Film: "FILM" },
  excluded: ["Separate"], since: "2026-01-01T00:00:00Z", minutes: 30, days: 14, browse: "https://example.org/" };
const date = new Date("2026-01-02T00:00:00Z");
const row = { state: "approved", project: null, externalRef: null };
const linked = { ...row, externalRef: "FILM-1" };
const other = { ...row, externalRef: NOTE_ONLY };
const now = date.getTime();
describe("action handoff", () => {
  it("hides on unconfigured and legacy notes", () => {
    expect(handoff(null, date, "Film", date, [row], now)).toBeNull();
    expect(handoff(cfg, new Date(0), "Film", date, [row], now)).toBeNull();
    expect(handoff(cfg, date, "Film", null, [], now)).toBeNull();
    expect(handoff(cfg, date, "Film", date, [], now)).toBeNull();
  });
  it("previews the folder and respects project overrides", () => {
    expect(handoff(cfg, date, "Film", null, [row], now)?.message).toContain("FILM");
    expect(handoff(cfg, date, "Film", null, [{ ...row, project: " ops " }], now)?.message).toContain("OPS");
    expect(handoff(cfg, date, null, date, [row, { ...row, project: "OPS" }], now)?.state).toBe("blocked");
    expect(handoff(cfg, date, "Separate", date, [row], now)?.message).toContain("Separate");
  });
  it("requires receipts and flags delays", () => {
    expect(handoff(cfg, date, "Film", date, [linked, row], now)?.state).toBe("waiting");
    expect(handoff(cfg, date, "Film", date, [row], now + 3600000)?.state).toBe("blocked");
    expect(handoff(cfg, date, "Film", date, [linked, other], now)).toEqual({state:"complete", message:"1 in Tracker · 1 note only"});
    expect(handoff(cfg, date, "Film", null, [linked], now)?.message).toContain("Reopened");
  });
});
