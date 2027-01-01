// @vitest-environment jsdom
import { act, fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RECONCILIATION_REFUSED } from "../../../../../packages/api/src/admin/accounting/reconciliation-answer";
import type {
  Reconciliation,
  Reconciliations,
} from "../../../../../packages/api/src/admin/accounting/reconciliation-answer";
import {
  DEPOSIT,
  FIGURES,
  FINISHED,
  HELD,
  LINES,
  MATCHES,
  ROWS,
  WORK,
} from "./accounting-reconciliation-fixture";
import {
  ENTER,
  ROUTE,
  all,
  answers,
  asked,
  click,
  endPage,
  json,
  lastSent,
  lists,
  matching,
  one,
  openRow,
  reload,
  sent,
  show,
  startPage,
  tick,
  type,
  withPast,
  work,
} from "./accounting-reconciliation-harness";
import type { Answer, View } from "./accounting-reconciliation-harness";

beforeEach(startPage);

afterEach(endPage);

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
