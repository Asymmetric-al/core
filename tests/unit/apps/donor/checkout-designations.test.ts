import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import * as designations from "@asym/lib/payments/checkout-designations";
import {
  buildCheckoutHref,
  buildWorkerCheckoutHref,
  resolveCheckoutFundId,
} from "@asym/lib/payments/checkout-designations";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../../..");

describe("checkout designation links", () => {
  it("keeps public worker identity separate from the donation missionary UUID", () => {
    expect(
      buildWorkerCheckoutHref({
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
      encoding: "utf8",
    })
      .split("\n")
      .filter((file) => /\.(tsx?|jsx?|mdx?)$/.test(file));
    const offenders = files.filter((file) => {
      const text = readFileSync(path.join(ROOT, file), "utf8");
      return (
        /fund=general/.test(text) ||
        /fundId:\s*["']general["']/i.test(text) ||
        /GENERAL_CHECKOUT_ALIAS/.test(text) ||
        /Global Resilience/.test(text)
      );
    });
    expect(offenders).toEqual([]);
  });
});
