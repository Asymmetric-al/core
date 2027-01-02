// @vitest-environment jsdom
import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Entries } from "../../../../../apps/admin/app/(app)/accounting/entries";
import { QueryClientProvider } from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import type { Account } from "../../../../../packages/api/src/admin/accounting/chart-answer";
import { ENTRY_REFUSED } from "../../../../../packages/api/src/admin/accounting/entries-answer";
import type { AccountingEntries } from "../../../../../packages/api/src/admin/accounting/entries-answer";
import { ACCOUNTS, ENTITY } from "./accounting-chart-fixture";
import {
  ANY_ID,
  FUND,
  PIPES,
  RENT,
  TITLE,
  TODAY,
  WELLS,
  chart,
  click,
  createRestrictionsHarness,
  found,
  json,
  lost,
  pick,
  pipes,
  quiet,
  setAside,
  type,
  wells,
} from "./accounting-restrictions-harness";
import type { RestrictionsHarness } from "./accounting-restrictions-harness";

let harness: RestrictionsHarness;
let answers: RestrictionsHarness["answers"];
let sent: RestrictionsHarness["sent"];
let client: RestrictionsHarness["client"];
let show: RestrictionsHarness["show"];
let bodyTo: RestrictionsHarness["bodyTo"];

beforeEach(() => {
  harness = createRestrictionsHarness();
  ({ answers, sent, client, show, bodyTo } = harness);
});

afterEach(() => {
  harness.end();
});

describe("AL-3702: what isn't released, and why", () => {
  it("sets an expense aside for every restriction when another source paid it", async () => {
    const view = await show();
    click(view, /^Set aside March 5, 2026/u);
    expect(document.activeElement).toBe(
      view.getByRole("heading", { name: TITLE }),
    );
    click(view, "Set aside");
    expect(view.getByRole("link", { name: "Choose an answer." })).toBeTruthy();
    fireEvent.click(
      view.getByRole("radio", { name: /Something else paid this expense/u }),
    );
    type(view, "Why isn’t it released?", "A grant paid the rent.");
    answers.list = found([{ ...wells, due: [pipes], dueCount: 1 }], {
      setAside: [setAside],
    });
    click(view, "Set aside");
    await view.findByText("This was set aside");
    expect(bodyTo("/reviews")).toEqual([
      {
        legalEntityId: ENTITY,
        review: {
          finding: "other_source",
          restriction: null,
          line: { entryId: RENT, ordinal: 1 },
          reason: "A grant paid the rent.",
        },
        commandId: ANY_ID,
      },
    ]);
    expect(view.getByText("Set aside (1)")).toBeTruthy();
    expect(
      view.getByText(/Paid from another source\. Why: A grant paid the rent/u),
    ).toBeTruthy();
  });

  it("sets an expense aside for this restriction only", async () => {
    const view = await show();
    click(view, /^Set aside April 2, 2026/u);
    fireEvent.click(
      view.getByRole("radio", { name: /doesn’t cover this expense/u }),
    );
    type(view, "Why isn’t it released?", "Not a well.");
    click(view, "Set aside");
    await waitFor(() => expect(bodyTo("/reviews")).toHaveLength(1));
    expect(bodyTo("/reviews")).toMatchObject([
      {
        review: {
          finding: "not_released",
          restriction: { fundId: FUND, restrictionKey: WELLS },
          line: { entryId: PIPES, ordinal: 2 },
        },
      },
    ]);
  });

  it("takes back what was set aside", async () => {
    answers.list = found([wells], { setAside: [setAside] });
    const view = await show();
    click(view, /^Take back March 5, 2026/u);
    type(view, "Why can it be released again?", "The grant was withdrawn.");
    answers.list = found([wells]);
    click(view, "Take back");
    await view.findByText("This was taken back");
    expect(bodyTo("/reviews")).toMatchObject([
      {
        review: {
          finding: "open_again",
          restriction: null,
          line: { entryId: RENT, ordinal: 1 },
          reason: "The grant was withdrawn.",
        },
      },
    ]);
    expect(view.queryByText(/^Set aside \(/u)).toBeNull();
  });

  const NOT_LOADED = /couldn’t load the change/u;

  const takingBack = async () => {
    const other = { ...setAside, entryId: PIPES, entryDate: "2026-04-02" };
    answers.list = found([wells], {
      setAside: [setAside, other],
      setAsideCount: 51,
    });
    const view = await show();
    click(view, /^Take back March 5, 2026/u);
    type(view, "Why can it be released again?", "The grant was withdrawn.");
    answers.list = found([wells], { setAside: [other], setAsideCount: 50 });

    return view;
  };

  const settingAside = async () => {
    const theirs = { ...wells, fundName: null };
    answers.list = found([theirs]);
    const view = await show();
    click(view, /^Set aside April 2, 2026/u);
    fireEvent.click(
      view.getByRole("radio", { name: /doesn’t cover this expense/u }),
    );
    type(view, "Why isn’t it released?", "Not a well.");
    answers.list = found([theirs], {
      setAside: [
        {
          ...setAside,
          finding: "not_released",
          fundId: FUND,
          restrictionKey: WELLS,
          entryId: PIPES,
          ordinal: 2,
          reason: null,
        },
      ],
    });

    return view;
  };

  it.each([
    [
      "takes back one of more than the page has read",
      takingBack,
      "Take back",
      "This was taken back",
    ],
    [
      "sets aside in a missionary's fund, where no reason is shown",
      settingAside,
      "Set aside",
      "This was set aside",
    ],
  ])(
    "%s without saying that the page couldn't load it",
    async (_, start, button, title) => {
      const view = await start();
      click(view, button);
      await view.findByText(title);
      await waitFor(() => expect(client.isFetching()).toBe(0));
      expect(view.queryByText(NOT_LOADED)).toBeNull();
    },
  );

  it.each([
    ["taken back", takingBack, "Take back"],
    ["set aside", settingAside, "Set aside"],
  ])(
    "still says that it isn't confirmed when the answer to what was %s got lost",
    async (_, start, button) => {
      const view = await start();
      answers.review = lost;
      click(view, button);
      await expect(
        view.findByText("This isn’t confirmed"),
      ).resolves.toBeTruthy();
    },
  );

  it("keeps the words and says so when the review was refused", async () => {
    const view = await show();
    click(view, /^Set aside April 2, 2026/u);
    expect(
      view
        .getByRole("radiogroup", { name: "What is the case?" })
        .getAttribute("aria-required"),
    ).toBe("true");
    expect(
      view.getByLabelText("Why isn’t it released?").hasAttribute("required"),
    ).toBe(true);
    fireEvent.click(
      view.getByRole("radio", { name: /doesn’t cover this expense/u }),
    );
    type(view, "Why isn’t it released?", "Not a well.");
    answers.review = json(
      { code: "evidence_unknown", error: ENTRY_REFUSED.evidence_unknown },
      { status: 422, headers: { "x-asym-route-refusal": "1" } },
    );
    click(view, "Set aside");
    await view.findByText("This wasn’t set aside");
    expect(view.getByText(ENTRY_REFUSED.evidence_unknown)).toBeTruthy();
    expect(view.getByDisplayValue("Not a well.")).toBeTruthy();
  });
});

const INTEREST: Account = {
  accountId: "cccccccc-0000-4000-8000-000000000000",
  accountRole: "other_income",
  number: "4200",
  name: "Interest",
  revision: 1,
  retiredAt: null,
  kindIsFixed: false,
  fixedByBankAccount: null,
};

describe("AL-3702: income by hand that belongs to a restriction", () => {
  const NO_LONGER = /School desks · no longer restricts · holds \$1,000\.00/u;

  const writing = async () => {
    const list: AccountingEntries = {
      legalEntityId: ENTITY,
      state: "native",
      today: TODAY,
      activityLocation: "not_decided",
      rolesByHand: [
        { accountRole: "bank", donorRestrictions: ["not_applicable"] },
        {
          accountRole: "other_income",
          donorRestrictions: [
            "with_donor_restrictions",
            "without_donor_restrictions",
          ],
        },
      ],
      entries: [],
      more: false,
    };

    answers.entries = json({ state: "found", entries: list });
    answers.list = found([
      quiet,
      {
        ...quiet,
        restrictionKey: "opening:4",
        purpose: "Old desks",
        restricted: false,
        heldCents: 0,
      },
      {
        ...quiet,
        restrictionKey: "opening:3",
        purpose: "School desks",
        restricted: false,
      },
    ]);

    const view = render(
      <QueryClientProvider client={client}>
        <Entries
          canDecide
          chart={{ ...chart, accounts: [...ACCOUNTS, INTEREST] }}
          canManage
        />
      </QueryClientProvider>,
    );

    await view.findByText("These books have no entries yet.");
    click(view, "New entry");
    const [account] = view.getAllByLabelText("Account");
    const [fund] = view.getAllByLabelText("Fund");

    await pick(account, /^4200 Interest/u);
    await pick(fund, /^Clean water/u);
    await pick(
      view.getByLabelText("Did donors restrict it?"),
      /^With donor restrictions/u,
    );

    const which = await view.findByLabelText(
      "Which restriction does it belong to?",
    );

    return { view, which };
  };

  const optionsOf = async (which: HTMLElement) => {
    await act(async () => {
      fireEvent.click(which);
    });

    const options = await within(document.body).findAllByRole("option");
    const texts = options.map(({ textContent }) => textContent);

    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? which, { key: "Escape" });
    });

    return texts;
  };

  it("asks which restriction it belongs to, and sends it", async () => {
    const { view, which } = await writing();

    type(view, "Credit", "10.50");
    await pick(view.getAllByLabelText("Account")[1], /Bank account/u);
    await pick(view.getAllByLabelText("Fund")[1], /^Clean water/u);
    type(view, "Debit", "10.50", 1);
    type(
      view,
      "Why are you making this entry?",
      "Interest on the wells money.",
    );
    click(view, "Check entry");
    expect(
      view.getAllByRole("link").map(({ textContent }) => textContent),
    ).toEqual([expect.stringContaining(ENTRY_REFUSED.restriction_not_named)]);
    await pick(which, /Wells in the north · holds \$1,000\.00/u);
    click(view, "Check entry");
    await waitFor(() => expect(sent).toHaveBeenCalledOnce());
    expect(sent.mock.calls[0]?.[1]).toMatchObject({
      entry: {
        lines: [
          {
            donorRestriction: "with_donor_restrictions",
            restrictionKey: WELLS,
            creditCents: 1050,
          },
          { donorRestriction: null, restrictionKey: null, debitCents: 1050 },
        ],
      },
    });
  });

  it("offers a restriction that no longer restricts only to take its money out", async () => {
    const { view, which } = await writing();
    await expect(optionsOf(which)).resolves.toEqual([
      expect.stringMatching(/Wells in the north/u),
    ]);
    type(view, "Debit", "10.50");
    await expect(optionsOf(which)).resolves.toEqual([
      expect.stringMatching(/Wells in the north/u),
      expect.stringMatching(NO_LONGER),
    ]);
    await pick(which, NO_LONGER);
    type(view, "Debit", "");
    type(view, "Credit", "10.50");
    click(view, "Check entry");
    expect(
      view.getAllByRole("link").map(({ textContent }) => textContent),
    ).toContain(
      "Line 1: This restriction no longer restricts, so it takes no new money. Enter a debit, or choose another one.",
    );
    expect(sent).not.toHaveBeenCalled();
  });

  it("forgets the chosen restriction when the fund changes", async () => {
    const { view, which } = await writing();
    expect(view.getByLabelText("Date").hasAttribute("required")).toBe(true);
    expect(
      view.getByLabelText("Reference (optional)").hasAttribute("required"),
    ).toBe(false);
    expect(
      view
        .getByRole("radiogroup", { name: "What kind of entry is it?" })
        .getAttribute("aria-required"),
    ).toBe("true");
    expect(
      view.getAllByLabelText("Account")[0]?.getAttribute("aria-required"),
    ).toBe("true");
    expect(
      view.getAllByLabelText("Fund")[0]?.getAttribute("aria-required"),
    ).toBe("true");
    expect(
      view
        .getByLabelText("Did donors restrict it?")
        .getAttribute("aria-required"),
    ).toBe("true");
    expect(which.getAttribute("aria-required")).toBe("true");
    expect(view.getAllByLabelText("Debit")[0]?.hasAttribute("required")).toBe(
      false,
    );
    expect(view.getAllByLabelText("Credit")[0]?.hasAttribute("required")).toBe(
      false,
    );
    expect(
      view
        .getByLabelText("Why are you making this entry?")
        .hasAttribute("required"),
    ).toBe(true);
    await pick(which, /Wells in the north/u);
    expect(which.textContent).toContain("Wells in the north");
    await pick(view.getAllByLabelText("Fund")[0], /^General/u);

    const now = await view.findByLabelText(
      "Which restriction does it belong to?",
    );

    expect(now.textContent).toContain("Choose a restriction");
  });
});
