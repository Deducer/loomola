import { describe, expect, it } from "vitest";
import { datePillLabel } from "@/lib/notes/date-pill";

describe("datePillLabel", () => {
  const now = new Date(2026, 11, 10, 15, 0);

  it("says Today and Yesterday by calendar day, not 24 hours", () => {
    expect(datePillLabel(new Date(2026, 11, 10, 0, 5), now)).toBe("Today");
    expect(datePillLabel(new Date(2026, 11, 9, 23, 59), now)).toBe("Yesterday");
  });

  it("names older days with weekday, adding the year only for other years", () => {
    expect(datePillLabel(new Date(2026, 10, 26), now, "en-US")).toBe("Thu, Nov 26");
    expect(datePillLabel(new Date(2025, 10, 26), now, "en-US")).toBe("Wed, Nov 26, 2025");
  });

  it("handles the first of the month", () => {
    const first = new Date(2026, 11, 1, 9, 0);
    expect(datePillLabel(new Date(2026, 10, 30, 22, 0), first)).toBe("Yesterday");
  });
});
