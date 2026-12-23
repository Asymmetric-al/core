import { describe, expect, it } from "vitest";

import { staffWorkerName } from "../../../../../packages/api/src/shared/staff-worker-name";

const party = (
  security_level: string | null,
  display_name: string | null,
  public_alias: string | null,
) => ({ security_level, display_name, public_alias });

describe("the name staff see for a worker", () => {
  it.each(["standard", "sensitive"])(
    "is the Party's own name for a %s worker, never the alias",
    (level) => {
      expect(staffWorkerName(party(level, "  Esther Obi ", "Cedar"))).toBe(
        "Esther Obi",
      );
      expect(staffWorkerName(party(level, "   ", "Cedar"))).toBe(
        "Name not set",
      );
      expect(staffWorkerName(party(level, null, "Cedar"))).toBe("Name not set");
    },
  );

  it.each([
    "restricted",
    "high_risk",
    "Standard",
    "standard ",
    "unreviewed",
    "",
    null,
  ])(
    "is the alias alone for safety level %j, and withheld without one",
    (level) => {
      expect(staffWorkerName(party(level, "Esther Obi", " Cedar  "))).toBe(
        "Cedar",
      );
      expect(staffWorkerName(party(level, "Esther Obi", "  "))).toBe(
        "Name withheld",
      );
      expect(staffWorkerName(party(level, "Esther Obi", null))).toBe(
        "Name withheld",
      );
    },
  );

  it("is withheld when the worker's Party is missing or unreadable", () => {
    expect(staffWorkerName(null)).toBe("Name withheld");
    expect(staffWorkerName(undefined)).toBe("Name withheld");
  });
});
