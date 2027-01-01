// @vitest-environment jsdom
import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { START, createGiftRulesHarness } from "./accounting-gift-rules-harness";
import type { GiftRulesHarness } from "./accounting-gift-rules-harness";

let harness: GiftRulesHarness;
let server: GiftRulesHarness["server"];
let show: GiftRulesHarness["show"];

beforeEach(() => {
  harness = createGiftRulesHarness();
  ({ server, show } = harness);
});

afterEach(() => {
  harness.end();
});

describe("AL-1052: the rules for gifts on the Accounting page", () => {
  it("says that refunds go into the books since the fourth rules", async () => {
    server.versions = [{ choices: START, reason: null, rulesVersion: 3 }];
    server.newest = 4;
    const view = show();

    const notice = (await view.findByText("There are newer rules")).closest(
      '[role="note"]',
    );

    expect(notice?.textContent).toMatch(/Refunds now go into your books/u);
    expect(notice?.textContent).not.toMatch(
      /Gifts toward a missionary now go into your books/u,
    );
    expect(
      view.getByText(/Only the income part is covered so far/u),
    ).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Change rules" }));
    expect(
      view.getByText(/Asym records refunds this way\. Lost disputes wait\./u),
    ).toBeTruthy();
    expect(
      view.getAllByText("Gifts toward a missionary", { selector: "dt" }).length,
    ).toBeGreaterThan(0);
  });
});
