// @vitest-environment jsdom
import { fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { NativeChoices } from "../../../../../packages/api/src/admin/accounting/native-choices";
import type {
  CostFund,
  PolicyChoices,
} from "../../../../../packages/api/src/admin/accounting/answer";
import {
  START,
  NATIVE,
  accept,
  withNative,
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

  const OPERATIONS = "33333333-3333-4333-8333-333333333333";

  const COVER = "44444444-4444-4444-8444-444444444444";

  const costFund = (
    fundId: string,
    name: string,
    over: Partial<CostFund> = {},
  ): CostFund => ({
    fundId,
    name,
    usable: true,
    holdsAddedFees: false,
    ...over,
  });

  const COST_FUNDS: CostFund[] = [
    costFund(COVER, "Card fees", { holdsAddedFees: true }),
    costFund(GENERAL, "General"),
    costFund(CLOSED_FUND, "Old operations", { usable: false }),
    costFund(OPERATIONS, "Operations"),
  ];

  const feesIn = (
    fund: string,
    over: Partial<NativeChoices["processor_costs"]> = {},
  ): PolicyChoices => ({
    ...START,
    nativeBooks: {
      ...NATIVE,
      processor_costs: {
        fund_id: fund,
        expense_function: "fundraising",
        activity_region: "united_states",
        ...over,
      },
    },
  });

  const FEES_IN_GENERAL = feesIn(GENERAL);

  const FUND_FIELD = "Which fund pays what your payment processor charges?";

  const FUND_TERM = "Fund for processing fees";

  async function pick(view: View, label: string, name: string | RegExp) {
    fireEvent.click(view.getByRole("combobox", { name: label }));
    const option = await view.findByRole("option", { name });
    fireEvent.pointerDown(option);
    fireEvent.click(option);
  }

  it("asks one question about the fees, names the fund that holds what donors add, and never offers the fund of each gift", async () => {
    server.start = withNative;
    server.costFunds = COST_FUNDS;
    const view = show();
    await confirmButton(view);
    expect(
      view.getByText(
        "Gifts stay whole in their own funds. The processing fee a donor pays goes into Card fees, a fund of its own. You can move that money to another fund whenever you like.",
      ),
    ).toBeTruthy();
    expect(view.queryByRole("radiogroup", { name: /fees/u })).toBeNull();
    const [fund, ...others] = view.getAllByRole("combobox");
    expect(others).toEqual([]);
    expect(fund?.textContent).toContain("Not decided yet");
    expect(
      view.getByText(/Your books can’t start in Asym until you choose one/u),
    ).toBeTruthy();
    fireEvent.click(view.getByRole("combobox", { name: FUND_FIELD }));
    await view.findByRole("option", { name: "General" });
    expect(
      view.getAllByRole("option").map(({ textContent }) => textContent),
    ).toStrictEqual(["Not decided yet", "Card fees", "General", "Operations"]);
    const general = view.getByRole("option", { name: "General" });
    fireEvent.pointerDown(general);
    fireEvent.click(general);
    await view.findByText("Booked as fundraising in the United States.");
    expect(view.queryByText(/goes below zero/u)).toBeNull();
    await view.findByText("The rules you’re confirming");
    expect(
      view.getByText("General · Fundraising · United States"),
    ).toBeTruthy();
    await accept(view);
    fireEvent.click(await confirmButton(view));
    await view.findByText("Confirmed");
    expect(sent).toMatchObject([
      { choices: FEES_IN_GENERAL, contentSha256: digestOf(FEES_IN_GENERAL) },
    ]);
  });

  it("lets a person change what the fees are booked as", async () => {
    server.start = FEES_IN_GENERAL;
    server.costFunds = COST_FUNDS;
    const view = show();
    await confirmButton(view);
    expect(
      view.queryByRole("combobox", { name: "What are the fees for?" }),
    ).toBeNull();
    fireEvent.click(
      view.getByRole("button", { name: "Change how the fees are booked" }),
    );

    const purpose = view.getByRole("combobox", {
      name: "What are the fees for?",
    });

    expect(document.activeElement).toBe(purpose);
    fireEvent.click(purpose);
    await view.findByRole("option", { name: /^Management/u });
    expect(view.queryByRole("option", { name: /^Shared cost/u })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await pick(view, "What are the fees for?", /^Management/u);
    await pick(view, "Where does the activity take place?", /^Europe/u);
    await view.findByText("General · Management · Europe");
    await accept(view);
    fireEvent.click(await confirmButton(view));
    await view.findByText("Confirmed");
    expect(sent).toMatchObject([
      {
        choices: feesIn(GENERAL, {
          expense_function: "management",
          activity_region: "europe",
        }),
      },
    ]);
  });

  it("says what happens when the added fees pay the payment processor themselves", async () => {
    server.start = withNative;
    server.costFunds = COST_FUNDS;
    const view = show();
    await confirmButton(view);

    const below =
      "What donors pay in fees pays the payment processor first. If it isn’t enough, this fund goes below zero until you move money into it.";

    expect(view.queryByText(below)).toBeNull();
    await pick(view, FUND_FIELD, "Card fees");
    await view.findByText(below);
  });

  it("shows that the fund of the fees isn’t decided, and asks for it", async () => {
    server.start = withNative;
    server.costFunds = COST_FUNDS;
    server.versions = [{ choices: withNative, reason: null, rulesVersion: 6 }];
    server.newest = 6;
    const view = show();
    const term = await view.findByText(FUND_TERM);
    expect(term.nextElementSibling?.textContent).toBe("Not decided yet");
    expect(
      view.getByText(
        "Your rules don’t say yet which fund pays what your payment processor charges. Your books can’t start in Asym until they do, and the fees wait. Change your rules to choose a fund.",
      ),
    ).toBeTruthy();
    expect(view.container.textContent).not.toMatch(/nothing for your team/iu);
  });

  it("asks for another fund when the one that pays can’t any more", async () => {
    server.start = withNative;
    server.costFunds = COST_FUNDS;
    server.versions = [{ choices: feesIn(CLOSED_FUND), reason: null }];
    server.newest = 7;
    const view = show();
    await expect(
      view.findByText(
        "Old operations can’t pay what your payment processor charges any more, so the fees wait. Change your rules to choose another fund.",
      ),
    ).resolves.toBeTruthy();
  });

  it("asks for a fund again when the one named before can’t pay, and doesn’t take the question back", async () => {
    server.start = withNative;
    server.costFunds = COST_FUNDS;
    server.versions = [{ choices: FEES_IN_GENERAL, reason: null }];
    server.proposed = withNative;
    server.newest = 7;
    const view = show();
    fireEvent.click(await view.findByRole("button", { name: "Change rules" }));
    expect(view.getByText(/Fill in what’s missing/u)).toBeTruthy();
    fireEvent.click(await confirmButton(view));
    fireEvent.click(await view.findByRole("link", { name: /Choose a fund/u }));

    const field = view.getByRole("combobox", { name: FUND_FIELD });

    expect(document.activeElement).toBe(field);
    fireEvent.click(field);
    await view.findByRole("option", { name: "General" });
    expect(view.queryByRole("option", { name: "Not decided yet" })).toBeNull();
    expect(sent).toEqual([]);
  });

  it("keeps an answer from before readable, word for word, and says nothing the organization didn’t confirm", async () => {
    const before: PolicyChoices = {
      ...START,
      nativeBooks: { ...NATIVE, processor_fee_fund: "fund_of_the_gift" },
    };

    server.start = withNative;
    server.costFunds = COST_FUNDS;
    server.versions = [{ choices: before, reason: null, rulesVersion: 6 }];
    server.newest = 6;
    const view = show();
    const term = await view.findByText("Processing fees", { selector: "dt" });
    expect(term.nextElementSibling?.textContent).toBe(
      "The fund each gift goes to",
    );
    expect(view.queryByText(FUND_TERM)).toBeNull();
    expect(view.queryByText(/is a cost of your organization/u)).toBeNull();
    expect(view.getByText(/Change your rules to choose a fund/u)).toBeTruthy();
  });

  it("takes a person who came by a link to the rules", async () => {
    window.history.replaceState(null, "", "#accounting-gift-rules");
    const view = show();
    await confirmButton(view);
    expect(document.activeElement).toBe(
      view.getByRole("heading", { name: "How your books record gifts" }),
    );
    window.history.replaceState(null, "", window.location.pathname);
  });

  it("lets a team confirm its rules without a fund for the fees", async () => {
    server.start = withNative;
    server.costFunds = COST_FUNDS;
    const view = show();
    await accept(view);
    fireEvent.click(await confirmButton(view));
    await view.findByText("Confirmed");
    expect(sent[0]?.choices.nativeBooks).toEqual(NATIVE);
  });

  it("says what a fund needs when none can pay the fees", async () => {
    server.start = withNative;
    const view = show();
    await confirmButton(view);
    expect(
      view.getByText(
        /no fund that can pay these fees.*not for a missionary, a project or a campaign/u,
      ),
    ).toBeTruthy();
    expect(
      view.getByText(
        /The processing fee a donor pays goes into a fund of its own/u,
      ),
    ).toBeTruthy();
  });

  it("says before a change which fund pays from now on, and that what is booked stays", async () => {
    server.start = FEES_IN_GENERAL;
    server.costFunds = COST_FUNDS;
    server.versions = [
      { choices: withNative, reason: null, rulesVersion: 6 },
      { choices: FEES_IN_GENERAL, reason: "Named.", rulesVersion: 7 },
    ];
    server.newest = 7;
    const view = show();
    await view.findByText(/What your payment processor charges is a cost/u);
    expect(view.queryByText("There are newer rules")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Change rules" }));
    expect(view.getByText(/Nothing changes/u)).toBeTruthy();
    await pick(view, FUND_FIELD, "Operations");
    await view.findByText(
      "From now on Operations pays what your payment processor charges. What is already booked stays in General.",
    );
    expect(view.queryByText(/Nothing changes/u)).toBeNull();
    await view.findByText("The rules you’re confirming");
    await accept(view);
    fireEvent.change(view.getByLabelText(/Why are the rules changing/u), {
      target: { value: "Our auditor asked." },
    });
    fireEvent.click(await confirmButton(view));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]?.choices).toEqual(feesIn(OPERATIONS));
  });

  it("says that the fees go into the books when rules with disputes get a fund for them", async () => {
    server.start = withNative;
    server.costFunds = COST_FUNDS;
    server.versions = [{ choices: withNative, reason: null, rulesVersion: 6 }];
    server.newest = 6;
    const view = show();
    fireEvent.click(await view.findByRole("button", { name: "Change rules" }));
    await pick(view, FUND_FIELD, "General");
    await waitFor(() =>
      expect(
        view.getByRole("region", { name: "What changes" }).textContent,
      ).toMatch(
        /What your payment processor charges now goes into your books/u,
      ),
    );

    const changes = view.getByRole("region", { name: "What changes" });

    expect(changes.textContent).toContain(
      "From now on General pays what your payment processor charges.",
    );
    expect(changes.textContent).not.toMatch(/already booked/u);
    expect(changes.textContent).not.toMatch(/Disputes now go into your books/u);
  });

  it("names the fund that holds what donors pay in fees, by its own name", async () => {
    server.start = FEES_IN_GENERAL;
    server.costFunds = COST_FUNDS;
    server.versions = [
      { choices: FEES_IN_GENERAL, reason: null, rulesVersion: 7 },
    ];
    server.newest = 7;
    const view = show();
    const term = await view.findByText("Processing fees that donors pay");
    expect(term.nextElementSibling?.textContent).toBe(
      "The fee is contribution income on a line of its own, in Card fees, without donor restrictions. The gift itself stays whole in its own fund.",
    );
    expect(view.queryByText("Fees a donor covers")).toBeNull();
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

  it("still names a fund that was closed in the version that chose it", async () => {
    const before = feesIn(CLOSED_FUND, { activity_region: "europe" });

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
