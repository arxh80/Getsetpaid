import { describe, expect, it } from "vitest";
import { londonMidnight } from "@/lib/feedback/list";

describe("feedback date filters use UK calendar days", () => {
  it("starts a summer day at 23:00 UTC and a winter day at midnight", () => {
    expect(londonMidnight("2026-07-02")).toBe("2026-07-01T23:00:00.000Z");
    expect(londonMidnight("2026-01-02")).toBe("2026-01-02T00:00:00.000Z");
  });
  it("ends a day at the next London midnight, across a clock change and a month end", () => {
    expect(londonMidnight("2026-03-29", 1)).toBe("2026-03-29T23:00:00.000Z");
    expect(londonMidnight("2026-12-31", 1)).toBe("2027-01-01T00:00:00.000Z");
  });
});
