// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { WAITS_ON_ACCOUNTING } from "../../../../../apps/admin/app/(app)/accounting/book-check-words";
import { signedCentsOf } from "../../../../../apps/admin/app/(app)/accounting/amounts";
import {
  RECONCILIATION_BLOCKED,
  RECONCILIATION_CHANGED,
  RECONCILIATION_REFUSED,
} from "../../../../../packages/api/src/admin/accounting/reconciliation-answer";
import { HELD_BOOKS } from "./accounting-book-check-fixture";
import { ACCOUNTS, ENTITY } from "./accounting-chart-fixture";
import {
  ALL,
  BANK,
  CHECK,
  DEPOSIT,
  FEE,
  FIGURES,
  FINISHED,
  GIFT,
  HELD,
  LEDGER,
  LINES,
  MATCH,
  OTHER_LEDGER,
  RENT,
  RENT_ENTRY,
  ROWS,
  SECOND_GIFT,
  WORK,
  WORKING,
} from "./accounting-reconciliation-fixture";

import {
  all,
  answers,
  asked,
  choose,
  click,
  endPage,
  json,
  lastSent,
  matching,
  one,
  proposal,
  ROUTE,
  sent,
  show,
  startPage,
  tick,
  type,
  visited,
  work,
} from "./accounting-reconciliation-harness";

beforeEach(startPage);

afterEach(endPage);

describe("AL-3702: the bank accounts on the reconciliation page", () => {
  it("begins the first statement with the balance and the open items from before the books", async () => {
    const view = show();
    await view.findByText("In your books: 1000 Bank account");
    expect(view.getByText(/^This isn’t Bank Match/u)).toBeTruthy();
    click(view, "Reconcile a statement");
    click(view, "Save statement");
    expect(
      view.getAllByText("Enter the last day of the statement.").length,
    ).toBeGreaterThan(0);
    expect(sent).not.toHaveBeenCalled();

    type(view, "Last day of the statement", "2026-02-28");
    type(view, "Closing balance", "9,585.50");
    type(view, "The bank’s balance at the end of the day before", "10,500");
    expect(view.getByText(/so \$200\.00 isn’t explained yet\./u)).toBeTruthy();
    click(view, "Add an open item");
    type(view, "Date", "2026-01-25");
    type(view, "Reference", " Check  502 ");
    type(view, "Amount", "200");
    expect(
      view.getByText(/make \$10,300\.00, as your books say\./u),
    ).toBeTruthy();
    click(view, "Save statement");
    await waitFor(() =>
      expect(visited).toHaveBeenCalledWith(
        expect.stringContaining(`reconciliation=${WORK}`),
      ),
    );
    expect(lastSent()).toEqual({
      path: "statements",
      body: {
        legalEntityId: ENTITY,
        bankAccountId: BANK,
        reconciliationId: null,
        endDate: "2026-02-28",
        closingCents: 958_550,
        openingCents: 1_050_000,
        openingList: [
          {
            openItemId: null,
            date: "2026-01-25",
            reference: "Check 502",
            amountCents: -20_000,
            missingFrom: null,
          },
        ],
        expectedRevision: 0,
      },
    });
  });

  it("asks which account of the books it is, and offers no account that is taken", async () => {
    answers.write = json({
      outcome: "applied",
      bankAccountId: "eeeeeeee-0000-4000-8000-000000000003",
      revision: 1,
    });

    const [first] = ALL.bankAccounts;

    if (!first) {
      throw new Error("Expected a bank account");
    }

    answers.all = all({
      bankAccounts: [
        first,
        {
          ...first,
          bankAccountId: "eeeeeeee-0000-4000-8000-000000000003",
          label: "Savings at the bank",
          accountId: null,
          linkRevision: 0,
        },
      ],
    });

    const view = show();
    fireEvent.click(
      await view.findByRole("button", { name: "Choose its account" }),
    );
    fireEvent.click(
      view.getByRole("combobox", { name: "Account of your books" }),
    );
    await view.findByRole("option", { name: "1010 Savings" });
    expect(
      view.queryByRole("option", { name: "1000 Bank account" }),
    ).toBeNull();
    fireEvent.click(
      view.getByRole("combobox", {
        name: "Account of your books",
        hidden: true,
      }),
    );
    await choose(view, "Account of your books", "1010 Savings");
    click(view, "Save account");
    expect(sent).not.toHaveBeenCalled();
    type(view, "How do you know it’s this one?", "The last four digits.");
    click(view, "Save account");
    await view.findByText("The account was saved");
    expect(lastSent()).toMatchObject({
      path: "links",
      body: {
        accountId: OTHER_LEDGER,
        reason: "The last four digits.",
        expectedRevision: 0,
      },
    });
  });

  it("offers a retired account that has lines, and none that was never used", async () => {
    const [first] = ALL.bankAccounts;
    const [ledger] = ALL.ledgerAccounts;

    if (!first || !ledger) {
      throw new Error("Expected a bank account and its ledger account");
    }

    answers.all = all({
      ledgerAccounts: [
        ledger,
        {
          ...ledger,
          accountId: OTHER_LEDGER,
          number: "1010",
          name: "Old savings",
          isRetired: true,
        },
        {
          ...ledger,
          accountId: GIFT,
          number: "1011",
          name: "Never used",
          isRetired: true,
          hasLines: false,
        },
        {
          ...ledger,
          accountId: SECOND_GIFT,
          number: "1012",
          name: "Unknown history",
          isRetired: true,
          hasLines: undefined,
        },
      ],
      bankAccounts: [{ ...first, accountId: null, linkRevision: 0 }],
    });

    const view = show();
    fireEvent.click(
      await view.findByRole("button", { name: "Choose its account" }),
    );
    fireEvent.click(
      view.getByRole("combobox", { name: "Account of your books" }),
    );
    await view.findByRole("option", { name: "1010 Old savings (retired)" });
    expect(view.queryByRole("option", { name: /Never used/u })).toBeNull();
    expect(view.queryByRole("option", { name: /Unknown history/u })).toBeNull();
  });

  it("says what to do with a bank account in another currency", async () => {
    answers.all = all({
      bankAccounts: ALL.bankAccounts.map((account) => ({
        ...account,
        currency: "kes",
        accountId: null,
      })),
    });
    const view = show();
    await view.findByText(
      "This bank account isn’t in US dollars, and books in Asym are kept in US dollars. So it can’t be one of their bank accounts. Enter the money you send to it as an advance or a cost, in the dollars that left your own bank account.",
    );
    expect(view.queryByRole("button")).toBeNull();
  });

  it.each([
    [
      undefined,
      "The bank evidence changed. This record doesn’t say whether anyone accepted the change.",
    ],
    [false, "The bank evidence changed"],
    [true, "The bank evidence changed, and it was accepted"],
  ] as const)(
    "shows the recorded acceptance of changed bank evidence (%s)",
    async (evidenceAccepted, words) => {
      answers.all = all({
        bankAccounts: ALL.bankAccounts.map((account) => ({
          ...account,
          reconciliations: [
            {
              reconciliationId: WORK,
              number: 1,
              endDate: "2026-02-28",
              closingCents: 1000,
              changedAt: "2026-03-05T10:00:00Z",
              changedByName: null,
              state: "finished",
              evidenceChanged: true,
              evidenceAccepted,
              earlierChangedTo: null,
            },
          ],
        })),
      });
      const view = show();
      await expect(view.findByText(words)).resolves.toBeTruthy();
    },
  );

  it("lists what was reconciled, newest first, and says when the evidence changed", async () => {
    const past = {
      closingCents: 1000,
      changedAt: "2026-03-05T10:00:00Z",
      changedByName: null,
    };

    answers.all = all({
      bankAccounts: ALL.bankAccounts.map((account) => ({
        ...account,
        reconciliations: [
          {
            ...past,
            reconciliationId: "eeeeeeee-0000-4000-8000-000000000008",
            number: 1,
            endDate: "2026-02-28",
            state: "finished",
            evidenceChanged: true,
            evidenceAccepted: false,
            earlierChangedTo: null,
          },
          {
            ...past,
            reconciliationId: WORK,
            number: 2,
            endDate: "2026-03-31",
            state: "working",
            evidenceChanged: false,
            evidenceAccepted: false,
            earlierChangedTo: null,
          },
        ],
      })),
    });

    const view = show();
    await view.findByRole("heading", {
      name: "Operating account (ends in 4321)",
    });

    const rows = view.getAllByRole("listitem");
    expect(rows[0]?.textContent).toContain("To March 31, 2026In progress");
    expect(rows[1]?.textContent).toContain("The bank evidence changed");
    expect(
      view
        .getByRole("link", {
          name: "Go on with the reconciliation to March 31, 2026",
        })
        .getAttribute("href"),
    ).toContain(`reconciliation=${WORK}`);
    expect(view.queryByRole("button")).toBeNull();
  });

  it("says why there is nothing here, and stops who may not see it", async () => {
    answers.all = json({ state: "blocked", reason: "books_not_started" });
    const view = show();
    await view.findByText(RECONCILIATION_BLOCKED.books_not_started);
    cleanup();
    answers.capabilities = [];
    expect(show().getByText("No access to Accounting")).toBeTruthy();
  });

  it("offers nothing to change to who may only look", async () => {
    answers.all = all({ mayWork: false });
    const view = show();
    await view.findByText(/Finance staff and administrators/u);
    expect(view.queryByRole("button")).toBeNull();
    cleanup();
    answers.one = one({ mayWork: false });
    const page = await matching();
    await page.findByText(/February 27, 2026: Money out \$15\.00/u);
    expect(
      page.queryByRole("button", { name: /Match|Enter|Change/u }),
    ).toBeNull();
    expect(page.getAllByRole("checkbox")).toHaveLength(1);
  });
});

const HAD_MONEY =
  "The bank account already had a balance when your books began";

const BALANCE = "The bank’s balance at the end of the day before";

const WHERE = "Where was it when your books began?";

const AT_BANK = "Already at the bank, missing in your books";

const fromNothing = () =>
  all({
    hasOpening: false,
    ledgerAccounts: ALL.ledgerAccounts.map((ledger) => ({
      ...ledger,
      openingBookCents: 0,
    })),
  });

describe("AL-3702: the first statement of books that began from nothing", () => {
  it("asks for no balance from before, and sends none", async () => {
    answers.all = fromNothing();
    const view = show();
    fireEvent.click(
      await view.findByRole("button", { name: "Reconcile a statement" }),
    );
    expect(view.queryByLabelText(BALANCE)).toBeNull();
    type(view, "Last day of the statement", "2026-02-28");
    type(view, "Closing balance", "350.50");
    click(view, "Save statement");
    await waitFor(() => expect(sent).toHaveBeenCalledOnce());
    expect(lastSent().body).toMatchObject({
      openingCents: null,
      openingList: [],
    });
  });

  it("takes the balance the bank already had, with what explains it", async () => {
    answers.all = fromNothing();
    const view = show();
    fireEvent.click(
      await view.findByRole("button", { name: "Reconcile a statement" }),
    );
    fireEvent.click(view.getByRole("checkbox", { name: HAD_MONEY }));
    expect(
      view.getByText(
        "Your books began on February 1, 2026 with nothing in this account. List here what the bank’s balance from before is made of. A check or a deposit on its way waits until the bank shows it. What was already at the bank you enter in your books, and then you match the two.",
      ),
    ).toBeTruthy();
    type(view, "Last day of the statement", "2026-02-28");
    type(view, "Closing balance", "450.50");
    click(view, "Save statement");
    expect(sent).not.toHaveBeenCalled();
    type(view, BALANCE, "100");
    expect(view.getByText(/so \$100\.00 isn’t explained yet\./u)).toBeTruthy();
    click(view, "Add an open item");
    type(view, "Date", "2026-01-25");
    type(view, "Reference", "Deposit of January");
    type(view, "Amount", "100");
    expect(view.getByText(/make \$0\.00, as your books say\./u)).toBeTruthy();
    click(view, "Save statement");
    expect(
      view.getAllByText("Item 1: Say whether it was already at the bank."),
    ).not.toHaveLength(0);
    expect(sent).not.toHaveBeenCalled();
    await choose(view, WHERE, AT_BANK);
    await choose(view, "What is it?", "Money the bank had received");
    click(view, "Save statement");
    await waitFor(() => expect(sent).toHaveBeenCalledOnce());
    expect(lastSent().body).toMatchObject({
      openingCents: 10_000,
      openingList: [
        {
          openItemId: null,
          date: "2026-01-25",
          reference: "Deposit of January",
          amountCents: -10_000,
          missingFrom: "books",
        },
      ],
    });
  });

  it("asks for a check on its way in the words of a check", async () => {
    answers.all = fromNothing();
    const view = show();
    fireEvent.click(
      await view.findByRole("button", { name: "Reconcile a statement" }),
    );
    fireEvent.click(view.getByRole("checkbox", { name: HAD_MONEY }));
    type(view, "Last day of the statement", "2026-02-28");
    type(view, "Closing balance", "100");
    type(view, BALANCE, "100");
    click(view, "Add an open item");
    await choose(
      view,
      WHERE,
      "Not at the bank yet: a check or a deposit on its way",
    );
    await choose(view, "What is it?", "A payment not cashed yet");
    type(view, "Date", "2026-01-25");
    type(view, "Reference", "Check 502");
    type(view, "Amount", "100");
    click(view, "Save statement");
    await waitFor(() => expect(sent).toHaveBeenCalledOnce());
    expect(lastSent().body).toMatchObject({
      openingList: [{ amountCents: -10_000, missingFrom: "bank" }],
    });
  });

  it("asks nothing new of books that began with an opening", async () => {
    const view = show();
    fireEvent.click(
      await view.findByRole("button", { name: "Reconcile a statement" }),
    );
    click(view, "Add an open item");
    expect(view.queryByLabelText(WHERE)).toBeNull();
  });

  it("sends nothing of it once the person says that there was none", async () => {
    answers.all = fromNothing();
    const view = show();
    fireEvent.click(
      await view.findByRole("button", { name: "Reconcile a statement" }),
    );
    fireEvent.click(view.getByRole("checkbox", { name: HAD_MONEY }));
    type(view, BALANCE, "100");
    fireEvent.click(view.getByRole("checkbox", { name: HAD_MONEY }));
    type(view, "Last day of the statement", "2026-02-28");
    type(view, "Closing balance", "350.50");
    click(view, "Save statement");
    await waitFor(() => expect(sent).toHaveBeenCalledOnce());
    expect(lastSent().body).toMatchObject({
      openingCents: null,
      openingList: [],
    });
  });

  it("keeps what was named when the statement is changed", async () => {
    answers.one = one({
      figures: {
        ...FIGURES,
        hasOpening: false,
        beforeCents: 20_000,
        openingBookCents: 0,
      },
    });
    const view = await matching();
    click(view, "Change the statement’s day or balance");
    expect(
      view
        .getByRole("checkbox", { name: HAD_MONEY })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(view.getByLabelText(BALANCE)).toHaveProperty("value", "200.00");
    expect(view.getByLabelText("Reference")).toHaveProperty(
      "value",
      "Check 502",
    );
  });

  it("doesn’t take a side for an earlier opening item without one in books that started from nothing", async () => {
    answers.one = one({
      figures: {
        ...FIGURES,
        hasOpening: false,
        beforeCents: 20_000,
        openingBookCents: 0,
      },
      openingList: WORKING.openingList.map((item) => ({
        ...item,
        missingFrom: null,
      })),
    });
    const view = await work("finish", "Finish this reconciliation");
    await view.findByText("From before your books began");
    expect(view.queryByText("Payment not cashed yet")).toBeNull();
    expect(view.queryByText(AT_BANK)).toBeNull();
  });

  it("never calls what the bank already had a payment that isn’t cashed", async () => {
    answers.one = one({
      figures: {
        ...FIGURES,
        hasOpening: false,
        beforeCents: 20_000,
        openingBookCents: 0,
        refusals: ["opening_item_not_entered"],
      },
      openingList: WORKING.openingList.map((item) => ({
        ...item,
        missingFrom: "books",
      })),
    });
    const view = await work("finish", "Finish this reconciliation");
    await view.findByText(AT_BANK);
    expect(
      view.getByText(RECONCILIATION_REFUSED.opening_item_not_entered),
    ).toBeTruthy();
    expect(view.queryByText("Payment not cashed yet")).toBeNull();
  });
});

describe("AL-3702: matching a statement with the books", () => {
  it("says which of the two sums is off, and by how much", async () => {
    const view = await matching();

    const bank = within(
      view.getByRole("region", { name: "Does the bank’s own list add up?" }),
    );

    const books = within(
      view.getByRole("region", { name: "Do your books agree?" }),
    );

    expect(bank.getByText("This adds up.")).toBeTruthy();
    expect(bank.getAllByText("$9,585.50")).toHaveLength(2);
    expect(
      books.getByText(
        "Off by $335.50: your matched lines come to less than the statement.",
      ),
    ).toBeTruthy();
  });

  it("matches several lines with one row only when both sides are equal", async () => {
    const view = await matching();
    await tick(view, /February 5, 2026: Money in \$350\.50/u);
    await tick(view, /February 3, 2026: Money in \$100\.00/u);
    expect(view.getByText("The two sides differ by $250.50.")).toBeTruthy();
    click(view, "Match these");
    expect(sent).not.toHaveBeenCalled();
    await tick(view, /February 3, 2026: Money in \$250\.50/u);
    expect(view.getByText("Both sides are equal.")).toBeTruthy();
    click(view, "Match these");
    await waitFor(() =>
      expect(view.queryByText("Both sides are equal.")).toBeNull(),
    );
    expect(lastSent()).toEqual({
      path: "matches",
      body: {
        legalEntityId: ENTITY,
        reconciliationId: WORK,
        matches: [
          {
            bank: [DEPOSIT],
            books: [
              { entryId: GIFT, ordinal: 1 },
              { entryId: SECOND_GIFT, ordinal: 1 },
            ],
          },
        ],
        undo: [],
        expectedRevision: 3,
      },
    });
  });

  it("matches a proposal only when a person says so, one or all shown", async () => {
    answers.one = one({
      proposals: {
        total: 2,
        shown: [
          proposal(RENT, RENT_ENTRY, -125_000),
          {
            ...proposal(FEE, "", -20_000),
            entryId: null,
            ordinal: null,
            openItemId: CHECK,
          },
        ],
        pendingNear: false,
      },
    });

    const view = await matching();
    expect(sent).not.toHaveBeenCalled();
    click(view, "Match Money out $1,250.00 of February 12, 2026");
    await waitFor(() => expect(sent).toHaveBeenCalledOnce());

    const rent = {
      bank: [RENT],
      books: [{ entryId: RENT_ENTRY, ordinal: 1 }],
    };

    expect(lastSent().body).toMatchObject({ matches: [rent] });
    await view.findByText("Matched");
    click(view, "Match these 2");
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
    expect(lastSent().body).toMatchObject({
      matches: [rent, { bank: [FEE], books: [{ openItemId: CHECK }] }],
    });
  });

  it.each([
    ["within or beside the statement, to who matches", true, true, true],
    ["not without one near", true, false, false],
    ["not to who may only look", false, true, false],
  ])(
    "says what a pending row holds back: %s",
    async (_name, mayWork, pendingNear, isSaid) => {
      answers.one = one({
        mayWork,
        proposals: { total: 0, shown: [], pendingNear },
        figures: { ...FIGURES, rowsPending: 0 },
      });
      const view = await matching();

      const said = view.queryByText(
        "The other half of a line may be a pending row. So Asym doesn’t propose a line with the same amount as a pending row at most 7 days away, or one with the same amount and the line’s own reference, however old, unless a posted row in those days has the same reference. That includes pending rows just before or after the statement. You can still match such a line by hand.",
      );

      expect(said !== null).toBe(isSaid);
    },
  );

  it("shows both references of a proposal, and says why it is one", async () => {
    answers.one = one({
      proposals: {
        total: 1,
        shown: [
          {
            ...proposal(RENT, RENT_ENTRY, -125_000),
            sameReference: false,
            bankReference: "CHK 1001",
            bookReference: "1002",
          },
        ],
        pendingNear: false,
      },
    });

    const view = await matching();

    const section = await view.findByRole("region", {
      name: "1 pair that may belong together",
    });

    expect(section.textContent).toContain(
      "Bank, February 12, 2026: Rent · Reference CHK 1001",
    );
    expect(section.textContent).toContain(
      "Books, February 10, 2026: Office rent · Reference 1002",
    );
    expect(section.textContent).toContain(
      "Each pair has the same amount, at most 7 days apart. Either the references are the same, not counting zeros in front of a number, or Asym found nothing else that could be the other half. Compare the two sides: a pair counts only when you match it.",
    );
  });

  it("asks the server for what is still open, by amount and day, a page at a time", async () => {
    answers.list = async (url) =>
      await json({
        state: "found",
        found: {
          list: url.searchParams.get("list"),
          revision: 3,
          total: 120,
          items: url.searchParams.get("list") === "bank" ? ROWS : LINES,
        },
      })(url);

    const view = await matching();

    const askedFor = () =>
      asked.mock.calls
        .filter(([path]) => path === `${ROUTE}/list`)
        .map(([, query]) => query);

    await view.findByRole("group", { name: "Pages of From the bank" });
    expect(askedFor()).toContainEqual({
      reconciliationId: WORK,
      list: "bank",
      open: "only",
      offset: "0",
    });
    fireEvent.click(
      within(
        view.getByRole("group", { name: "Pages of From the bank" }),
      ).getByRole("button", { name: "Later" }),
    );
    await waitFor(() =>
      expect(askedFor()).toContainEqual(
        expect.objectContaining({ list: "bank", offset: "50" }),
      ),
    );
    type(view, "Amount", "350.50");
    type(view, "From", "2026-02-02");
    fireEvent.click(
      view.getByRole("checkbox", { name: "Only what’s still open" }),
    );
    await waitFor(() =>
      expect(askedFor()).toContainEqual({
        reconciliationId: WORK,
        list: "books",
        offset: "0",
        amountCents: "35050",
        from: "2026-02-02",
      }),
    );
  });

  it("leads from a row that isn’t in the books to the entry form, filled in", async () => {
    const view = await matching();
    fireEvent.click(
      await view.findByRole("button", {
        name: "Not in your books? Enter it: February 27, 2026, Money out $15.00",
      }),
    );
    await view.findByRole("heading", { name: "New entry" });
    expect(view.getByLabelText("Date")).toHaveProperty("value", "2026-02-27");
    const first = within(view.getByRole("group", { name: "Line 1" }));
    const second = within(view.getByRole("group", { name: "Line 2" }));
    expect(
      first.getByRole("combobox", { name: "Account" }).textContent,
    ).toContain("1000 Bank account");
    expect(first.getByLabelText("Credit")).toHaveProperty("value", "15.00");
    expect(first.getByLabelText("Debit")).toHaveProperty("value", "");
    expect(second.getByLabelText("Debit")).toHaveProperty("value", "15.00");
    expect(sent).not.toHaveBeenCalled();
    expect(ACCOUNTS[0]?.accountId).toBe(LEDGER);
  });

  it("refuses the second of two people and shows what the first one changed", async () => {
    const view = await matching();
    await tick(view, /February 5, 2026: Money in \$350\.50/u);
    await tick(view, /February 3, 2026: Money in \$100\.00/u);
    await tick(view, /February 3, 2026: Money in \$250\.50/u);
    answers.write = json(
      { code: "stale", error: RECONCILIATION_CHANGED },
      { status: 409, headers: { "x-asym-route-refusal": "1" } },
    );
    answers.one = one({
      revision: 4,
      changedByName: "Ben Books",
      figures: { ...FIGURES, closingCents: 958_551, rowsOpen: 1 },
    });
    click(view, "Match these");
    await view.findByText(RECONCILIATION_CHANGED);
    await view.findByText("What changed");
    expect(
      view
        .getAllByRole("note")
        .some(({ textContent }) =>
          /Changed since you opened it, .* by Ben Books\./u.test(textContent),
        ),
    ).toBe(true);
    expect(
      view.getByText("The closing balance: was $9,585.50, now $9,585.51."),
    ).toBeTruthy();
    expect(
      view.getByText("Open bank rows: was 2 rows, now 1 row."),
    ).toBeTruthy();
  });

  it("takes a match apart", async () => {
    const view = await work("matches", "What’s matched");
    fireEvent.click(
      await view.findByRole("button", { name: /^Take apart the match of/u }),
    );
    await view.findByText("The match was taken apart");
    expect(lastSent()).toMatchObject({
      path: "matches",
      body: { matches: [], undo: [MATCH], expectedRevision: 3 },
    });
  });
});

describe("AL-3702: finishing and reopening a reconciliation", () => {
  it("says what is in the way, what waits at the bank, and whose money it is", async () => {
    const view = await work("finish", "Finish this reconciliation");
    expect(view.getByText(RECONCILIATION_REFUSED.rows_open)).toBeTruthy();
    expect(view.getByText(RECONCILIATION_REFUSED.books_off)).toBeTruthy();
    expect(
      view.queryByRole("button", { name: "Finish reconciliation" }),
    ).toBeNull();
    await view.findByText("Payment not cashed yet");
    expect(view.getAllByText("Deposit on the way")).toHaveLength(2);
    expect(
      view.getByText("Below zero: it used other funds’ money"),
    ).toBeTruthy();
    expect(view.getByText("-$749.50")).toBeTruthy();
    expect(view.getAllByText(/^A missionary’s fund/u).length).toBeGreaterThan(
      0,
    );
  });

  it("finishes when nothing is in the way, and only with what was checked", async () => {
    answers.one = one({ figures: FINISHED.figures });
    const view = await work("finish", "Finish this reconciliation");
    click(view, "Finish reconciliation");
    expect(view.getByText(/nothing dated on or before/u)).toBeTruthy();
    click(view, "Finish reconciliation");
    expect(view.getByText("This can’t be saved yet")).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
    type(view, "What did you check?", " The paper statement. ");
    click(view, "Finish reconciliation");
    await view.findByText("The reconciliation is finished");
    expect(lastSent()).toEqual({
      path: "settlements",
      body: {
        legalEntityId: ENTITY,
        reconciliationId: WORK,
        action: "finish",
        reason: "The paper statement.",
        expectedRevision: 3,
      },
    });
  });

  it.each([
    [
      "Finish reconciliation",
      "Finish this reconciliation",
      () => one({ figures: FINISHED.figures }),
    ],
    ["Reopen", "This one is finished", () => one({}, FINISHED)],
  ])(
    "keeps it readable and says why “%s” waits after a restore",
    async (name, title, answer) => {
      answers.bookCheck = json({ state: "found", check: HELD_BOOKS });
      answers.one = answer();
      const view = await work("finish", title);
      const waits = await view.findByText(WAITS_ON_ACCOUNTING);
      const button = view.getByRole("button", { name });
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(button.getAttribute("aria-describedby")).toBe(waits.id);
      fireEvent.click(button);
      expect(view.queryByRole("textbox")).toBeNull();
    },
  );

  it("doesn’t let one person finish where two are needed", async () => {
    answers.one = one({
      figures: { ...FINISHED.figures, refusals: ["second_person_needed"] },
    });
    const view = await work("finish", "Finish this reconciliation");
    expect(view.getByText("One person can’t finish this")).toBeTruthy();
    expect(
      view.getAllByText(RECONCILIATION_REFUSED.second_person_needed),
    ).toHaveLength(2);
    expect(
      view.queryByRole("button", { name: "Finish reconciliation" }),
    ).toBeNull();
  });

  it("reopens only with a reason, and keeps what it said readable", async () => {
    answers.one = one({}, FINISHED);
    const view = await work("finish", "This one is finished");
    expect(
      view.getByText("Checked: Compared with the paper statement."),
    ).toBeTruthy();
    click(view, "Show what it said");
    await view.findByText(/As it was when it was finished/u);
    expect(
      view.getByText(/Funds and people have the names they have today/u),
    ).toBeTruthy();
    expect(view.getByText(/Payment not cashed yet, .*Check 502/u)).toBeTruthy();
    click(view, "Reopen");
    click(view, "Reopen");
    expect(sent).not.toHaveBeenCalled();
    type(view, "Why are you reopening it?", "A row was missing.");
    click(view, "Reopen");
    await view.findByText("The reconciliation is open again");
    expect(lastSent().body).toMatchObject({
      action: "reopen",
      reason: "A row was missing.",
      expectedRevision: 5,
    });
  });

  it.each([
    [
      "finish",
      "Finish this reconciliation",
      () => one({ mayWork: false, figures: FINISHED.figures }),
    ],
    ["reopen", "This one is finished", () => one({ mayWork: false }, FINISHED)],
  ])(
    "offers no button to %s to who may only look",
    async (_, title, answer) => {
      answers.one = answer();
      const view = await work("finish", title);
      expect(view.queryByRole("button", { name: /Finish|Reopen/u })).toBeNull();
    },
  );

  it.each([
    [99, false],
    [100, true],
  ])(
    "says that its list of changed rows can go on: %i rows, %s",
    async (rows, cut) => {
      answers.one = one(
        {
          evidenceChanges: Array.from({ length: rows }, (_, place) => ({
            observationId: `${FEE.slice(0, -3)}${String(place).padStart(3, "0")}`,
            change: "added",
            date: "2026-02-27",
            amountCents: -1500,
            description: `Fee ${place}`,
          })),
        },
        FINISHED,
      );
      const view = await work("finish", "This one is finished");
      expect(view.getAllByText(/^New: /u)).toHaveLength(rows);
      expect(
        view.queryByText("The first 100 are shown. There can be more.") !==
          null,
      ).toBe(cut);
    },
  );

  it("says that the evidence changed, and what", async () => {
    answers.one = one(
      {
        evidenceChanges: [
          {
            observationId: FEE,
            change: "gone",
            date: "2026-02-27",
            amountCents: -1500,
            description: "Monthly fee",
          },
        ],
      },
      FINISHED,
    );
    const view = await work("finish", "This one is finished");
    expect(view.getByText("The bank evidence changed")).toBeTruthy();
    expect(view.getByText(/doesn’t count as reconciled/u)).toBeTruthy();
    expect(
      view.getByText(/No longer there: .*Money out \$15\.00 · Monthly fee/u),
    ).toBeTruthy();
  });

  it("explains on a finished statement that entries added since then can appear and Fund moves cancel out", async () => {
    const working = await work("finish", "Finish this reconciliation");
    expect(
      working.getByText(
        "Deposits on the way and payments not cashed by the last day. They wait for a later statement.",
      ),
    ).toBeTruthy();
    expect(working.queryByText(/Entries added since/u)).toBeNull();
    cleanup();

    answers.one = one({}, FINISHED);
    const done = await work("finish", "This one is finished");
    expect(
      done.getByText(
        /Entries added since it was finished can appear here, and moves between Funds cancel out\./u,
      ),
    ).toBeTruthy();
  });

  it("shows the opening items of a finished statement to someone who may only look, and keeps Fund names masked", async () => {
    answers.one = one({ mayWork: false }, FINISHED);
    answers.held = json({
      state: "found",
      found: {
        ...HELD,
        figures: {
          ...HELD.figures,
          openingBookCents: 1_035_000,
          openingItemsCents: -15_000,
        },
        openingList: [
          ...HELD.openingList,
          {
            openItemId: "33333333-0000-4000-8000-000000000002",
            date: "2026-01-30",
            reference: "Deposit 101",
            amountCents: 5000,
          },
        ],
      },
    });
    const view = await work("finish", "This one is finished");
    expect(view.queryByRole("button", { name: "Reopen" })).toBeNull();
    click(view, "Show what it said");
    await view.findByText(/As it was when it was finished/u);
    expect(
      view.getByRole("heading", { name: "When your books began" }),
    ).toBeTruthy();

    const list = within(
      view.getByRole("list", {
        name: "Items still open when your books began",
      }),
    );

    expect(list.getByText("A payment not cashed yet")).toBeTruthy();
    expect(list.getByText("Check 502")).toBeTruthy();
    expect(list.getByText("$200.00")).toBeTruthy();
    expect(list.getByText("A deposit on the way")).toBeTruthy();
    expect(list.getByText("Deposit 101")).toBeTruthy();
    expect(list.getByText("$50.00")).toBeTruthy();
    expect(
      view.getByText(
        /\$10,500\.00 and the items make \$10,350\.00, as your books say\./u,
      ),
    ).toBeTruthy();
    expect(view.getAllByText("A missionary’s fund")).toHaveLength(3);
  });

  it("hides the opening items of a finished statement when there are none", async () => {
    answers.one = one({ mayWork: false }, FINISHED);
    answers.held = json({
      state: "found",
      found: { ...HELD, openingList: [] },
    });
    const view = await work("finish", "This one is finished");
    click(view, "Show what it said");
    await view.findByText(/As it was when it was finished/u);
    expect(
      view.queryByRole("heading", { name: "When your books began" }),
    ).toBeNull();
  });

  it("marks every mandatory bank reconciliation control required and leaves optional filters optional", async () => {
    const overview = show();
    await overview.findByText("In your books: 1000 Bank account");
    click(overview, "Change its account");
    expect(
      overview
        .getByRole("combobox", { name: "Account of your books" })
        .getAttribute("aria-required"),
    ).toBe("true");
    expect(
      overview
        .getByLabelText("How do you know it’s this one?")
        .hasAttribute("required"),
    ).toBe(true);
    click(overview, "Cancel");

    click(overview, "Reconcile a statement");
    expect(
      overview
        .getByLabelText("Last day of the statement")
        .hasAttribute("required"),
    ).toBe(true);
    expect(
      overview.getByLabelText("Closing balance").hasAttribute("required"),
    ).toBe(true);
    expect(
      overview
        .getByLabelText("The bank’s balance at the end of the day before")
        .hasAttribute("required"),
    ).toBe(true);
    click(overview, "Add an open item");
    expect(
      overview
        .getByRole("combobox", { name: "What is it?" })
        .getAttribute("aria-required"),
    ).toBe("true");
    expect(overview.getByLabelText("Date").hasAttribute("required")).toBe(true);
    expect(overview.getByLabelText("Reference").hasAttribute("required")).toBe(
      true,
    );
    expect(overview.getByLabelText("Amount").hasAttribute("required")).toBe(
      true,
    );
    cleanup();

    const matchingView = await work("match", "Match the bank with your books");
    expect(matchingView.getByLabelText("Amount").hasAttribute("required")).toBe(
      false,
    );
    expect(matchingView.getByLabelText("From").hasAttribute("required")).toBe(
      false,
    );
    expect(
      matchingView.getByLabelText("Through").hasAttribute("required"),
    ).toBe(false);
    endPage();
    startPage();
    answers.one = one({ figures: { ...FIGURES, refusals: [] } });
    const finishView = await work("finish", "Finish this reconciliation");
    click(finishView, "Finish reconciliation");
    expect(
      finishView.getByLabelText("What did you check?").hasAttribute("required"),
    ).toBe(true);

    endPage();
    startPage();
    answers.one = one({}, FINISHED);
    const reopenView = await work("finish", "This one is finished");
    click(reopenView, "Reopen");
    expect(
      reopenView
        .getByLabelText("Why are you reopening it?")
        .hasAttribute("required"),
    ).toBe(true);
  });

  it("says when it isn’t there", async () => {
    answers.one = json({ error: "Not found" }, { status: 404 });
    const view = show(`?reconciliation=${WORK}`);
    await view.findByText("This reconciliation isn’t here");
    expect(
      view.getByRole("link", { name: "Back to all bank accounts" }),
    ).toBeTruthy();
  });
});

describe("AL-3702: a balance as a person types it", () => {
  it.each([
    ["1,234.56", 123_456],
    ["-1,234.56", -123_456],
    ["−$5", -500],
    ["0", 0],
    ["-0", 0],
    ["", null],
    ["1.234", null],
    ["--5", null],
  ])("reads %j", (text, cents) => {
    expect(signedCentsOf(text)).toBe(cents);
  });
});
