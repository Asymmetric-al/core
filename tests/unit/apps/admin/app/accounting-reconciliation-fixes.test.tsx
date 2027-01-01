// @vitest-environment jsdom
import { fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { RECONCILIATION_CHANGED } from "../../../../../packages/api/src/admin/accounting/reconciliation-answer";
import {
  ALL,
  BANK,
  FEE,
  FIGURES,
  FINISHED,
  GIFT,
  LINES,
  OTHER_LEDGER,
  RENT,
  RENT_ENTRY,
  ROWS,
  WORK,
} from "./accounting-reconciliation-fixture";
import {
  answers,
  choose,
  click,
  commands,
  endPage,
  finish,
  goTo,
  json,
  lastSent,
  lost,
  matching,
  one,
  openRow,
  proposal,
  refused,
  reload,
  saved,
  sent,
  show,
  startPage,
  tick,
  type,
  withPast,
  work,
} from "./accounting-reconciliation-harness";
import type { View } from "./accounting-reconciliation-harness";

beforeEach(startPage);

afterEach(endPage);

const STALE = refused("stale", RECONCILIATION_CHANGED);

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

  const CHECKED_AGAIN = "I checked this reconciliation again.";

  const CHANGED_MEANWHILE =
    /^This reconciliation changed while you were writing/u;

  const writing = async (
    step: "finish" | "reopen",
    from: Parameters<typeof one>,
  ) => {
    const isFinishing = step === "finish";
    answers.one = one(...from);

    const view = await work(
      "finish",
      isFinishing ? "Finish this reconciliation" : "This one is finished",
    );

    const button = isFinishing ? "Finish reconciliation" : "Reopen";

    const why = isFinishing
      ? "What did you check?"
      : "Why are you reopening it?";

    click(view, button);
    type(view, why, "Every open check.");
    expect(view.queryByText(CHANGED_MEANWHILE)).toBeNull();

    return { view, button, why };
  };

  it.each([
    [
      "finish",
      "a colleague’s change",
      [{ figures: FINISHED.figures }],
      [{ revision: 4, figures: FINISHED.figures }],
      4,
    ],
    [
      "finish",
      "an entry that came into the books",
      [{ figures: FINISHED.figures }],
      [{ figures: { ...FINISHED.figures, linesOpen: 2, bookCents: 1 } }],
      3,
    ],
    [
      "reopen",
      "a colleague who put it right and finished it again",
      [{}, FINISHED],
      [{ revision: 7 }, FINISHED],
      7,
    ],
  ] as const)(
    "asks again before a %s after %s came in unseen",
    async (step, _, before, after, expectedRevision) => {
      const { view, button, why } = await writing(step, [...before]);
      answers.one = one(...after);
      await reload();
      await view.findByText(CHANGED_MEANWHILE);
      click(view, button);
      await view.findByText("This can’t be saved yet");
      expect(sent).not.toHaveBeenCalled();
      expect(view.getByLabelText(why)).toHaveProperty(
        "value",
        "Every open check.",
      );
      fireEvent.click(view.getByRole("checkbox", { name: CHECKED_AGAIN }));
      click(view, button);
      await waitFor(() => {
        expect(sent).toHaveBeenCalledOnce();
      });
      expect(lastSent().body).toMatchObject({
        action: step,
        reason: "Every open check.",
        expectedRevision,
      });
    },
  );

  it.each([
    ["finish", [{ figures: FINISHED.figures }]],
    ["reopen", [{}, FINISHED]],
  ] as const)(
    "asks nothing more before a %s when a reload brings the same",
    async (step, from) => {
      const { view, button } = await writing(step, [...from]);
      await reload();
      expect(view.queryByRole("checkbox", { name: CHECKED_AGAIN })).toBeNull();
      click(view, button);
      await waitFor(() => {
        expect(sent).toHaveBeenCalledOnce();
      });
    },
  );

  it("starts clean after Cancel", async () => {
    const { view, button } = await writing("finish", [
      { figures: FINISHED.figures },
    ]);

    answers.one = one({ revision: 4, figures: FINISHED.figures });
    await reload();
    await view.findByText(CHANGED_MEANWHILE);
    click(view, "Cancel");
    click(view, button);
    expect(view.queryByText(CHANGED_MEANWHILE)).toBeNull();
    expect(view.queryByRole("checkbox", { name: CHECKED_AGAIN })).toBeNull();
  });

  it("offers no second try of a finish before the new figures are checked", async () => {
    const { view, button } = await writing("finish", [
      { figures: FINISHED.figures },
    ]);

    const again = () => view.getByRole("button", { name: "Try again" });
    answers.write = lost;
    click(view, button);
    await view.findByText("Finishing isn’t confirmed");
    again().focus();
    answers.one = one({
      figures: { ...FINISHED.figures, linesOpen: 2, bookCents: 1 },
    });
    await reload();
    await view.findByText(CHANGED_MEANWHILE);
    expect(again().getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(again());
    fireEvent.click(again());
    click(view, button);
    await view.findByText("This can’t be saved yet");
    expect(sent).toHaveBeenCalledOnce();
    answers.write = saved;
    fireEvent.click(view.getByRole("checkbox", { name: CHECKED_AGAIN }));
    expect(again().getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(again());
    await view.findByText("The reconciliation is finished");
    expect(sent.mock.calls[1]).toEqual(sent.mock.calls[0]);
  });

  it("asks for every change when a colleague finishes and reopens it meanwhile", async () => {
    const { view, button, why } = await writing("finish", [
      { figures: FINISHED.figures },
    ]);

    const changesTo = async (...next: Parameters<typeof one>) => {
      answers.one = one(...next);
      await reload();
    };

    const box = () =>
      view.findByRole<HTMLInputElement>("checkbox", { name: CHECKED_AGAIN });

    await changesTo({ revision: 4, figures: FINISHED.figures });
    fireEvent.click(await box());
    await changesTo({ revision: 5 }, FINISHED);
    await view.findByText("This one is finished");
    await changesTo({ revision: 6, figures: FINISHED.figures });
    await view.findByText("Finish this reconciliation");
    expect((await box()).getAttribute("aria-checked")).toBe("false");
    await changesTo({ revision: 7, figures: FINISHED.figures });
    expect((await box()).getAttribute("aria-checked")).toBe("false");
    type(view, why, "Every open check.");
    click(view, button);
    await view.findByText("This can’t be saved yet");
    expect(sent).not.toHaveBeenCalled();
    fireEvent.click(await box());
    click(view, button);
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    expect(lastSent().body).toMatchObject({ expectedRevision: 7 });
  });

  it("opens the reopening clean when a colleague finished it meanwhile", async () => {
    const { view } = await writing("finish", [{ figures: FINISHED.figures }]);
    answers.one = one({ revision: 4 }, FINISHED);
    await reload();
    await view.findByText("This one is finished");
    click(view, "Reopen");
    type(view, "Why are you reopening it?", "One check is missing.");
    expect(view.queryByText(CHANGED_MEANWHILE)).toBeNull();
    expect(view.queryByRole("checkbox", { name: CHECKED_AGAIN })).toBeNull();
    click(view, "Reopen");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    expect(lastSent().body).toMatchObject({
      action: "reopen",
      expectedRevision: 4,
    });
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
