import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import * as designations from "@asym/lib/payments/checkout-designations";
import {
  buildCheckoutHref,
  parseCheckoutAmountCents,
  resolveCheckoutFundId,
} from "@asym/lib/payments/checkout-designations";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../../..");

describe("checkout designation links", () => {
  it("keeps public worker identity separate from the donation missionary UUID", () => {
    expect(
      buildCheckoutHref({
        amount: 100,
        missionaryId: "20000000-0000-0000-0000-000000000001",
        workerId: "miss-001",
      }),
    ).toBe(
      "/checkout?workerId=miss-001&missionary_id=20000000-0000-0000-0000-000000000001&amount=100",
    );
  });

  it("preserves canonical missionary and fund UUIDs", () => {
    expect(resolveCheckoutFundId("40000000-0000-0000-0000-000000000001")).toBe(
      "40000000-0000-0000-0000-000000000001",
    );
    expect(
      buildCheckoutHref({
        fundId: "40000000-0000-0000-0000-000000000001",
        missionaryId: "20000000-0000-0000-0000-000000000002",
      }),
    ).toBe(
      "/checkout?missionary_id=20000000-0000-0000-0000-000000000002&fund_id=40000000-0000-0000-0000-000000000001",
    );
  });
});

describe("AL-2681 part C item 49: a link on the public site never names a fund the organization has not defined", () => {
  it("the builder has no general alias: a fund that is not an id is left out of the link", () => {
    expect(Object.keys(designations)).not.toContain("isGeneralCheckoutAlias");

    for (const fundId of ["general", " General ", "global-resilience"]) {
      expect(resolveCheckoutFundId(fundId)).toBeNull();
      expect(buildCheckoutHref({ fundId })).toBe("/checkout");
    }
  });

  it("no page or component emits the general alias, and none names a fund that does not exist", () => {
    const files = execFileSync("git", ["ls-files", "apps", "packages"], {
      cwd: ROOT,
      encoding: "utf-8",
    })
      .split("\n")
      .filter((file) => /\.(tsx?|jsx?|mdx?)$/.test(file));

    const offenders = files.filter((file) => {
      const text = readFileSync(path.join(ROOT, file), "utf-8");

      return (
        text.includes("fund=general") ||
        /fundId:\s*["']general["']/i.test(text) ||
        text.includes("GENERAL_CHECKOUT_ALIAS") ||
        text.includes("Global Resilience")
      );
    });

    expect(offenders).toEqual([]);
  });
});

describe("AL-2671 N5 part 2 PR 2: one reading of a checkout address's amount, for the website and for Core's hand-off", () => {
  it.each([
    ["25", 2500],
    ["25.5", 2550],
    ["25.05", 2505],
    ["0.01", 1],
    ["12345678.99", 1_234_567_899],
    ["0", null],
    ["0.00", null],
    ["25.001", null],
    ["25.", null],
    [".50", null],
    ["1,000", null],
    ["$25", null],
    [" 25", null],
    ["123456789", null],
    ["-5", null],
    ["", null],
    [null, null],
    [undefined, null],
  ] as const)("%j is %j cents", (raw, cents) => {
    expect(parseCheckoutAmountCents(raw)).toBe(cents);
  });
});
