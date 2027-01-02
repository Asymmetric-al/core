// @vitest-environment jsdom
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  centsOf,
  inDollars,
  plainAmount,
  rateOf,
} from "../../../../../apps/admin/app/(app)/accounting/amounts";
import { BookCheckSection } from "../../../../../apps/admin/app/(app)/accounting/book-check";
import { CLOSE_WORDS } from "../../../../../apps/admin/app/(app)/accounting/close-words";
import { SECTIONS } from "../../../../../apps/admin/app/(app)/accounting/section-ids";
import { StartedBooks } from "../../../../../apps/admin/app/(app)/accounting/started-books";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  CHART_CHANGED,
  CHART_REFUSED,
} from "../../../../../packages/api/src/admin/accounting/chart-answer";
import type {
  Account,
  AccountingChart,
  Designation,
} from "../../../../../packages/api/src/admin/accounting/chart-answer";
import { CHECKED_BOOKS, HELD_BOOKS } from "./accounting-book-check-fixture";
import { ACCOUNTS, ENTITY, NO_BOOKS } from "./accounting-chart-fixture";

const URL = "/api/admin/accounting/chart";

const EARLIER = "Your earlier version was saved. Check what it says now.";

const SECOND_BANK: Account = {
  accountId: "cccccccc-0000-4000-8000-000000000000",
  accountRole: "bank",
  number: "1010",
  name: "Field bank",
  revision: 3,
  retiredAt: null,
  kindIsFixed: false,
  fixedByBankAccount: null,
};

const RESERVE: Designation = {
  designationId: "dddddddd-0000-4000-8000-000000000000",
  revision: 1,
  name: "Building reserve",
  amountCents: 500_000,
  decidedBy: "The board",
  decidedOn: "2026-03-01",
  reason: "Minutes of March 1.",
  recordedAt: "2026-03-02T10:00:00Z",
  recordedByName: "Ada Finance",
};

const started: AccountingChart = {
  ...NO_BOOKS,
  state: "native",
  accounts: [...ACCOUNTS, SECOND_BANK],
  designations: [RESERVE],
  designatedCents: "500000",
  funds: [
    {
      fundId: "eeeeeeee-0000-4000-8000-000000000000",
      name: "Clean water",
      restrictionClass: "purpose_restricted",
      isActive: true,
      holdsAddedFees: false,
    },
    {
      fundId: "eeeeeeee-0000-4000-8000-000000000001",
      name: "Where most needed",
      restrictionClass: "unrestricted",
      isActive: false,
      holdsAddedFees: false,
    },
  ],
  policy: { confirmed: true, notDecided: [] },
};

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const found = (chart: Partial<AccountingChart> = {}) =>
  json({ state: "found", chart: { ...started, ...chart } });

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const stale = json({ code: "stale", error: CHART_CHANGED }, { status: 409 });

const applied: Answer = json({
  outcome: "applied",
  legalEntityId: ENTITY,
  accountId: SECOND_BANK.accountId,
  designationId: RESERVE.designationId,
  revision: 2,
});

const noPeriods = json({
  state: "found",
  periods: {
    legalEntityId: ENTITY,
    state: "native",
    today: "2026-12-24",
    revision: 0,
    twoPeople: false,
    mayOpenFully: false,
    periods: [],
  },
});

const noReleases = json({
  state: "found",
  list: { legalEntityId: ENTITY, releases: [], nextBefore: null },
});

const noRefunds = json({
  state: "found",
  review: {
    legalEntityId: ENTITY,
    openingDate: "2026-10-01",
    inTheOpening: 0,
    limit: 100,
    stoppedBy: null,
    nextAfter: null,
    mayRelease: true,
    mayChoose: true,
    months: [],
    periodStart: null,
    periodState: null,
    policyVersion: null,
    correctionVersion: null,
    mappingVersion: null,
    blocks: [],
    refunds: [],
    recorded: [],
    shortfalls: [],
    reviewSha256: null,
  },
});

const noCosts = json({
  state: "found",
  review: {
    legalEntityId: ENTITY,
    openingDate: "2026-10-01",
    inTheOpening: 0,
    inOtherCurrency: 0,
    evidence: { accounts: 0, knownUntil: null },
    limit: 100,
    stoppedBy: null,
    nextAfter: null,
    mayRelease: true,
    mayChoose: true,
    months: [],
    monthStart: null,
    periodStart: null,
    periodState: null,
    decision: null,
    policyVersion: null,
    correctionVersion: null,
    blocks: [],
    costs: [],
    recorded: [],
    reviewSha256: null,
  },
});

const noPayouts = json({
  state: "found",
  review: {
    legalEntityId: ENTITY,
    openingDate: "2026-10-01",
    inTheOpening: 0,
    inOtherCurrency: 0,
    evidence: { accounts: 0, knownUntil: null },
    limit: 100,
    stoppedBy: null,
    nextAfter: null,
    mayRelease: true,
    mayChoose: true,
    months: [],
    monthStart: null,
    periodStart: null,
    periodState: null,
    decision: null,
    policyVersion: null,
    correctionVersion: null,
    blocks: [],
    payouts: [],
    recorded: [],
    reviewSha256: null,
  },
});

const noDestinations = json({
  state: "found",
  found: {
    legalEntityId: ENTITY,
    mayChange: true,
    destinations: [],
    bankAccounts: [],
  },
});

const NOTHING_THERE = {
  books: 0,
  processor: null,
  explained: [],
  unexplained: null,
};

const noMoneyThere = json({
  state: "found",
  found: {
    legalEntityId: ENTITY,
    accounts: 0,
    knownUntil: null,
    funds: [],
    there: NOTHING_THERE,
    onItsWay: NOTHING_THERE,
  },
});

const nothingPosted = json({
  state: "nothing_posted",
  openingDate: "2026-10-01",
});

const noEntries = json({
  state: "found",
  entries: {
    legalEntityId: ENTITY,
    state: "native",
    today: "2026-12-24",
    activityLocation: "not_decided",
    rolesByHand: [],
    entries: [],
    more: false,
  },
});

const checked = json({ state: "found", check: CHECKED_BOOKS });

const noLoans = json({
  state: "found",
  legalEntityId: ENTITY,
  openingEntryId: null,
  unpaired: [],
  suggestions: [],
  loans: [],
});

const noRestrictions = json({
  state: "found",
  restrictions: {
    legalEntityId: ENTITY,
    state: "native",
    today: "2026-12-24",
    earlierExpense: "not_decided",
    dueCount: 0,
    dueCents: 0,
    setAsideCount: 0,
    restrictions: [],
    more: false,
    beyondEvidenceCount: 0,
    beyondEvidence: [],
    setAside: [],
  },
});

const noMoneyToSettle = json({
  state: "found",
  found: {
    legalEntityId: ENTITY,
    canSettle: true,
    decide: { count: 0, waiting: 0, rows: [] },
    open: { count: 0, rows: [] },
    settled: { count: 0, toTakeBack: 0, rows: [] },
    heldBack: [],
  },
});

const noTerms = json({
  state: "found",
  terms: {
    legalEntityId: ENTITY,
    waitingSince: null,
    sets: [],
    otherWaiting: [],
  },
});

const besideTheChart = (url: string) => {
  if (url.includes("/accounting/restrictions")) {
    return noRestrictions;
  }

  if (url.includes("/accounting/settle-money")) {
    return noMoneyToSettle;
  }

  if (url.endsWith("/accounting/terms")) {
    return noTerms;
  }

  if (url.endsWith("/periods")) {
    return noPeriods;
  }

  if (url.includes("/accounting/entries")) {
    return noEntries;
  }

  if (url.includes("/accounting/fund-transfers")) {
    return noLoans;
  }

  if (url.includes("/releases/refunds/review")) {
    return noRefunds;
  }

  if (url.includes("/releases/costs/review")) {
    return noCosts;
  }

  if (url.includes("/releases/payouts/review")) {
    return noPayouts;
  }

  if (url.includes("/payout-destinations")) {
    return noDestinations;
  }

  if (url.includes("/processor-money")) {
    return noMoneyThere;
  }

  if (url.includes("/releases/review")) {
    return nothingPosted;
  }

  if (url.endsWith("/book-check")) {
    return answers.check;
  }

  return url.includes("/releases") ? noReleases : null;
};

const answers = { check: checked, chart: found(), write: applied };

const sentSchema = z.looseObject({ commandId: z.uuid() });

const sent = vi.fn<(route: string, body: z.infer<typeof sentSchema>) => void>();

let client: QueryClient;

configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => {
  answers.check = checked;
  answers.chart = found();
  answers.write = applied;
  sent.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (init?.method !== "POST" || url.endsWith("/review")) {
      return (besideTheChart(url) ?? answers.chart)();
    }

    sent(url, sentSchema.parse(JSON.parse(z.string().parse(init.body))));

    return answers.write();
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

async function show(canManage = true) {
  const view = render(
    <QueryClientProvider client={client}>
      <StartedBooks canManage={canManage} canDecide />
    </QueryClientProvider>,
  );

  await view.findByRole("heading", { name: "Chart of accounts" });

  return view;
}

type View = Awaited<ReturnType<typeof show>>;

const click = (view: View, name: string) =>
  fireEvent.click(view.getByRole("button", { name }));

const type = (view: View, label: string, value: string) =>
  fireEvent.change(view.getByLabelText(label), { target: { value } });

const focused = (name: string) =>
  waitFor(() => {
    expect(document.activeElement?.textContent).toBe(name);
  });

const reread = () =>
  act(() => client.invalidateQueries({ queryKey: ["admin", "accounting"] }));

const commandIds = () => sent.mock.calls.map(([, body]) => body.commandId);

const changing = async () => {
  const view = await show();
  click(view, "Change Field bank");
  type(view, "Name", "Kenya bank");
  type(view, "Why does it change?", "It was renamed.");

  return view;
};

describe("AL-3702: the accounts of books kept in Asym", () => {
  it("has a heading for every Go to section in the close", async () => {
    answers.check = json({ state: "found", check: HELD_BOOKS });

    const view = render(
      <QueryClientProvider client={client}>
        <BookCheckSection />
        <StartedBooks canManage canDecide />
      </QueryClientProvider>,
    );

    await view.findByRole("heading", { name: "Check these books" });
    await view.findByRole("heading", { name: "Chart of accounts" });
    const headings = view.getAllByRole("heading").map(({ id }) => id);

    const targets = Object.values(CLOSE_WORDS).flatMap(({ place }) =>
      place?.section ? [SECTIONS[place.section]] : [],
    );

    expect(headings).toEqual(expect.arrayContaining(targets));
  });

  it("keeps the earlier checks readable at the end of the books", async () => {
    const view = await show();
    await view.findByText("Earlier checks of these books");
    expect(view.container.textContent).toContain("Why: All agrees.");
  });

  it("lists every account under its class, by number, name and use", async () => {
    const view = await show();
    const assets = within(view.getByRole("list", { name: "Assets" }));

    expect(
      assets.getAllByRole("listitem").map(({ textContent }) => textContent),
    ).toEqual([
      expect.stringContaining("1000Bank account"),
      expect.stringContaining("1010Field bankFor: Bank account"),
    ]);
    expect(view.container.textContent).not.toMatch(
      /account_role|contribution_income|quickbooks|xero|qbo/iu,
    );
  });

  it("offers to retire an account only while another one has the same use", async () => {
    const view = await show();
    expect(
      view.getByRole("button", { name: "Retire Field bank" }),
    ).toBeTruthy();
    expect(
      view.queryByRole("button", { name: "Retire Bills to pay" }),
    ).toBeNull();
  });

  it("sends a change with the revision that was shown, then moves focus to the heading", async () => {
    const view = await changing();
    answers.chart = found({
      accounts: [
        ...ACCOUNTS,
        { ...SECOND_BANK, name: "Kenya bank", revision: 4 },
      ],
    });
    click(view, "Save account");
    await view.findByText("Kenya bank");
    expect(sent.mock.calls).toEqual([
      [
        `${URL}/accounts`,
        {
          action: "change",
          legalEntityId: ENTITY,
          accountId: SECOND_BANK.accountId,
          expectedRevision: 3,
          accountRole: "bank",
          number: "1010",
          name: "Kenya bank",
          reason: "It was renamed.",
          commandId: commandIds()[0],
        },
      ],
    ]);
    await focused("Chart of accounts");
  });

  it("sends nothing without a reason or with a number that is taken, and focuses the summary once", async () => {
    const view = await show();
    click(view, "Change Field bank");
    type(view, "Number", "1000");
    click(view, "Save account");
    await waitFor(() => {
      expect(document.activeElement?.getAttribute("role")).toBe("alert");
    });
    expect(
      view.getAllByRole("link").map(({ textContent }) => textContent),
    ).toEqual([
      CHART_REFUSED.account_number_taken,
      CHART_REFUSED.reason_missing,
    ]);
    const number = view.getByLabelText("Number");
    number.focus();
    type(view, "Number", "1020");
    await act(
      () =>
        new Promise((resolve) => {
          requestAnimationFrame(resolve);
        }),
    );
    expect(document.activeElement).toBe(number);
    expect(sent).not.toHaveBeenCalled();
  });

  it("starts a new account at its use, the first thing to choose", async () => {
    const view = await show();
    click(view, "Add account");
    expect(document.activeElement).toBe(view.getByLabelText("What is it for?"));
  });

  it("does not offer another use for an account whose use is fixed", async () => {
    answers.chart = found({
      accounts: [...ACCOUNTS, { ...SECOND_BANK, kindIsFixed: true }],
    });
    const view = await show();
    click(view, "Change Field bank");
    expect(view.queryByLabelText("What is it for?")).toBeNull();
    expect(document.activeElement).toBe(view.getByLabelText("Number"));
  });

  it("still lets staff rename an account from before bank links", async () => {
    answers.chart = json({
      state: "found",
      chart: {
        ...started,
        accounts: started.accounts.map((account) => ({
          ...account,
          fixedByBankAccount: undefined,
        })),
      },
    });
    const view = await show();
    click(view, "Change Field bank");
    expect(view.queryByText(/linked to the bank account/u)).toBeNull();
    expect(view.getByLabelText("Name")).toHaveProperty("value", "Field bank");
  });

  it("says that a linked bank account holds the use, and where to change the link", async () => {
    answers.chart = found({
      accounts: [
        ...ACCOUNTS,
        {
          ...SECOND_BANK,
          kindIsFixed: true,
          fixedByBankAccount: "Field checking",
        },
      ],
    });
    const view = await show();
    click(view, "Change Field bank");
    expect(view.queryByLabelText("What is it for?")).toBeNull();
    expect(view.getByText(/linked to the bank account/u).textContent).toBe(
      "It is linked to the bank account “Field checking”, so what it’s for can’t change. Change the link first, in Bank reconciliation. If that bank account has finished reconciliations, reopen all of them before that, the latest one first.",
    );
    expect(
      view
        .getByRole("link", { name: "Bank reconciliation" })
        .getAttribute("href"),
    ).toContain("/accounting/reconciliation");
    type(view, "Name", "Kenya bank");
    type(view, "Why does it change?", "It was renamed.");
    click(view, "Save account");
    await waitFor(() => {
      expect(sent.mock.calls[0]?.[1]).toMatchObject({
        accountRole: "bank",
        name: "Kenya bank",
      });
    });
  });

  it("blames no link for a use that can't change without it either", async () => {
    answers.chart = found({
      accounts: ACCOUNTS.map((account) => ({
        ...account,
        kindIsFixed: true,
        fixedByBankAccount:
          account.accountRole === "bank" ? "Field checking" : null,
      })),
    });
    const view = await show();
    click(view, "Change Bank account");
    expect(view.queryByLabelText("What is it for?")).toBeNull();
    expect(view.queryByText(/linked to the bank account/u)).toBeNull();
  });

  it.each([
    [
      "a role that holds one account",
      "Bills to pay",
      [...ACCOUNTS, SECOND_BANK],
    ],
    ["the only live account of its use", "Bank account", ACCOUNTS],
  ])(
    "does not offer another use for %s, and does not name one",
    async (_, name, accounts) => {
      answers.chart = found({ accounts });
      const view = await show();
      click(view, `Change ${name}`);
      expect(view.queryByLabelText("What is it for?")).toBeNull();
      expect(document.activeElement).toBe(view.getByLabelText("Number"));
      type(view, "Why does it change?", "It was renamed.");
      click(view, "Save account");
      expect(
        view.getAllByRole("link").map(({ textContent }) => textContent),
      ).toEqual(["Change the number or the name."]);
      expect(sent).not.toHaveBeenCalled();
    },
  );

  it("sends the use the account has when another one can no longer be chosen", async () => {
    const view = await show();
    click(view, "Change Field bank");
    await act(async () => {
      fireEvent.click(view.getByLabelText("What is it for?"));
    });

    const option = await within(document.body).findByRole("option", {
      name: "Expenses",
    });

    await act(async () => {
      fireEvent.pointerDown(option);
      fireEvent.click(option);
    });
    expect(view.getByLabelText("What is it for?").textContent).toContain(
      "Expenses",
    );
    answers.chart = found({
      accounts: [...ACCOUNTS, { ...SECOND_BANK, kindIsFixed: true }],
    });
    await reread();
    await waitFor(() => {
      expect(view.queryByLabelText("What is it for?")).toBeNull();
    });
    type(view, "Name", "Kenya bank");
    type(view, "Why does it change?", "It was renamed.");
    click(view, "Save account");
    await waitFor(() => {
      expect(sent.mock.calls[0]?.[1]).toMatchObject({
        accountRole: "bank",
        name: "Kenya bank",
      });
    });
  });

  it("changes an account from what the form was opened with, never over a newer change", async () => {
    const view = await changing();
    answers.chart = found({
      accounts: [
        ...ACCOUNTS,
        { ...SECOND_BANK, number: "1099", name: "Theirs", revision: 4 },
      ],
    });
    await reread();
    await view.findByText("Theirs");
    answers.write = stale;
    click(view, "Save account");
    await view.findByText("Your change wasn’t saved");
    expect(sent.mock.calls[0]?.[1]).toMatchObject({ expectedRevision: 3 });
    expect(view.getByText(CHART_CHANGED)).toBeTruthy();
    expect(view.queryByRole("form")).toBeNull();
  });

  it("closes a retirement that somebody else made first, and says so", async () => {
    const view = await show();
    click(view, "Retire Field bank");
    type(view, "Why are you retiring it?", "It was closed.");
    answers.chart = found({
      accounts: [
        ...ACCOUNTS,
        {
          ...SECOND_BANK,
          revision: 4,
          retiredAt: "2026-12-24T10:00:00Z",
          kindIsFixed: true,
        },
      ],
    });
    await reread();
    await view.findByText("Retired accounts");
    answers.write = stale;
    click(view, "Retire account");
    await view.findByText("Your request wasn’t used");
    expect(sent.mock.calls[0]?.[1]).toMatchObject({ expectedRevision: 3 });
    expect(view.getByText(CHART_CHANGED)).toBeTruthy();
    expect(view.queryByRole("form")).toBeNull();
  });

  it("retires with a reason, and lists the account apart", async () => {
    const view = await show();
    click(view, "Retire Field bank");
    type(view, "Why are you retiring it?", "We closed it.");
    answers.chart = found({
      accounts: [
        ...ACCOUNTS,
        {
          ...SECOND_BANK,
          revision: 4,
          retiredAt: "2026-12-24T10:00:00Z",
          kindIsFixed: true,
        },
      ],
    });
    click(view, "Retire account");
    await view.findByText("Retired accounts");
    expect(sent.mock.calls[0]?.[1]).toMatchObject({
      action: "retire",
      expectedRevision: 3,
      reason: "We closed it.",
    });
    expect(
      view.queryByRole("button", { name: "Retire Field bank" }),
    ).toBeNull();
    expect(
      view.getByRole("button", { name: "Change Field bank" }),
    ).toBeTruthy();
  });

  it("uses a new request after a refusal", async () => {
    const view = await changing();
    answers.write = json(
      { code: "account_number_taken", error: "Taken." },
      { status: 409 },
    );
    click(view, "Save account");
    await view.findByText("Your change wasn’t saved");
    click(view, "Save account");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledTimes(2);
    });
    expect(new Set(commandIds()).size).toBe(2);
  });

  it("keeps one request for an open form whose first answer was lost, also after a refusal", async () => {
    const view = await changing();
    answers.write = lost;
    click(view, "Save account");
    await view.findByText("Your change isn’t confirmed");
    answers.write = json({ error: "Sign in again." }, { status: 401 });
    type(view, "Name", "Kenya bank account");
    click(view, "Save account");
    await view.findByText("An earlier try may still have gone through.");
    click(view, "Save account");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledTimes(3);
    });
    expect(new Set(commandIds()).size).toBe(1);
  });

  it("starts a new request in a form that is opened again, but repeats the same words as the same one", async () => {
    const view = await changing();
    answers.write = lost;
    click(view, "Save account");
    await view.findByText("Your change isn’t confirmed");

    const again = async (name: string) => {
      click(view, "Cancel");
      click(view, "Change Field bank");
      type(view, "Name", name);
      type(view, "Why does it change?", "It was renamed.");
      click(view, "Save account");
      await view.findByText("Your change isn’t confirmed");
    };

    await again("Kenya bank");
    await again("Uganda bank");
    const [first, second, third] = commandIds();
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it("says that the version sent first was saved when a new account shows it", async () => {
    const view = await show();
    click(view, "Add account");
    fireEvent.click(view.getByLabelText("What is it for?"));
    fireEvent.click(await view.findByRole("option", { name: "Bank account" }));
    type(view, "Number", "1020");
    type(view, "Name", "Uganda bank");
    type(view, "Why do you need this account?", "A second field.");
    answers.write = lost;
    click(view, "Add account");
    await view.findByText("Your account isn’t confirmed");
    type(view, "Name", "Uganda field bank");
    answers.chart = () =>
      found({
        accounts: [
          ...ACCOUNTS,
          SECOND_BANK,
          {
            ...SECOND_BANK,
            accountId: commandIds()[0] ?? "",
            number: "1020",
            name: "Uganda bank",
            revision: 1,
          },
        ],
      })();
    click(view, "Add account");
    await view.findByText(EARLIER);
    expect(view.queryByRole("form")).toBeNull();
    expect(new Set(commandIds()).size).toBe(1);
  });

  it("closes the form when a repeat was refused and a later read shows that the first one was stored", async () => {
    const view = await changing();
    answers.write = lost;
    answers.chart = lost;
    click(view, "Save account");
    await view.findByText("Your change isn’t confirmed");
    answers.write = json({ error: "Sign in again." }, { status: 401 });
    click(view, "Save account");
    await view.findByText("An earlier try may still have gone through.");
    answers.chart = found({
      accounts: [
        ...ACCOUNTS,
        { ...SECOND_BANK, name: "Kenya bank", revision: 4 },
      ],
    });
    await reread();
    await view.findByText("The account was changed");
    expect(view.queryByRole("form")).toBeNull();
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("stays settled when somebody else changes the account after a lost change was found stored", async () => {
    const view = await changing();
    answers.write = lost;
    answers.chart = lost;
    click(view, "Save account");
    await view.findByText("Your change isn’t confirmed");
    const mine = { ...SECOND_BANK, name: "Kenya bank", revision: 4 };
    answers.chart = found({ accounts: [...ACCOUNTS, mine] });
    await reread();
    await focused("Chart of accounts");
    answers.chart = found({
      accounts: [...ACCOUNTS, { ...mine, name: "Theirs", revision: 5 }],
    });
    await reread();
    await view.findByText("Theirs");
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("leaves the focus in another part of the page while a change is saved", async () => {
    const view = await changing();
    const answer = Promise.withResolvers<Response>();
    answers.write = () => answer.promise;
    click(view, "Save account");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    const elsewhere = view.getByRole("button", { name: "Record designation" });
    elsewhere.focus();
    answers.chart = found({
      accounts: [
        ...ACCOUNTS,
        { ...SECOND_BANK, name: "Kenya bank", revision: 4 },
      ],
    });
    answer.resolve(await applied());
    await view.findByText("The account was changed");
    expect(view.queryByRole("form")).toBeNull();
    expect(document.activeElement).toBe(elsewhere);
  });

  it("closes the form and says so when a later read shows that a lost change was stored", async () => {
    const view = await changing();
    answers.write = lost;
    answers.chart = lost;
    click(view, "Save account");
    await view.findByText("Your change isn’t confirmed");
    answers.chart = found({
      accounts: [
        ...ACCOUNTS,
        { ...SECOND_BANK, name: "Kenya bank", revision: 4 },
      ],
    });
    await reread();
    await focused("Chart of accounts");
    expect(view.queryByRole("form")).toBeNull();
    expect(view.getByText("The account was changed").role).toBe("status");
  });

  it("says that somebody else changed the account first", async () => {
    const view = await changing();
    answers.write = lost;
    answers.chart = found({
      accounts: [...ACCOUNTS, { ...SECOND_BANK, name: "Theirs", revision: 4 }],
    });
    click(view, "Save account");
    await view.findByText("Your change wasn’t saved");
    expect(view.getByText(CHART_CHANGED)).toBeTruthy();
    expect(view.getByText("Theirs")).toBeTruthy();
    await focused("Chart of accounts");
  });

  it("says the change was saved when the page can't load it, and repeats it exactly", async () => {
    const view = await changing();
    answers.chart = json({ error: "No" }, { status: 503 });
    click(view, "Save account");
    await view.findByText("The account was changed");
    expect(view.queryByRole("form")).toBeNull();
    click(view, "Change Field bank");
    type(view, "Name", "Kenya bank");
    type(view, "Why does it change?", "It was renamed.");
    click(view, "Save account");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledTimes(2);
    });
    expect(new Set(commandIds()).size).toBe(1);
    answers.chart = found({
      accounts: [
        ...ACCOUNTS,
        { ...SECOND_BANK, name: "Kenya bank", revision: 4 },
      ],
    });
    await reread();
    await waitFor(() => {
      expect(view.queryByText("The account was changed")).toBeNull();
    });
  });

  it("gives people who can only look the accounts and no control", async () => {
    const view = await show(false);
    expect(view.queryByRole("button")).toBeNull();
    expect(
      view.getByText(/administrators of this organization can change/u),
    ).toBeTruthy();
  });

  it("says it could not load, and loads again on request", async () => {
    answers.chart = json({ error: "No" }, { status: 503 });

    const view = render(
      <QueryClientProvider client={client}>
        <StartedBooks canManage canDecide />
      </QueryClientProvider>,
    );

    expect(view.getByRole("status")).toBeTruthy();
    await view.findByText("Your accounts couldn’t load");
    expect(view.queryByText("Chart of accounts")).toBeNull();
    answers.chart = found();
    click(view, "Try again");
    await view.findByRole("heading", { name: "Chart of accounts" });
  });

  it("keeps the accounts it showed and says they may be old when it can't read them again", async () => {
    const view = await show();
    await view.findByText("No loans between funds yet.");
    answers.chart = json({ error: "No" }, { status: 503 });
    await reread();
    await view.findByText("This may be out of date");
    expect(view.getByText("Field bank")).toBeTruthy();
    answers.chart = found();
    click(view, "Try again");
    await waitFor(() => {
      expect(view.queryByText("This may be out of date")).toBeNull();
    });
  });

  it("names the rules that aren't decided yet", async () => {
    answers.chart = found({
      policy: { confirmed: true, notDecided: ["wire_fee"] },
    });
    const view = await show();
    expect(view.getByText("Wire fees")).toBeTruthy();
  });
});

describe("AL-3702: Giving's Funds beside the books", () => {
  it("shows each fund as Giving has it, offers no change, and sends donor terms to the gift", async () => {
    const view = await show();
    const section = within(view.getByRole("region", { name: "Funds" }));
    const [water, needed] = section.getAllByRole("listitem");
    expect(water?.textContent).toBe("Clean waterPurpose-restricted");
    expect(needed?.textContent).toBe("Where most neededUnrestrictedClosed");
    expect(section.queryByRole("button")).toBeNull();
    expect(section.getByText(/funds donors give to/u)).toBeTruthy();
    expect(
      section.getByText(
        /What a donor accepted is kept with each gift, not here/u,
      ),
    ).toBeTruthy();
  });
});

describe("AL-3702: what the board set aside", () => {
  it("says it stays without donor restrictions, with who decided and when", async () => {
    const view = await show();
    expect(
      view.getByText(/stays in net assets without donor restrictions/u),
    ).toBeTruthy();
    expect(view.getAllByText("$5,000.00")).toHaveLength(2);
    expect(view.getByText(/Decided on.*by The board/u)).toBeTruthy();
  });

  it("records a designation once, with its own words", async () => {
    answers.chart = found({ designations: [], designatedCents: "0" });
    const view = await show();
    expect(view.getByText(/hasn’t set anything aside/u)).toBeTruthy();
    click(view, "Record designation");
    type(view, "What is it for?", "Building reserve");
    type(view, "Amount in U.S. dollars", "0");
    type(view, "Who decided?", "The board");
    type(view, "When did they decide?", "2026-12-25");
    type(
      view,
      "What did the board decide, and where is it written?",
      "Minutes of March 1.",
    );
    click(view, "Record designation");
    expect(
      view.getAllByRole("link").map(({ textContent }) => textContent),
    ).toEqual([
      CHART_REFUSED.designation_amount_invalid,
      CHART_REFUSED.decided_on_in_the_future,
    ]);
    type(view, "Amount in U.S. dollars", "$5,000");
    type(view, "When did they decide?", "2026-03-01");
    click(view, "Record designation");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    expect(sent.mock.calls[0]).toEqual([
      `${URL}/designations`,
      {
        legalEntityId: ENTITY,
        designationId: null,
        expectedRevision: 0,
        name: "Building reserve",
        amountCents: 500_000,
        decidedBy: "The board",
        decidedOn: "2026-03-01",
        reason: "Minutes of March 1.",
        commandId: commandIds()[0],
      },
    ]);
  });

  const WHY = "What did the board decide, and where is it written?";

  const fillDesignation = (view: Awaited<ReturnType<typeof show>>) => {
    click(view, "Record designation");
    type(view, "What is it for?", RESERVE.name);
    type(view, "Amount in U.S. dollars", "5000");
    type(view, "Who decided?", RESERVE.decidedBy);
    type(view, "When did they decide?", RESERVE.decidedOn);
    type(view, WHY, RESERVE.reason);
  };

  const lostDesignation = async () => {
    answers.chart = found({ designations: [], designatedCents: "0" });
    const view = await show();
    fillDesignation(view);
    answers.write = lost;
    answers.chart = lost;
    click(view, "Record designation");
    await view.findByText("Your decision isn’t confirmed");
    type(view, WHY, "Minutes of March 1, page 2.");

    return view;
  };

  const storedAs = (reason: string) => () =>
    found({
      designations: [
        { ...RESERVE, designationId: commandIds()[0] ?? "", reason },
      ],
    })();

  it("sends an edited designation as the same request, and says that the earlier version was saved", async () => {
    const view = await lostDesignation();
    answers.write = json(
      { code: "semantic_conflict", error: "Already used." },
      { status: 409 },
    );
    answers.chart = storedAs(RESERVE.reason);
    click(view, "Record designation");
    await view.findByText(EARLIER);
    expect(view.queryByText("Already used.")).toBeNull();
    expect(view.queryByRole("form")).toBeNull();
    expect(view.getByText(`Why: ${RESERVE.reason}`)).toBeTruthy();
    expect(commandIds()).toHaveLength(2);
    expect(new Set(commandIds()).size).toBe(1);
    await focused("What the board set aside");
  });

  it("sends an edited designation as the same request, and saves the edited one when the first never arrived", async () => {
    const view = await lostDesignation();
    answers.write = applied;
    answers.chart = storedAs("Minutes of March 1, page 2.");
    click(view, "Record designation");
    await view.findByText("The designation was saved");
    expect(view.queryByRole("form")).toBeNull();
    expect(view.queryByRole("alert")).toBeNull();
    expect(new Set(commandIds()).size).toBe(1);
  });

  it.each([401, 403, 429])(
    "keeps the request of a lost designation in a form that is opened again and turned away with %i",
    async (status) => {
      const view = await lostDesignation();
      click(view, "Cancel");
      fillDesignation(view);
      answers.write = json({ error: "Not now." }, { status });
      click(view, "Record designation");
      await view.findByText("An earlier try may still have gone through.");
      click(view, "Record designation");
      await waitFor(() => {
        expect(sent).toHaveBeenCalledTimes(3);
      });
      expect(new Set(commandIds()).size).toBe(1);
    },
  );

  it("says that the earlier version was saved when a later read shows it, and keeps the request", async () => {
    const view = await lostDesignation();
    answers.chart = storedAs(RESERVE.reason);
    await reread();
    const notice = await view.findByText("The designation was saved");
    expect(notice.closest('[role="status"]')?.textContent).toContain(
      "close this form",
    );
    expect(view.getAllByText("The designation was saved")).toHaveLength(1);
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.getByLabelText(WHY)).toHaveProperty(
      "value",
      "Minutes of March 1, page 2.",
    );
    answers.write = json(
      { code: "semantic_conflict", error: "Already used." },
      { status: 409 },
    );
    click(view, "Record designation");
    await view.findByText(EARLIER);
    expect(view.queryByRole("form")).toBeNull();
    expect(new Set(commandIds()).size).toBe(1);
  });

  it("says that somebody else changed the designation first", async () => {
    const view = await show();
    click(view, "Change Building reserve");
    type(view, "Amount in U.S. dollars", "60");
    type(view, "When did they decide?", "2026-06-01");
    type(
      view,
      "What did the board decide, and where is it written?",
      "Minutes of June 1.",
    );
    answers.write = lost;
    answers.chart = found({
      designations: [
        {
          ...RESERVE,
          revision: 2,
          amountCents: 7000,
          decidedOn: "2026-06-01",
          reason: "Minutes of June 1.",
        },
        RESERVE,
      ],
      designatedCents: "7000",
    });
    click(view, "Save decision");
    await view.findByText("Your decision wasn’t saved");
    expect(view.getByText(CHART_CHANGED)).toBeTruthy();
  });

  it("records a decision over the one the form was opened with, never over a newer one", async () => {
    const view = await show();
    click(view, "Change Building reserve");
    type(view, "What is it for?", "Roof reserve");
    type(view, "When did they decide?", "2026-06-01");
    type(
      view,
      "What did the board decide, and where is it written?",
      "Minutes of June 1.",
    );
    answers.chart = found({
      designations: [
        { ...RESERVE, revision: 2, amountCents: 1_000_000 },
        RESERVE,
      ],
      designatedCents: "1000000",
    });
    await reread();
    await view.findAllByText("$10,000.00");
    answers.write = stale;
    click(view, "Save decision");
    await view.findByText("Your decision wasn’t saved");
    expect(sent.mock.calls[0]?.[1]).toMatchObject({ expectedRevision: 1 });
    expect(view.getByText(CHART_CHANGED)).toBeTruthy();
    expect(view.queryByRole("form")).toBeNull();
  });

  it("ends a designation with zero and keeps the earlier decision", async () => {
    const view = await show();
    click(view, "Change Building reserve");
    type(view, "Amount in U.S. dollars", "0");
    type(view, "When did they decide?", "2026-02-28");
    type(
      view,
      "What did the board decide, and where is it written?",
      "It was spent.",
    );
    click(view, "Save decision");
    expect(view.getAllByRole("link")[0]?.textContent).toBe(
      CHART_REFUSED.decided_on_before_the_last,
    );
    type(view, "When did they decide?", "2026-06-01");
    answers.chart = found({
      designations: [
        {
          ...RESERVE,
          revision: 2,
          amountCents: 0,
          decidedOn: "2026-06-01",
          reason: "It was spent.",
        },
        RESERVE,
      ],
      designatedCents: "0",
    });
    click(view, "Save decision");
    await view.findByText("Ended");
    expect(sent.mock.calls[0]?.[1]).toMatchObject({
      designationId: RESERVE.designationId,
      expectedRevision: 1,
      amountCents: 0,
    });
    expect(view.getByText("Building reserve: $5,000.00")).toBeTruthy();
    expect(
      view.queryByRole("button", { name: "Change Building reserve" }),
    ).toBeNull();
    await focused("What the board set aside");
  });
});

describe("AL-3702: amounts as people write them", () => {
  it.each([
    ["250", 25_000],
    ["$1,250.5", 125_050],
    ["0.07", 7],
    ["999,999,999,999.99", 99_999_999_999_999],
  ])("reads %s as whole cents", (text, cents) => {
    expect(centsOf(text)).toBe(cents);
  });

  it.each(["", "-1", "1,25", "1.234", "1e3", "ten", "1000000000000"])(
    "refuses “%s”",
    (text) => {
      expect(centsOf(text)).toBeNull();
    },
  );

  it("reads a yearly rate below 100 percent, and writes both back exactly", () => {
    expect(rateOf("4.25%")).toBe(425);
    expect(rateOf("100")).toBeNull();
    expect(plainAmount(425)).toBe("4.25");
    expect(inDollars("9007199254740993007")).toBe("$90,071,992,547,409,930.07");
  });
});
