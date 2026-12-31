// @vitest-environment jsdom
import { act, fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  RECONCILIATION_CHANGED,
  RECONCILIATION_REFUSED,
} from "../../../../../packages/api/src/admin/accounting/reconciliation-answer";
import type {
  Reconciliation,
  Reconciliations,
} from "../../../../../packages/api/src/admin/accounting/reconciliation-answer";
import {
  ALL,
  BANK,
  DEPOSIT,
  FEE,
  FIGURES,
  FINISHED,
  GIFT,
  HELD,
  LINES,
  MATCHES,
  OTHER_LEDGER,
  RENT,
  RENT_ENTRY,
  ROWS,
  WORK,
} from "./accounting-reconciliation-fixture";
import {
  ROUTE,
  all,
  answers,
  asked,
  choose,
  click,
  commands,
  endPage,
  finish,
  goTo,
  json,
  lastSent,
  lists,
  lost,
  matching,
  one,
  proposal,
  refused,
  reload,
  saved,
  sent,
  show,
  startPage,
  tick,
  type,
  work,
} from "./accounting-reconciliation-harness";
import type { Answer, View } from "./accounting-reconciliation-harness";

beforeEach(startPage);

afterEach(endPage);

const STALE = refused("stale", RECONCILIATION_CHANGED);

const ENTER = /^Not in your books\? Enter it: February 27, 2026/u;

const askedLists = (list: string) =>
  asked.mock.calls
    .filter(([path, query]) => path === `${ROUTE}/list` && query.list === list)
    .map(([, query]) => query);

const past = (
  number: number,
  endDate: string,
  extra: Partial<
    Reconciliations["bankAccounts"][number]["reconciliations"][number]
  > = {},
) => ({
  reconciliationId: `eeeeeeee-0000-4000-8000-00000000001${number}`,
  number,
  endDate,
  closingCents: 1000,
  state: "finished" as const,
  evidenceChanged: false,
  earlierChangedTo: null,
  changedAt: "2026-03-05T10:00:00Z",
  changedByName: null,
  ...extra,
});

const withPast = (
  reconciliations: Reconciliations["bankAccounts"][number]["reconciliations"],
  extra: Partial<Reconciliations["bankAccounts"][number]> = {},
) =>
  all({
    bankAccounts: ALL.bankAccounts.map((account) => ({
      ...account,
      ...extra,
      reconciliations,
    })),
  });

const openRow = async (view: View) =>
  fireEvent.click(await view.findByRole("button", { name: ENTER }));

const writeEntry = async (view: View) => {
  await openRow(view);
  await view.findByRole("heading", { name: "New entry" });
  await choose(view, "Fund", "General", 0);
  await choose(view, "Account", "5000 Expenses", 1);
  await choose(view, "What was it for?", "Program: the ministry work itself");
  await choose(view, "Where was the activity?", "South Asia");
  await choose(view, "Fund", "General", 1);
  type(view, "Why are you making this entry?", "The bank’s fee.");
  click(view, "Check entry");
  fireEvent.click(await view.findByRole("button", { name: "Post entry" }));
};

const posted = json({
  outcome: "applied",
  legalEntityId: ALL.legalEntityId,
  entryId: "22222222-0000-4000-8000-000000000009",
});

describe("AL-3702: an entry from a bank row is never posted twice", () => {
  it.each([
    ["the row", async () => await Promise.resolve()],
    [
      "the view",
      async (view: View) => {
        goTo("matches");
        await view.findByRole("heading", { name: "What’s matched" });
        goTo("match");
        await view.findByRole("heading", {
          name: "Match the bank with your books",
        });
      },
    ],
  ])(
    "sends the same command again after a lost answer and leaving %s",
    async (_, leave) => {
      const view = await matching();
      answers.write = lost;
      await writeEntry(view);
      await view.findByText("The entry isn’t confirmed");
      expect(sent).toHaveBeenCalledOnce();
      click(view, "Back to matching");
      await leave(view);
      await openRow(view);
      await view.findByText("The entry isn’t confirmed");
      expect(view.getByText(/The bank’s fee\./u)).toBeTruthy();
      expect(view.queryByRole("heading", { name: "New entry" })).toBeNull();
      answers.write = posted;
      click(view, "Post it again");
      await view.findByText("The entry was posted");
      expect(view.getByText("Now match it with its bank row.")).toBeTruthy();
      expect(sent).toHaveBeenCalledTimes(2);
      expect(sent.mock.calls[1]).toEqual(sent.mock.calls[0]);
    },
  );

  it("offers no new entry while the first one is still on its way", async () => {
    const view = await matching();
    const waiting = Promise.withResolvers<Response>();
    answers.write = () => waiting.promise;
    await writeEntry(view);
    await waitFor(() => expect(sent).toHaveBeenCalledOnce());
    goTo("matches");
    await view.findByRole("heading", { name: "What’s matched" });
    goTo("match");
    await openRow(view);
    await view.findByText("The entry isn’t confirmed");
    expect(view.queryByRole("heading", { name: "New entry" })).toBeNull();
    answers.write = posted;
    click(view, "Post it again");
    await view.findByText("The entry was posted");
    expect(sent.mock.calls[1]).toEqual(sent.mock.calls[0]);
  });

  it("stays unconfirmed when posting it again gets no answer either", async () => {
    const view = await matching();
    answers.write = lost;
    await writeEntry(view);
    await view.findByText("The entry isn’t confirmed");
    click(view, "Post it again");
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
    await view.findByRole("button", { name: "Post it again" });
    expect(view.queryByRole("heading", { name: "New entry" })).toBeNull();
    answers.write = posted;
    click(view, "Post it again");
    await view.findByText("The entry was posted");
    expect(sent.mock.calls[2]).toEqual(sent.mock.calls[0]);
  });

  it("offers the form again only when the entry was refused", async () => {
    const view = await matching();
    answers.write = lost;
    await writeEntry(view);
    await view.findByText("The entry isn’t confirmed");
    answers.write = refused("changed", "The balances changed.");
    click(view, "Post it again");
    await view.findByText("The balances changed.");
    await view.findByRole("heading", { name: "New entry" });
    expect(view.getByText(/The bank’s fee\./u)).toBeTruthy();
    expect(view.queryByRole("button", { name: "Post it again" })).toBeNull();
  });

  it("says that a row’s entry was posted when its row is opened again", async () => {
    const view = await matching();
    answers.write = posted;
    await writeEntry(view);
    await view.findByText("The entry was posted");
    await openRow(view);
    await expect(
      view.findByText(/^You already posted an entry for this row\./u),
    ).resolves.toBeTruthy();
  });
});

describe("AL-3702: a change whose answer was lost", () => {
  it("asks for the same match again and goes on as if the first answer had come", async () => {
    const view = await matching();
    await tick(view, /February 5, 2026: Money in \$350\.50/u);
    await tick(view, /February 3, 2026: Money in \$100\.00/u);
    await tick(view, /February 3, 2026: Money in \$250\.50/u);
    answers.write = lost;
    answers.one = one({ revision: 4 });
    click(view, "Match these");
    await view.findByText("The match isn’t confirmed");
    answers.write = saved;
    click(view, "Try again");
    await view.findByText("Matched");
    expect(sent).toHaveBeenCalledTimes(2);
    expect(sent.mock.calls[1]).toEqual(sent.mock.calls[0]);
    expect(view.queryByRole("group", { name: "What you chose" })).toBeNull();
  });

  it("gives another match its own command and the newest revision", async () => {
    answers.one = one({
      proposals: {
        total: 2,
        shown: [
          proposal(RENT, RENT_ENTRY, -125_000),
          { ...proposal(FEE, GIFT, -1500), bankDate: "2026-02-27" },
        ],
        pendingNear: false,
      },
    });
    const view = await matching();
    answers.write = lost;
    click(view, "Match Money out $1,250.00 of February 12, 2026");
    await view.findByText("The match isn’t confirmed");
    answers.write = saved;
    click(view, "Match Money out $15.00 of February 27, 2026");
    await view.findByText("Matched");
    expect(new Set(commands()).size).toBe(2);
  });

  it("remembers the act when the person left the view and came back", async () => {
    const view = await work("matches", "What’s matched");
    answers.write = lost;
    const name = /^Take apart the match of/u;
    fireEvent.click(await view.findByRole("button", { name }));
    await view.findByText("Your change isn’t confirmed");
    goTo("match");
    await view.findByRole("heading", {
      name: "Match the bank with your books",
    });
    goTo("matches");
    answers.write = saved;
    fireEvent.click(await view.findByRole("button", { name }));
    await view.findByText("The match was taken apart");
    expect(sent.mock.calls[1]).toEqual(sent.mock.calls[0]);
  });

  it("sends the same request when the first try had already moved it on", async () => {
    answers.one = one({
      proposals: {
        total: 1,
        shown: [proposal(RENT, RENT_ENTRY, -125_000)],
        pendingNear: false,
      },
    });
    const view = await matching();
    const name = "Match Money out $1,250.00 of February 12, 2026";
    answers.write = lost;
    click(view, name);
    await view.findByText("The match isn’t confirmed");
    answers.one = one({
      revision: 4,
      changedByName: "Newest Reader",
      proposals: {
        total: 1,
        shown: [proposal(RENT, RENT_ENTRY, -125_000)],
        pendingNear: false,
      },
    });
    await reload();
    await view.findByText(/Newest Reader/u);
    answers.write = saved;
    click(view, name);
    await view.findByText("Matched");
    expect(sent).toHaveBeenCalledTimes(2);
    expect(sent.mock.calls[1]).toEqual(sent.mock.calls[0]);
    expect(lastSent().body).toMatchObject({ expectedRevision: 3 });
  });

  it("closes the reopen form once the reconciliation is in progress again", async () => {
    answers.one = one({}, FINISHED);
    const view = await work("finish", "This one is finished");
    click(view, "Reopen");
    type(view, "Why are you reopening it?", "A row was missing.");
    answers.write = lost;
    answers.one = one({ revision: 6 });
    click(view, "Reopen");
    await view.findByText("Reopening isn’t confirmed");
    await view.findByRole("heading", { name: "Finish this reconciliation" });
    expect(view.queryByLabelText("Why are you reopening it?")).toBeNull();
    answers.write = json({
      outcome: "exact_replay",
      reconciliationId: WORK,
      revision: 6,
      matchesUndone: 0,
    });
    click(view, "Try again");
    await view.findByText("The reconciliation is open again");
    expect(sent.mock.calls[1]).toEqual(sent.mock.calls[0]);
  });

  it("says that the first try went through when others changed it since", async () => {
    answers.one = one({ figures: FINISHED.figures });
    const view = await work("finish", "Finish this reconciliation");
    answers.write = lost;
    answers.one = one({ revision: 5, figures: FINISHED.figures });
    finish(view);
    await view.findByText("Finishing isn’t confirmed");
    answers.write = saved;
    click(view, "Try again");
    await view.findByText("Your first try went through");
    expect(view.queryByText("The reconciliation is finished")).toBeNull();
    finish(view);
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(3));
    expect(new Set(commands()).size).toBe(2);
    expect(lastSent().body).toMatchObject({ expectedRevision: 5 });
  });

  it("never says that nothing was saved when an earlier try may have been", async () => {
    const view = await matching();
    click(view, "Change the statement’s day or balance");
    type(view, "Closing balance", "9,585.51");
    answers.write = lost;
    click(view, "Save statement");
    await view.findByText("The statement isn’t confirmed");
    answers.write = STALE;
    answers.one = one({ revision: 5 });
    click(view, "Save statement");
    await view.findByText(/has changed since your first try/u);
    expect(view.queryByText(RECONCILIATION_CHANGED)).toBeNull();
    expect(view.queryByText("The statement wasn’t saved")).toBeNull();
    answers.write = saved;
    click(view, "Save statement");
    await view.findByText("The statement was saved");
    expect(new Set(commands()).size).toBe(2);
    expect(lastSent().body).toMatchObject({ expectedRevision: 5 });
  });

  it("asks for the same account again", async () => {
    answers.write = lost;
    const view = show();
    fireEvent.click(
      await view.findByRole("button", { name: "Change its account" }),
    );
    await choose(view, "Account of your books", "1010 Savings");
    type(view, "How do you know it’s this one?", "The last four digits.");
    answers.all = withPast([], { accountId: OTHER_LEDGER, linkRevision: 2 });
    click(view, "Save account");
    await view.findByText("The account isn’t confirmed");
    answers.write = json({
      outcome: "exact_replay",
      bankAccountId: BANK,
      revision: 2,
    });
    click(view, "Try again");
    await view.findByText("The account was saved");
    expect(sent.mock.calls[1]).toEqual(sent.mock.calls[0]);
  });
});

describe("AL-3702: two people at one reconciliation", () => {
  const editing = async () => {
    const view = await matching();
    click(view, "Change the statement’s day or balance");
    type(view, "Closing balance", "1,234.56");

    return view;
  };

  it("keeps the refusal and what was typed when a colleague finished it", async () => {
    const view = await editing();
    answers.write = STALE;
    answers.one = one({ changedByName: "Ben Books" }, FINISHED);
    click(view, "Save statement");
    await view.findByText(RECONCILIATION_CHANGED);
    await view.findByText("What changed");
    expect(
      view.getByText("The reconciliation: was in progress, now finished."),
    ).toBeTruthy();
    expect(view.getByLabelText("Closing balance")).toHaveProperty(
      "value",
      "1,234.56",
    );
    expect(view.queryByRole("button", { name: "Save statement" })).toBeNull();
    click(view, "Close");
    expect(view.queryByLabelText("Closing balance")).toBeNull();
  });

  it("keeps them when the account was unlinked and the work dropped", async () => {
    const view = await editing();
    answers.write = refused("not_found", "This isn’t here any more.", 404);
    answers.one = json({ error: "Not found" }, { status: 404 });
    click(view, "Save statement");
    await view.findByText("This reconciliation isn’t here");
    expect(view.getByText("The statement wasn’t saved")).toBeTruthy();
    expect(view.getByLabelText("Closing balance")).toHaveProperty(
      "value",
      "1,234.56",
    );
  });

  it("saves over a colleague’s change only after showing it", async () => {
    const view = await editing();
    answers.write = STALE;
    answers.one = one({
      revision: 4,
      figures: { ...FIGURES, closingCents: 1 },
    });
    click(view, "Save statement");
    await view.findByText("The closing balance: was $9,585.50, now $0.01.");
    answers.write = saved;
    click(view, "Save statement");
    await view.findByText("The statement was saved");
    expect(lastSent().body).toMatchObject({
      expectedRevision: 4,
      closingCents: 123_456,
    });
  });

  it("saves what was opened, not what a reload brought in unseen", async () => {
    const view = await editing();
    answers.one = one({ revision: 4, changedByName: "Ben Books" });
    await reload();
    await view.findByText(/Ben Books/u);
    click(view, "Save statement");
    await view.findByText("The statement was saved");
    expect(lastSent().body).toMatchObject({ expectedRevision: 3 });
  });

  it("offers nothing to change once it isn’t there any more", async () => {
    const view = await matching();
    const change = { name: "Change the statement’s day or balance" };
    await view.findAllByRole("checkbox", { name: /Money/u });
    expect(view.getByRole("button", change)).toBeTruthy();
    answers.one = json({ error: "Not found" }, { status: 404 });
    await reload();
    await view.findByText("This reconciliation isn’t here");
    expect(view.queryByRole("button", change)).toBeNull();
    expect(view.queryByRole("checkbox", { name: /Money/u })).toBeNull();
  });

  it("keeps the reason readable when a colleague reopened it first", async () => {
    answers.one = one({}, FINISHED);
    const view = await work("finish", "This one is finished");
    click(view, "Reopen");
    type(view, "Why are you reopening it?", "A row was missing.");
    answers.write = STALE;
    answers.one = one({ revision: 6 });
    click(view, "Reopen");
    await view.findByRole("heading", { name: "Finish this reconciliation" });
    expect(view.getByText(RECONCILIATION_CHANGED)).toBeTruthy();
    expect(view.getByText("You wrote: A row was missing.")).toBeTruthy();
  });

  it("keeps what was checked readable when a colleague finished it first", async () => {
    answers.one = one({ figures: FINISHED.figures });
    const view = await work("finish", "Finish this reconciliation");
    answers.write = STALE;
    answers.one = one({}, FINISHED);
    finish(view, "Every open check.");
    await view.findByRole("heading", { name: "This one is finished" });
    expect(view.getByText(RECONCILIATION_CHANGED)).toBeTruthy();
    expect(view.getByText("You wrote: Every open check.")).toBeTruthy();
    expect(view.queryByLabelText("What did you check?")).toBeNull();
  });

  it("says that it was given up when a colleague changed the account", async () => {
    const view = await editing();
    answers.write = refused("not_found", "This isn’t here any more.", 404);
    answers.one = one({ state: "dropped", canReopen: false }, FINISHED);
    click(view, "Save statement");
    await view.findByText("This one was given up");
    expect(
      view.getByText(
        /^This reconciliation was given up, so this can’t be saved\./u,
      ),
    ).toBeTruthy();
    expect(view.getByLabelText("Closing balance")).toHaveProperty(
      "value",
      "1,234.56",
    );
  });

  it("never leaves the overview without a form, a message or a button", async () => {
    const view = show();
    fireEvent.click(
      await view.findByRole("button", { name: "Reconcile a statement" }),
    );
    type(view, "Last day of the statement", "2026-02-28");
    type(view, "Closing balance", "9,585.50");
    type(view, "The bank’s balance at the end of the day before", "10,500");
    answers.write = refused("account_not_linked", "Say first which one.", 422);
    answers.all = withPast([], { accountId: null, linkRevision: 2 });
    click(view, "Save statement");
    await view.findByText("Say first which one.");
    await view.findByText(/has no account of your books any more/u);
    expect(view.getByLabelText("Closing balance")).toHaveProperty(
      "value",
      "9,585.50",
    );
    click(view, "Close");
    expect(
      view.getByRole("button", { name: "Choose its account" }),
    ).toBeTruthy();
  });

  it("takes out of the choice what a colleague matched, and says so", async () => {
    const view = await matching();
    await tick(view, /February 5, 2026: Money in \$350\.50/u);
    await tick(view, /February 3, 2026: Money in \$100\.00/u);
    await tick(view, /February 3, 2026: Money in \$250\.50/u);
    answers.write = STALE;
    answers.one = one({ revision: 4 });

    answers.list = async (url) => {
      const list = url.searchParams.get("list");
      const every = url.searchParams.get("open") === null;
      const taken = { ...LINES[1], matchId: "taken" };

      return await json({
        state: "found",
        found:
          list === "books"
            ? {
                list,
                revision: 4,
                total: every ? 3 : 2,
                items: [LINES[0], ...(every ? [taken] : []), LINES[2]],
              }
            : { list, revision: 4, total: 3, items: ROWS },
      })(url);
    };

    click(view, "Match these");
    await view.findByText("Your choice changed");
    expect(
      view.getByText("1 of what you chose is matched already."),
    ).toBeTruthy();
    expect(
      view.getByText(/^Bank: 1 row, \$350\.50\. Books: 1 line, \$250\.50\.$/u),
    ).toBeTruthy();
    await tick(view, /January 25, 2026: Money out \$200\.00/u);
    expect(view.queryByText("Your choice changed")).toBeNull();
    expect(
      view.getByText(/^Bank: 1 row, \$350\.50\. Books: 2 lines, \$50\.50\.$/u),
    ).toBeTruthy();
  });

  it("saves over another account only after showing it", async () => {
    const view = show();
    fireEvent.click(
      await view.findByRole("button", { name: "Change its account" }),
    );
    await choose(view, "Account of your books", "None yet");
    type(view, "How do you know it’s this one?", "It was closed.");
    answers.all = withPast([], { accountId: OTHER_LEDGER, linkRevision: 2 });
    await reload();
    await view.findByText("In your books: 1010 Savings");
    click(view, "Save account");
    await waitFor(() => expect(sent).toHaveBeenCalledOnce());
    expect(lastSent().body).toMatchObject({ expectedRevision: 1 });
  });

  it("says in fitting words that a colleague changed the account first", async () => {
    const view = show();
    fireEvent.click(
      await view.findByRole("button", { name: "Change its account" }),
    );
    await choose(view, "Account of your books", "None yet");
    type(view, "How do you know it’s this one?", "It was closed.");
    answers.write = STALE;
    answers.all = withPast([], { accountId: OTHER_LEDGER, linkRevision: 2 });
    click(view, "Save account");
    await view.findByText(/Somebody else changed this account/u);
    expect(view.getByText("It’s now 1010 Savings.")).toBeTruthy();
    expect(view.queryByText(RECONCILIATION_CHANGED)).toBeNull();
    answers.write = json({
      outcome: "applied",
      bankAccountId: BANK,
      revision: 3,
    });
    click(view, "Save account");
    await view.findByText("The account was saved");
    expect(lastSent().body).toMatchObject({
      accountId: null,
      expectedRevision: 2,
    });
  });
});

describe("AL-3702: the amount to look for", () => {
  const amounts = () => askedLists("bank").map((query) => query.amountCents);

  it("shows what it filters by when the lists come back", async () => {
    const view = await matching();
    type(view, "Amount", "15");
    await waitFor(() => expect(amounts()).toContain("1500"));
    await openRow(view);
    await view.findByRole("heading", { name: "New entry" });
    click(view, "Cancel");
    expect(view.getByLabelText("Amount")).toHaveProperty("value", "15.00");
  });

  it("waits until the amount is typed, and keeps the lists while it is wrong", async () => {
    const view = await matching();
    await view.findByRole("checkbox", { name: /Money out \$15\.00/u });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    for (const text of ["3", "35", "350", "350.", "350.5", "350.50"]) {
      type(view, "Amount", text);
      act(() => {
        vi.advanceTimersByTime(300);
      });
    }

    act(() => {
      vi.advanceTimersByTime(100);
    });
    vi.useRealTimers();
    expect(view.queryByText(/Enter an amount such as/u)).toBeNull();
    await waitFor(() => expect(amounts()).toContain("35050"));
    expect(new Set(amounts())).toEqual(new Set([undefined, "35050"]));
    const before = askedLists("bank").length;
    type(view, "Amount", "350.x");
    expect(view.queryByText(/Enter an amount such as/u)).toBeNull();
    fireEvent.blur(view.getByLabelText("Amount"));
    expect(
      view.getByText(
        "Enter an amount such as 125.00. Until then the lists show $350.50.",
      ),
    ).toBeTruthy();
    expect(askedLists("bank")).toHaveLength(before);
  });

  it("finds money out, with or without a minus", async () => {
    const view = await matching();
    expect(view.getByText("Finds money in and money out.")).toBeTruthy();
    type(view, "Amount", "-15");
    fireEvent.blur(view.getByLabelText("Amount"));
    await waitFor(() => expect(amounts()).toContain("1500"));
  });
});

describe("AL-3702: many rows", () => {
  const manyRows = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      ...ROWS[0],
      observationId: `99999999-0000-4000-8000-${String(index).padStart(12, "0")}`,
      amountCents: 100 + index,
    }));

  const paged =
    (total: () => number, wait?: Promise<void>): Answer =>
    async (url) => {
      if (url.searchParams.get("list") !== "bank") {
        return await lists(url);
      }

      const offset = Number(url.searchParams.get("offset"));

      if (offset > 0) {
        await wait;
      }

      const items = manyRows(total()).slice(offset, offset + 50);

      return await json({
        state: "found",
        found: {
          list: "bank",
          revision: 3,
          total: items.length === 0 ? 0 : total(),
          items,
        },
      })(url);
    };

  const pages = (view: View) =>
    within(view.getByRole("group", { name: "Pages of From the bank" }));

  const later = (view: View) =>
    fireEvent.click(pages(view).getByRole("button", { name: "Later" }));

  it("keeps the page number with the rows it belongs to while the next page loads", async () => {
    const waiting = Promise.withResolvers<undefined>();
    answers.list = paged(() => 60, waiting.promise);
    const view = await matching();
    await view.findByText("1 to 50 of 60");
    later(view);
    expect(pages(view).getByText("1 to 50 of 60")).toBeTruthy();
    expect(pages(view).getByRole("button", { name: "Later" })).toHaveProperty(
      "ariaDisabled",
      "true",
    );
    later(view);
    waiting.resolve(undefined);
    await view.findByText("51 to 60 of 60");
    later(view);
    expect(askedLists("bank").map(({ offset }) => offset)).not.toContain("100");
  });

  it("goes one page back when the page became empty", async () => {
    let total = 101;
    answers.list = paged(() => total);
    const view = await matching();
    await view.findByText("1 to 50 of 101");
    later(view);
    await view.findByText("51 to 100 of 101");
    later(view);
    await view.findByText("101 to 101 of 101");
    total = 100;
    click(view, "Change the statement’s day or balance");
    click(view, "Save statement");
    await expect(view.findByText("51 to 100 of 100")).resolves.toBeTruthy();
  });

  it("shows what is chosen and takes one out, also when the filter hides it", async () => {
    const view = await matching();
    await tick(view, /February 5, 2026: Money in \$350\.50/u);
    await tick(view, /February 3, 2026: Money in \$100\.00/u);
    answers.list = async (url) =>
      await json({
        state: "found",
        found: {
          list: url.searchParams.get("list"),
          revision: 3,
          total: 0,
          items: [],
        },
      })(url);
    type(view, "From", "2026-02-20");
    await view.findByText("No bank row to show.");
    click(view, "Show what you chose");
    const bar = within(view.getByRole("group", { name: "What you chose" }));
    expect(bar.getByText(/Money in \$350\.50.*Deposit/u)).toBeTruthy();
    click(view, "Remove: February 5, 2026, Money in $350.50");
    expect(
      bar.getByText("Bank: 0 rows, $0.00. Books: 1 line, $100.00."),
    ).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("Hide what you chose"),
    );
    click(view, "Remove: February 3, 2026, Money in $100.00");
    expect(view.queryByRole("group", { name: "What you chose" })).toBeNull();
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe(
        "Match the bank with your books",
      ),
    );
  });

  it("gives the open items and the matches of a finished one their own pages", async () => {
    const [members = []] = MATCHES.map((match) => match.members);

    answers.held = async (url) => {
      const isFirst = url.searchParams.get("offset") === "0";

      return await json({
        state: "found",
        found: {
          ...HELD,
          openList: isFirst ? HELD.openList : [],
          matchesTotal: 60,
          matches: Array.from({ length: isFirst ? 50 : 10 }, () => members),
        },
      })(url);
    };

    answers.one = one({}, FINISHED);
    const view = await work("finish", "This one is finished");
    click(view, "Show what it said");
    const group = await view.findByRole("group", { name: "Pages of Matches" });
    expect(
      view.queryByRole("group", { name: /Pages of Not at the bank yet/u }),
    ).toBeNull();
    fireEvent.click(within(group).getByRole("button", { name: "Later" }));
    await within(group).findByText("51 to 60 of 60");
    expect(view.getByText(/Payment not cashed yet, .*Check 502/u)).toBeTruthy();
  });
});

describe("AL-3702: the reconciliation page by keyboard and screen reader", () => {
  it("moves the focus to the heading after Clear", async () => {
    const view = await matching();
    await tick(view, /February 5, 2026: Money in \$350\.50/u);
    click(view, "Clear");
    expect(document.activeElement?.textContent).toBe(
      "Match the bank with your books",
    );
  });

  it.each([
    ["loads", () => Promise.withResolvers<Response>().promise],
    ["can’t load", json({ error: "No" }, { status: 500 })],
  ] satisfies [string, Answer][])(
    "leads back from the entry form while it %s",
    async (_, answer) => {
      answers.chart = answer;
      const view = await matching();
      await openRow(view);
      const back = view.getByRole("button", { name: "Back to matching" });
      expect(document.activeElement).toBe(back);
      fireEvent.click(back);
      await view.findByRole("button", { name: ENTER });
    },
  );
});

describe("AL-3702: changed bank evidence of an earlier statement", () => {
  const gone = {
    observationId: DEPOSIT,
    change: "gone" as const,
    date: "2026-02-05",
    amountCents: 35_050,
    description: "Deposit",
  };

  const here = { reconciliationId: WORK };

  it("says which later one must be reopened first", async () => {
    answers.one = one({ evidenceChanges: [gone], canReopen: false }, FINISHED);
    answers.all = withPast([
      past(1, "2026-02-28", { ...here, evidenceChanged: true }),
      past(2, "2026-03-31"),
    ]);
    const view = await work("finish", "This one is finished");
    await view.findByText(/First reopen the later one, to March 31, 2026\./u);
    expect(view.queryByText(/Reopen it to put it right/u)).toBeNull();
  });

  it("says how a hard-closed month is reopened, beside the reopening and in the refusal", async () => {
    answers.one = one({ canReopen: false }, FINISHED);
    const view = await work("finish", "This one is finished");
    expect(
      view.getByText(
        "Only the last finished one can be reopened. If a month it covers is hard closed, reopen that month first under “Periods”, then this reconciliation.",
      ),
    ).toBeTruthy();
    expect(RECONCILIATION_REFUSED.period_hard_closed).toBe(
      "A month it covers is hard closed. Reopen that month first under “Periods”, then this reconciliation.",
    );
  });

  it("says on the later one that it doesn’t count either", async () => {
    answers.one = one(
      {
        number: 2,
        earlierChangedTo: "2026-02-28",
        earlierChangedState: "finished",
      },
      FINISHED,
    );
    const view = await work("finish", "This one is finished");
    await view.findByText("An earlier one changed");
    expect(
      view.getByText(/The one to February 28, 2026 .*this one doesn’t either/u),
    ).toBeTruthy();
  });

  const LATER = "eeeeeeee-0000-4000-8000-000000000019";

  const FINISHING = "Until then you can’t finish this one.";

  const CHANGED =
    "The one to February 28, 2026 doesn’t count as reconciled, because its bank evidence changed. Put it right first: reopen the finished ones, the last one first, back to that one.";

  const TAKE_APART =
    "The one to February 28, 2026 isn’t finished, and one of its matches lost a bank row. Put it right first: open that one and take the match apart under “What’s matched”.";

  const NOT_OFFERED =
    "Asym also doesn’t offer to enter a row here, because its entry may already be in your books,";

  const lostBy = (
    state: "finished" | "working",
    endDate = "2026-02-28",
    reconciliationId = LATER,
  ) => ({ matchToTakeApart: { reconciliationId, endDate, state } });

  const ownBroken = { figures: { ...FIGURES, matchesBroken: 1 } };

  it.each<
    [string, Partial<Reconciliation>, { titles: string[]; words: string[] }]
  >([
    [
      "while a finished earlier one holds a match that lost its bank row",
      {
        earlierChangedTo: "2026-02-28",
        earlierChangedState: "finished",
        ...lostBy("finished"),
      },
      {
        titles: ["An earlier one changed"],
        words: [
          `${CHANGED} ${FINISHING} ${NOT_OFFERED} matched in the earlier one.`,
        ],
      },
    ],
    [
      "while an unfinished earlier one does",
      {
        earlierChangedTo: "2026-02-28",
        earlierChangedState: "working",
        ...lostBy("working"),
      },
      {
        titles: ["An earlier one changed"],
        words: [`${TAKE_APART} ${FINISHING} ${NOT_OFFERED} in that match.`],
      },
    ],
    [
      "while a later unfinished one does",
      lostBy("working", "2026-04-30"),
      {
        titles: ["A match lost its bank row"],
        words: [
          "It is in the one to April 30, 2026. Open that one and take the match apart under “What’s matched”. Until then Asym doesn’t offer to enter a row here, because its entry may already be in your books, in that match.",
        ],
      },
    ],
    [
      "while a finished one after the first one that changed does",
      {
        earlierChangedTo: "2026-02-28",
        earlierChangedState: "finished",
        ...lostBy("finished", "2026-03-15"),
      },
      {
        titles: ["An earlier one changed", "A match lost its bank row"],
        words: [
          `${CHANGED} ${FINISHING}`,
          "It is in the one to March 15, 2026. Reopen the finished ones, the last one first, back to that one. Then take the match apart under “What’s matched”. Until then Asym doesn’t offer to enter a row here, because its entry may already be in your books, in that match.",
        ],
      },
    ],
    [
      "while one of its own matches does",
      { ...ownBroken, ...lostBy("working", "2026-03-31", WORK) },
      {
        titles: ["The bank evidence changed"],
        words: [
          "1 match holds a bank row that no longer counts. Take it apart under “What’s matched”. Until then Asym doesn’t offer to enter a row, because its entry may be in that match.",
        ],
      },
    ],
    [
      "while several of its own do, and one of an earlier one",
      {
        figures: { ...FIGURES, matchesBroken: 2 },
        earlierChangedTo: "2026-02-28",
        earlierChangedState: "working",
        ...lostBy("working"),
      },
      {
        titles: ["An earlier one changed", "The bank evidence changed"],
        words: [
          `${TAKE_APART} ${FINISHING} ${NOT_OFFERED} in that match.`,
          "2 matches hold a bank row that no longer counts. Take them apart under “What’s matched”. Until then Asym doesn’t offer to enter a row, because its entry may be in one of them.",
        ],
      },
    ],
  ])(
    "offers no entry from a row on the one being worked on %s",
    async (_, extra, { titles, words }) => {
      answers.one = one({ number: 2, ...extra });
      const view = await matching();
      await view.findByRole("checkbox", {
        name: /February 5, 2026: Money in \$350\.50/u,
      });
      expect(view.queryAllByRole("button", { name: ENTER })).toHaveLength(0);
      expect(
        view
          .getAllByRole("note")
          .map((note) =>
            titles.find((title) => note.textContent.startsWith(title)),
          ),
      ).toEqual(titles);

      for (const said of words) {
        expect(view.getByText(said)).toBeTruthy();
      }
    },
  );

  it.each<[string, Partial<Reconciliation>, string[]]>([
    ["when nothing changed", {}, []],
    [
      "when an earlier one only got a row more, which hides no line",
      { earlierChangedTo: "2026-02-28", earlierChangedState: "finished" },
      [`An earlier one changed${CHANGED} ${FINISHING}`],
    ],
  ])("offers the entry from a row %s", async (_, extra, notes) => {
    answers.one = one({ number: 2, ...extra });
    const view = await matching();
    await view.findByRole("button", { name: ENTER });
    expect(
      view.queryAllByRole("note").map(({ textContent }) => textContent),
    ).toEqual(notes);
  });

  it("keeps an entry that is being written when such a match is found meanwhile", async () => {
    const view = await matching();
    await openRow(view);
    await view.findByRole("heading", { name: "New entry" });
    answers.one = one({ ...lostBy("working", "2026-04-30") });
    await reload();
    await view.findByText("A match lost its bank row");
    expect(view.getByRole("heading", { name: "New entry" })).toBeTruthy();
  });

  it.each<
    [string, Partial<(typeof ROWS)[number]>, Partial<Reconciliation>, 0 | 1]
  >([
    ["with its day", { lineAfter: "2026-03-02" }, {}, 1],
    ["not where there is none", { lineAfter: null }, {}, 0],
    [
      "not where no entry is offered",
      { lineAfter: "2026-03-02" },
      lostBy("working", "2026-04-30"),
      0,
    ],
  ])(
    "names a line of the same amount just after the statement at the button, %s",
    async (_, extra, reading, times) => {
      answers.one = one(reading);
      answers.list = async (url) => {
        const isBank = url.searchParams.get("list") === "bank";

        const items = isBank
          ? ROWS.slice(1, 2).map((row) => ({ ...row, ...extra }))
          : [];

        return await json({
          state: "found",
          found: {
            list: isBank ? "bank" : "books",
            revision: 3,
            total: items.length,
            items,
          },
        })(url);
      };

      const view = await matching();
      await view.findByRole("checkbox", { name: /February 27, 2026/u });
      expect(
        view.queryAllByText(
          "Your books have a line of the same amount on March 2, 2026. If it is this payment, reverse that entry. If it was already corrected, correct its last correction back to nothing instead. Then enter it here with the bank’s day.",
        ),
      ).toHaveLength(times);
      expect(view.queryAllByRole("button", { name: ENTER })).toHaveLength(
        "matchToTakeApart" in reading ? 0 : 1,
      );
    },
  );

  it("says why the one being worked on can’t be finished yet", async () => {
    answers.one = one({
      number: 2,
      earlierChangedTo: "2026-02-28",
      earlierChangedState: "working",
      figures: {
        ...FIGURES,
        refusals: ["earlier_changed", "earlier_not_finished", "rows_open"],
      },
    });
    const view = await work("finish", "Finish this reconciliation");
    expect(
      view.getByText(
        "The bank evidence of an earlier reconciliation changed. Put that one right first.",
      ),
    ).toBeTruthy();
    expect(view.getByText(RECONCILIATION_REFUSED.rows_open)).toBeTruthy();
    expect(
      view.queryByText(RECONCILIATION_REFUSED.earlier_not_finished),
    ).toBeNull();
    expect(
      view.queryByRole("button", { name: "Finish reconciliation" }),
    ).toBeNull();
  });

  it("says in the list that an earlier one changed, not that the unfinished one stopped counting", async () => {
    answers.all = withPast([
      past(1, "2026-02-28", { evidenceChanged: true }),
      past(2, "2026-03-31", {
        state: "working",
        earlierChangedTo: "2026-02-28",
      }),
    ]);
    const view = show();
    await view.findByText("In your books: 1000 Bank account");
    const [second] = view.getAllByRole("listitem");
    expect(second?.textContent).toContain("First put an earlier one right");
    expect(second?.textContent).not.toContain("Doesn’t count");
  });

  it("says it in the list of the bank account", async () => {
    answers.all = withPast([
      past(1, "2026-02-28", { evidenceChanged: true }),
      past(2, "2026-03-31", { earlierChangedTo: "2026-02-28" }),
    ]);
    const view = show();
    await view.findByText("In your books: 1000 Bank account");
    const [second, first] = view.getAllByRole("listitem");
    expect(first?.textContent).toContain("The bank evidence changed");
    expect(second?.textContent).toContain(
      "Doesn’t count: an earlier one changed",
    );
  });
});

describe("AL-3702: an entry with several lines on the account", () => {
  const NOTE =
    "One of 2 open lines of the same entry. If they are one row at the bank, tick them together.";

  it.each([
    ["with two open lines", { openInEntry: 2 }, 1],
    ["with one open line", { openInEntry: 1 }, 0],
    ["for a line that is matched", { openInEntry: 2, matchId: WORK }, 0],
    ["for one matched later", { openInEntry: 2, isMatchedLater: true }, 0],
  ])("says who puts them together, %s", async (_, extra, times) => {
    answers.list = async (url) => {
      const isBank = url.searchParams.get("list") === "bank";

      const items = isBank
        ? []
        : LINES.filter(({ entryId }) => entryId !== null)
            .slice(0, 1)
            .map((line) => ({ ...line, ...extra }));

      return await json({
        state: "found",
        found: {
          list: isBank ? "bank" : "books",
          revision: 3,
          total: items.length,
          items,
        },
      })(url);
    };

    const view = await matching();
    await view.findByText(/February 3, 2026: Money in \$100\.00/u);
    expect(view.queryAllByText(/open lines of the same entry/u)).toHaveLength(
      times,
    );
    expect(view.queryAllByText(NOTE)).toHaveLength(times);
  });
});

describe("AL-3702: matches that no longer count", () => {
  const BROKEN = ["a", "b"].map(
    (kind) => `${kind.repeat(8)}-0000-4000-8000-000000000001`,
  );

  const holding = (total: number, extra: Partial<Reconciliation> = {}) =>
    one({
      brokenMatches: BROKEN.slice(0, total),
      figures: { ...FIGURES, matchesBroken: total },
      ...extra,
    });

  it("takes them all apart in one act", async () => {
    answers.one = holding(2);
    const view = await work("matches", "What’s matched");
    click(view, "Take apart all 2 that no longer count");
    await view.findByText("The matches were taken apart");
    expect(sent).toHaveBeenCalledOnce();
    expect(lastSent()).toMatchObject({
      path: "matches",
      body: { matches: [], undo: BROKEN, expectedRevision: 3 },
    });
  });

  it("says when it takes apart only the first ones", async () => {
    answers.one = holding(3);
    const view = await work("matches", "What’s matched");
    expect(
      view.getByRole("button", {
        name: "Take apart the first 2 that no longer count",
      }),
    ).toBeTruthy();
  });

  it.each([
    ["who may only look", { mayWork: false }],
    ["none", { brokenMatches: [] }],
  ])("offers nothing of that for %s", async (_, extra) => {
    answers.one = holding(1, extra);
    const view = await work("matches", "What’s matched");
    expect(view.queryByRole("button", { name: /no longer count/u })).toBeNull();
  });
});

describe("AL-3702: a reconciliation that was given up", () => {
  it("stands after the others, and doesn’t keep the account from starting again", async () => {
    answers.all = withPast([
      past(2, "2026-03-31", { state: "dropped" }),
      past(1, "2026-02-28", { state: "working" }),
    ]);
    const view = show();
    await view.findByText("In your books: 1000 Bank account");

    const [first, second] = view.getAllByRole("listitem");
    expect(first?.textContent).toContain("To February 28, 2026In progress");
    expect(second?.textContent).toContain(
      "To March 31, 2026Given upDoesn’t count: its account in your books was changed",
    );
    expect(
      view.getByRole("link", {
        name: "Open the reconciliation to March 31, 2026",
      }),
    ).toBeTruthy();
  });

  it("lets the first statement begin again", async () => {
    answers.all = withPast([past(1, "2026-02-28", { state: "dropped" })]);
    const view = show();
    fireEvent.click(
      await view.findByRole("button", { name: "Reconcile a statement" }),
    );
    expect(
      view.getByLabelText("The bank’s balance at the end of the day before"),
    ).toBeTruthy();
  });

  it("shows only what happened to it and what it said", async () => {
    answers.one = one(
      {
        state: "dropped",
        canReopen: false,
        figures: { ...FINISHED.figures, matchesBroken: 1 },
      },
      FINISHED,
    );
    const view = show(`?reconciliation=${WORK}`);
    await view.findByText("This one was given up");
    expect(view.getByText("Given up")).toBeTruthy();
    expect(view.queryByRole("navigation")).toBeNull();
    expect(
      view.getAllByRole("button").map(({ textContent }) => textContent),
    ).toEqual(["Show what it said"]);
    click(view, "Show what it said");
    await view.findByText(/As it was when it was finished/u);
  });
});

describe("AL-3702: an organization that asks for two people", () => {
  it.each([
    ["for everything", { twoPeople: true, twoPeopleOverCents: 100 }],
    ["above an amount", { twoPeopleOverCents: 500_000 }],
  ])("says so %s before anybody starts", async (name, extra) => {
    answers.all = all(extra);

    const view = show();
    await view.findByRole("button", { name: "Reconcile a statement" });

    const above = view.queryByText(/two people above \$5,000\.00\./u);

    const always = view.queryByText(
      RECONCILIATION_REFUSED.second_person_needed,
    );

    expect([Boolean(always), Boolean(above)]).toEqual(
      name === "for everything" ? [true, false] : [false, true],
    );
  });

  it("says so at the top of the one that is above it", async () => {
    answers.one = one({
      figures: { ...FIGURES, refusals: ["second_person_needed", "rows_open"] },
    });
    const view = await matching();
    expect(view.getByText("One person can’t finish this")).toBeTruthy();
  });
});
