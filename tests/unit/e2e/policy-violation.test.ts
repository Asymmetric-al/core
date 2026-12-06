import { describe, expect, it } from "vitest";

import {
  describeViolation,
  sortViolations,
  type PolicyViolation,
} from "../../e2e/helpers/policy-violation";

const STORAGE = "http://127.0.0.1:24599";
const PAGE = "http://localhost:24632/";

function meant(seenBy: PolicyViolation["seenBy"]): PolicyViolation {
  return {
    seenBy,
    directive: "connect-src",
    blocked: `${STORAGE}/rest/v1/profiles?select=id`,
    at: PAGE,
  };
}

describe("the content policy proof's own reading of a violation (AL-2671 N6 part 3b, fix round)", () => {
  it("prints an address without its query, its fragment or its credentials", () => {
    expect(
      describeViolation({
        seenBy: "report",
        directive: "img-src",
        blocked: "https://user:secret@cdn.example.test/a.png?token=t#f",
        at: "http://localhost:24652/checkout?fund_id=f1#give",
      }),
    ).toBe(
      "report: img-src blocked https://cdn.example.test/a.png on http://localhost:24652/checkout",
    );
    expect(
      describeViolation({
        seenBy: "page",
        directive: "script-src-elem",
        blocked: "inline",
        at: "",
      }),
    ).toBe("page: script-src-elem blocked inline on (unknown)");
    expect(
      describeViolation({
        seenBy: "page",
        directive: "img-src",
        blocked: "blob:http://localhost:24652/0b1c?x",
        at: "about:blank?x",
      }),
    ).toBe("page: img-src blocked blob: on about:");
  });

  it("counts only the violation it meant, of its directive and its blocked origin, and keeps every other", () => {
    const otherOrigin: PolicyViolation = {
      seenBy: "page",
      directive: "connect-src",
      blocked: "https://elsewhere.example.test/x",
      at: PAGE,
    };
    const otherDirective: PolicyViolation = {
      seenBy: "report",
      directive: "img-src",
      blocked: `${STORAGE}/x.png`,
      at: PAGE,
    };
    expect(
      sortViolations([meant("page"), meant("report")], "connect-src", STORAGE),
    ).toEqual({ seenBy: ["page", "report"], others: [] });
    expect(
      sortViolations(
        [meant("page"), otherOrigin, meant("report"), otherDirective],
        "connect-src",
        STORAGE,
      ),
    ).toEqual({
      seenBy: ["page", "report"],
      others: [otherOrigin, otherDirective],
    });
    expect(
      sortViolations([otherOrigin], "connect-src", STORAGE).seenBy,
    ).toEqual([]);
  });
});
