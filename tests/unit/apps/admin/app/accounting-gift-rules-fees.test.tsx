// @vitest-environment jsdom
import { fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type {
  CostFund,
  PolicyChoices,
} from "../../../../../packages/api/src/admin/accounting/answer";
import {
  START,
  NATIVE,
  accept,
  withNative,
  choose,
  confirmButton,
  createGiftRulesHarness,
} from "./accounting-gift-rules-harness";
import type { GiftRulesHarness, View } from "./accounting-gift-rules-harness";

let harness: GiftRulesHarness;
let server: GiftRulesHarness["server"];
let sent: GiftRulesHarness["sent"];
let digestOf: GiftRulesHarness["digestOf"];
let show: GiftRulesHarness["show"];

beforeEach(() => {
  harness = createGiftRulesHarness();
  ({ server, sent, digestOf, show } = harness);
});

afterEach(() => {
  harness.end();
});

describe("AL-3702: the Fund of the processing fees in the rules for gifts", () => {
  const GENERAL = "11111111-1111-4111-8111-111111111111";

  const CLOSED_FUND = "22222222-2222-4222-8222-222222222222";

  const COST_FUNDS: CostFund[] = [
    { fundId: GENERAL, name: "General", usable: true, holdsAddedFees: false },
    {
      fundId: CLOSED_FUND,
      name: "Old operations",
      usable: false,
      holdsAddedFees: false,
    },
  ];

  const FEES_IN_GENERAL: PolicyChoices = {
    ...START,
    nativeBooks: {
      ...NATIVE,
      processor_fee_fund: "general_fund",
      processor_costs: {
        fund_id: GENERAL,
        expense_function: "management",
        activity_region: "united_states",
      },
    },
  };

  const FUND_FIELD = "Fund for processing fees";

  async function pick(view: View, label: string, name: string | RegExp) {
    fireEvent.click(view.getByRole("combobox", { name: label }));
    const option = await view.findByRole("option", { name });
    fireEvent.pointerDown(option);
    fireEvent.click(option);
  }

  it("asks which fund, purpose and place the processing fees have once the general fund pays them, and suggests none", async () => {
    server.start = withNative;
    server.costFunds = COST_FUNDS;
    const view = show();
    await confirmButton(view);
    choose(view, /payment processor’s fees/u, "The general fund");
    expect(view.queryByText(/Until you decide/u)).toBeNull();
    const [fund, ...others] = view.getAllByRole("combobox");
    expect(others).toEqual([]);
    expect(fund?.textContent).toContain("Not decided yet");
    fireEvent.click(view.getByRole("combobox", { name: FUND_FIELD }));
    await view.findByRole("option", { name: "General" });
    expect(
      view.getAllByRole("option").map(({ textContent }) => textContent),
    ).toStrictEqual(["Not decided yet", "General"]);
    const general = view.getByRole("option", { name: "General" });
    fireEvent.pointerDown(general);
    fireEvent.click(general);
    await view.findByText(/Fill in what’s missing/u);
    fireEvent.click(await confirmButton(view));
    fireEvent.click(
      await view.findByRole("link", { name: /Choose what the fees are for/u }),
    );
    expect(document.activeElement).toBe(
      view.getByRole("combobox", { name: "What are the fees for?" }),
    );
    expect(
      view.getByRole("link", { name: /Choose where the activity/u }),
    ).toBeTruthy();
    fireEvent.click(
      view.getByRole("combobox", { name: "What are the fees for?" }),
    );
    await view.findByRole("option", { name: /^Management/u });
    expect(view.queryByRole("option", { name: /^Shared cost/u })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await pick(view, "What are the fees for?", /^Management/u);
    await pick(view, "Where does the activity take place?", /^United States/u);
    await view.findByText("The rules you’re confirming");
    expect(view.getByText("General · Management · United States")).toBeTruthy();
    await accept(view);
    fireEvent.click(await confirmButton(view));
    await view.findByText("Confirmed");
    expect(sent).toMatchObject([
      { choices: FEES_IN_GENERAL, contentSha256: digestOf(FEES_IN_GENERAL) },
    ]);
  });

  it("keeps the fund of the fees while nobody has decided who pays them, and says that the organization pays", async () => {
    const undecided: PolicyChoices = {
      ...FEES_IN_GENERAL,
      nativeBooks: {
        ...NATIVE,
        processor_costs: FEES_IN_GENERAL.nativeBooks?.processor_costs,
      },
    };

    server.start = undecided;
    server.costFunds = COST_FUNDS;
    server.versions = [{ choices: undecided, reason: null, rulesVersion: 5 }];
    server.newest = 5;
    const view = show();
    fireEvent.click(await view.findByRole("button", { name: "Change rules" }));
    expect(view.getByText(/Nothing changes/u)).toBeTruthy();
    expect(
      view.getByRole("combobox", { name: FUND_FIELD }).textContent,
    ).toContain("General");
    expect(
      view.getByText(
        /Until you decide, your organization pays the fees from the fund you name here/u,
      ),
    ).toBeTruthy();
  });

  it("shows that the fund of the fees isn’t decided while nobody has decided who pays them", async () => {
    server.start = withNative;
    server.costFunds = COST_FUNDS;
    server.versions = [{ choices: withNative, reason: null, rulesVersion: 4 }];
    const view = show();
    const term = await view.findByText(FUND_FIELD);
    expect(term.nextElementSibling?.textContent).toBe("Not decided yet");
  });

  it("never says that the organization pays when the fund of each gift does", async () => {
    const byGift: PolicyChoices = {
      ...FEES_IN_GENERAL,
      nativeBooks: {
        ...NATIVE,
        processor_fee_fund: "fund_of_the_gift",
        processor_costs: FEES_IN_GENERAL.nativeBooks?.processor_costs,
      },
    };

    server.start = byGift;
    server.costFunds = COST_FUNDS;
    server.versions = [{ choices: byGift, reason: null, rulesVersion: 5 }];
    server.newest = 5;
    const view = show();
    await view.findByRole("button", { name: "Change rules" });
    expect(view.queryByText(/is a cost of your organization/u)).toBeNull();
  });

  it("lets a team confirm its rules without a fund for the fees", async () => {
    server.start = withNative;
    server.costFunds = COST_FUNDS;
    const view = show();
    await confirmButton(view);
    choose(view, /payment processor’s fees/u, "The general fund");
    expect(
      view.getByText(/the fees wait, and nothing else does/u),
    ).toBeTruthy();
    await view.findByText("The rules you’re confirming");
    await accept(view);
    fireEvent.click(await confirmButton(view));
    await view.findByText("Confirmed");
    expect(sent[0]?.choices.nativeBooks).toEqual({
      ...NATIVE,
      processor_fee_fund: "general_fund",
    });
  });

  it("says what a fund needs when none can pay the fees", async () => {
    server.start = withNative;
    const view = show();
    await confirmButton(view);
    choose(view, /payment processor’s fees/u, "The general fund");
    expect(
      view.getByText(/You have no fund that can pay these fees/u),
    ).toBeTruthy();
  });

  it("says what changes when the fees get a fund, and that they go into the books from then on", async () => {
    server.start = FEES_IN_GENERAL;
    server.costFunds = COST_FUNDS;
    server.versions = [
      { choices: withNative, reason: null, rulesVersion: 4 },
      { choices: FEES_IN_GENERAL, reason: "Named.", rulesVersion: 5 },
    ];
    server.newest = 5;
    const view = show();
    await view.findByText(/What your payment processor charges is a cost/u);
    expect(view.queryByText("There are newer rules")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Change rules" }));
    choose(view, /payment processor’s fees/u, "The fund each gift goes to");
    expect(view.queryByRole("combobox", { name: FUND_FIELD })).toBeNull();
    expect(
      view.getByText(
        "Fund for processing fees: from “General · Management · United States” to “Not decided yet”.",
      ),
    ).toBeTruthy();
    await view.findByText("The rules you’re confirming");
    await accept(view);
    fireEvent.change(view.getByLabelText(/Why are the rules changing/u), {
      target: { value: "Our auditor asked." },
    });
    fireEvent.click(await confirmButton(view));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]?.choices.nativeBooks).toEqual({
      ...NATIVE,
      processor_fee_fund: "fund_of_the_gift",
    });
  });

  it("says that the fees go into the books when rules with disputes get a fund for them", async () => {
    server.start = FEES_IN_GENERAL;
    server.costFunds = COST_FUNDS;
    server.versions = [{ choices: withNative, reason: null, rulesVersion: 6 }];
    server.newest = 6;
    const view = show();
    fireEvent.click(await view.findByRole("button", { name: "Change rules" }));
    choose(view, /payment processor’s fees/u, "The general fund");
    await pick(view, FUND_FIELD, "General");
    await pick(view, "What are the fees for?", /^Management/u);
    await pick(view, "Where does the activity take place?", /^United States/u);
    await waitFor(() =>
      expect(
        view.getByRole("region", { name: "What changes" }).textContent,
      ).toMatch(
        /What your payment processor charges now goes into your books/u,
      ),
    );
    expect(
      view.getByRole("region", { name: "What changes" }).textContent,
    ).not.toMatch(/Disputes now go into your books/u);
  });

  it("says that the newer rules put the payouts in the books, and how", async () => {
    server.start = FEES_IN_GENERAL;
    server.costFunds = COST_FUNDS;
    server.versions = [
      { choices: FEES_IN_GENERAL, reason: null, rulesVersion: 6 },
    ];
    server.newest = 7;
    const view = show();
    await view.findByText("There are newer rules");
    expect(
      view.getByText(
        /Payouts from your payment processor to your bank now go into your books/u,
      ),
    ).toBeTruthy();
    expect(
      view.queryByText("Payouts to your bank", { selector: "dt" }),
    ).toBeNull();
    expect(
      view.queryByText(/What your payment processor charges now goes/u),
    ).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Change rules" }));
    expect(
      view.getByText("Payouts to your bank", { selector: "dt" })
        .nextElementSibling?.textContent,
    ).toContain(
      "After an instant payout, the next automatic payout takes only what’s available.",
    );
  });

  it("sees another fund with the same purpose and place as a change", async () => {
    server.start = FEES_IN_GENERAL;
    server.costFunds = [
      ...COST_FUNDS,
      {
        fundId: "33333333-3333-4333-8333-333333333333",
        name: "General two",
        holdsAddedFees: false,
        usable: true,
      },
    ];
    server.versions = [
      { choices: FEES_IN_GENERAL, reason: null, rulesVersion: 5 },
    ];
    server.newest = 5;
    const view = show();
    fireEvent.click(await view.findByRole("button", { name: "Change rules" }));
    expect(view.getByText(/Nothing changes/u)).toBeTruthy();
    await pick(view, FUND_FIELD, "General two");
    await view.findByText(/from “General · .*” to “General two · /u);
    expect(view.queryByText(/Nothing changes/u)).toBeNull();
  });

  it("still names a fund that was closed in the version that chose it", async () => {
    const before: PolicyChoices = {
      ...FEES_IN_GENERAL,
      nativeBooks: {
        ...NATIVE,
        processor_fee_fund: "general_fund",
        processor_costs: {
          fund_id: CLOSED_FUND,
          expense_function: "fundraising",
          activity_region: "europe",
        },
      },
    };

    server.start = FEES_IN_GENERAL;
    server.costFunds = COST_FUNDS;
    server.versions = [
      { choices: before, reason: null },
      { choices: FEES_IN_GENERAL, reason: "It closed." },
    ];
    const view = show();
    const earlier = await view.findByRole("list", { name: "Earlier versions" });
    expect(earlier.textContent).toContain(
      "Old operations · Fundraising · Europe",
    );
  });
});
