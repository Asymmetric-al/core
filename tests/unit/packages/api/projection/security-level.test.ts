import { describe, expect, it } from "vitest";

import { SECURITY_LEVELS as WORKER_LEVELS } from "../../../../../packages/api/src/admin/workers/envelopes";
import {
  SECURITY_LEVELS,
  effectiveSensitivity,
  isIdentityProtected,
  securityLevelRank,
  strictestSecurityLevel,
} from "../../../../../packages/api/src/projection/index";

describe("security level order", () => {
  it("has one order, which the worker screens share", () => {
    expect(SECURITY_LEVELS).toEqual([
      "standard",
      "sensitive",
      "restricted",
      "high_risk",
    ]);
    expect(SECURITY_LEVELS.map(securityLevelRank)).toEqual([0, 1, 2, 3]);
    expect(WORKER_LEVELS).toBe(SECURITY_LEVELS);
  });

  it.each([undefined, null, "", "Standard", "toString", "level_5"])(
    "ranks the unknown level %j as the strictest",
    (level) => {
      expect(securityLevelRank(level)).toBe(securityLevelRank("high_risk"));
      expect(strictestSecurityLevel("standard", level)).toBe("high_risk");
      expect(isIdentityProtected(level)).toBe(true);
    },
  );

  it("is a meet: the strictest wins in any order or grouping", () => {
    for (const a of SECURITY_LEVELS) {
      expect(strictestSecurityLevel(a, a)).toBe(a);

      for (const b of SECURITY_LEVELS) {
        const meet = strictestSecurityLevel(a, b);
        expect(meet).toBe(strictestSecurityLevel(b, a));
        expect(securityLevelRank(meet)).toBe(
          Math.max(securityLevelRank(a), securityLevelRank(b)),
        );

        for (const c of SECURITY_LEVELS) {
          expect(strictestSecurityLevel(meet, c)).toBe(
            strictestSecurityLevel(a, strictestSecurityLevel(b, c)),
          );
        }
      }
    }
  });

  it("treats no level at all as the strictest", () => {
    expect(strictestSecurityLevel()).toBe("high_risk");
  });
});

describe("effective sensitivity", () => {
  it.each(["standard", "sensitive"])("keeps the category at %s", (level) => {
    expect(effectiveSensitivity("public", level)).toBe("public");
    expect(effectiveSensitivity("financial", level)).toBe("financial");
  });

  it.each(["restricted", "high_risk", "unheard_of", null, undefined])(
    "raises a public field to security at %j",
    (level) => {
      expect(effectiveSensitivity("public", level)).toBe("security");
    },
  );

  it("fails closed on an unknown category", () => {
    expect(effectiveSensitivity("open", "standard")).toBe("security");
    expect(effectiveSensitivity(undefined, "standard")).toBe("security");
  });

  it("never turns care data into identity data that clearance would open", () => {
    expect(effectiveSensitivity("care", "high_risk")).toBe("care");
  });
});
