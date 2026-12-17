import { describe, expect, it } from "vitest";

import {
  describeViolation,
  sortViolations,
  violationLog,
} from "../../e2e/helpers/policy-violation";
import type { PolicyViolation } from "../../e2e/helpers/policy-violation";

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

describe("the proof's record of violations (AL-2671 N6 part 3b, confirmation note 1)", () => {
  const SECRETS = /token=|proof#|#give|email=|user:secret|fund_id|\?x/;

  function recorded() {
    const log = violationLog();
    log.add(
      {
        seenBy: "report",
        directive: "connect-src",
        blocked: `${STORAGE}/storage/v1/object/upload/sign/a.png?token=proof#f`,
        at: "https://user:secret@localhost:24632/x?email=a%40b.test#give",
      },
      {
        seenBy: "page",
        directive: "img-src",
        blocked: "blob:http://localhost:24652/0b1c?x",
        at: "http://localhost:24652/checkout?fund_id=f1",
      },
    );

    return log;
  }

  it("holds each record without a query, a fragment or credentials from the moment it is added", () => {
    const taken = recorded().take();
    expect(taken).toEqual([
      {
        seenBy: "report",
        directive: "connect-src",
        blocked: `${STORAGE}/storage/v1/object/upload/sign/a.png`,
        at: "https://localhost:24632/x",
      },
      {
        seenBy: "page",
        directive: "img-src",
        blocked: "blob:",
        at: "http://localhost:24652/checkout",
      },
    ]);
  });

  it("prints none of them when a case expects no violation and finds one", () => {
    let printed = "";

    try {
      expect(recorded().take()).toEqual([]);
    } catch (error) {
      if (!(error instanceof Error)) {
        throw error;
      }

      const { message } = error;
      const actual = "actual" in error ? error.actual : undefined;
      printed = `${message} ${JSON.stringify(actual)}`;
    }

    expect(printed).toContain("upload/sign/a.png");
    expect(printed).not.toMatch(SECRETS);
  });

  it("prints none of them at the end of a case that left one", () => {
    const log = recorded();
    const described = log.describe();
    expect(described).toHaveLength(2);
    expect(described.join(" ")).not.toMatch(SECRETS);
    expect(log.take()).toHaveLength(2);
    expect(log.describe()).toEqual([]);
  });

  it("still counts a redacted record by its directive and blocked origin", () => {
    expect(sortViolations(recorded().take(), "connect-src", STORAGE)).toEqual({
      seenBy: ["report"],
      others: [
        {
          seenBy: "page",
          directive: "img-src",
          blocked: "blob:",
          at: "http://localhost:24652/checkout",
        },
      ],
    });
  });
});
