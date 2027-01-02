// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";
import { z } from "zod";

import { WAITS } from "../../../../../apps/admin/app/(app)/accounting/book-check-words";
import { Entries } from "../../../../../apps/admin/app/(app)/accounting/entries";
import { EntryForm } from "../../../../../apps/admin/app/(app)/accounting/entry-form";
import { amountsOf } from "../../../../../apps/admin/app/(app)/accounting/entries-words";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import type {
  Account,
  AccountingChart,
} from "../../../../../packages/api/src/admin/accounting/chart-answer";
import {
  ENTRY_BLOCKED,
  ENTRY_CHANGED,
  ENTRY_REFUSED,
} from "../../../../../packages/api/src/admin/accounting/entries-answer";
import type {
  AccountingEntries,
  AskedEntry,
  EntryDetail,
  EntryPreview,
  ListedEntry,
} from "../../../../../packages/api/src/admin/accounting/entries-answer";
import { reconciledWords } from "../../../../../packages/api/src/admin/accounting/reconciled-balance";
import { NOT_ALLOWED } from "../../../../../apps/admin/app/(app)/accounting/books-words";
import { ACCOUNTS, ENTITY, NO_BOOKS } from "./accounting-chart-fixture";

const ROUTE = "/api/admin/accounting/entries";

const LIST = `${ROUTE}?legalEntityId=${ENTITY}`;

const REASON = "Why are you making this entry?";

const TODAY = "2026-04-10";

const SHA = "a".repeat(64);

const PROGRAM = "Program: the ministry work itself";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

const FUND = "eeeeeeee-0000-4000-8000-000000000000";

const FIRST = "ffffffff-0000-4000-8000-000000000001";

const SECOND = "ffffffff-0000-4000-8000-000000000002";

const BANK = "bbbbbbbb-0000-4000-8000-000000000000";

const EXPENSE = "bbbbbbbb-0000-4000-8000-000000000003";

const ADDED_FEES = "eeeeeeee-0000-4000-8000-000000000009";

const OLD_BANK = "cccccccc-0000-4000-8000-000000000001";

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

const chart: AccountingChart = {
  ...NO_BOOKS,
  state: "native",
  today: TODAY,
  accounts: [
    ...ACCOUNTS,
    INTEREST,
    {
      ...INTEREST,
      accountId: OLD_BANK,
      accountRole: "bank",
      number: "1099",
      name: "Old bank",
      retiredAt: "2026-01-01T00:00:00Z",
    },
  ],
  funds: [
    {
      fundId: FUND,
      name: "Clean water",
      restrictionClass: "purpose_restricted",
      isActive: true,
      holdsAddedFees: false,
    },
    {
      fundId: ADDED_FEES,
      name: "Added fees",
      restrictionClass: "unrestricted",
      isActive: true,
      holdsAddedFees: true,
    },
  ],
  policy: { confirmed: true, notDecided: [] },
};

const listed: ListedEntry = {
  entryId: FIRST,
  entryDate: "2026-03-05",
  entryKind: "ordinary",
  origin: "by_hand",
  amountCents: 12_500,
  reason: "Rent for the office.",
  reference: "INV-204",
  correction: null,
  correctsEntryId: null,
  source: null,
  correctedByEntryId: null,
  postedAt: "2026-03-06T10:00:00Z",
  postedByName: "Ada Finance",
  expenses: [{ expenseFunction: "program", activityRegion: "south_asia" }],
};

const shown: AccountingEntries = {
  legalEntityId: ENTITY,
  state: "native",
  today: TODAY,
  activityLocation: "where_the_work_was_done",
  rolesByHand: [
    { accountRole: "bank", donorRestrictions: ["not_applicable"] },
    {
      accountRole: "expense",
      donorRestrictions: ["without_donor_restrictions"],
    },
    {
      accountRole: "other_income",
      donorRestrictions: [
        "with_donor_restrictions",
        "without_donor_restrictions",
      ],
    },
  ],
  entries: [listed],
  more: false,
};

const LINES = {
  lines: [
    {
      ordinal: 1,
      accountNumber: "5000",
      accountName: "Expenses",
      fundId: null,
      fundName: "Clean water",
      restrictionKey: null,
      towardMissionary: false,
      evidence: null,
      donorRestriction: "without_donor_restrictions" as const,
      expenseFunction: "program" as const,
      activityRegion: "south_asia" as const,
      debitCents: 12_500,
      creditCents: null,
    },
    {
      ordinal: 2,
      accountNumber: "1000",
      accountName: "Bank account",
      fundId: null,
      fundName: "Clean water",
      restrictionKey: null,
      towardMissionary: false,
      evidence: null,
      donorRestriction: "not_applicable" as const,
      expenseFunction: null,
      activityRegion: null,
      debitCents: null,
      creditCents: 12_500,
    },
  ],
  funds: [
    {
      fundId: FUND,
      fundName: "Clean water",
      debitCents: 12_500,
      creditCents: 12_500,
    },
  ],
};

const { correctedByEntryId: _, expenses: __, ...words } = listed;

const detail: EntryDetail = {
  ...words,
  ...LINES,
  legalEntityId: ENTITY,
  correctedBy: null,
  contentSha256: SHA,
};

const preview: EntryPreview = {
  ...LINES,
  previewSha256: SHA,
  amountCents: 12_500,
  refusals: [],
};

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const found = (extra: Partial<AccountingEntries> = {}) =>
  json({ state: "found", entries: { ...shown, ...extra } });

const entry = (extra: Partial<EntryDetail> = {}) =>
  json({ entry: { ...detail, ...extra } });

const checked = (extra: Partial<EntryPreview> = {}) =>
  json({ state: "found", preview: { ...preview, ...extra } });

const failed = json({ error: "No" }, { status: 503 });

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const applied = json({
  outcome: "applied",
  legalEntityId: ENTITY,
  entryId: SECOND,
});

const periods = json({
  state: "found",
  periods: {
    legalEntityId: ENTITY,
    state: "native",
    today: TODAY,
    revision: 0,
    twoPeople: false,
    mayOpenFully: false,
    periods: ["2026-03", "2026-04", "2026-05"].map((start, index) => ({
      periodStart: `${start}-01`,
      periodEnd: `${start}-28`,
      fiscalYearStart: "2026-01-01",
      numberInYear: index + 3,
      state: "open",
      outOfDate: false,
      softCloseRefusal: null,
      sharedCosts: [],
      changes: [],
    })),
  },
});

const bookCheck = (hold: "restore_check_due" | null) =>
  json({
    state: "found",
    check: {
      legalEntityId: ENTITY,
      state: "native",
      hold,
      mayCheck: true,
      progress: null,
      result: null,
      earlier: [],
    },
  });

const answers = {
  bookCheck: bookCheck(null),
  list: found(),
  entry: entry(),
  check: checked(),
  post: applied,
};

const read = vi.fn<(url: string) => void>();

const sentSchema = z.looseObject({ commandId: z.uuid().optional() });

const sent = vi.fn<(url: string, body: z.infer<typeof sentSchema>) => void>();

const paymentQueries = vi.fn<(body: z.infer<typeof sentSchema>) => boolean>();
let paymentState: "booked" | "possible" | "free";
let client: QueryClient;

beforeEach(() => {
  Object.assign(answers, {
    bookCheck: bookCheck(null),
    list: found(),
    entry: entry(),
    check: checked(),
    post: applied,
  });
  read.mockReset();
  sent.mockReset();
  paymentQueries.mockReset();
  paymentState = "free";
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = sentSchema.parse(JSON.parse(z.string().parse(init.body)));

      const action = z
        .object({ request: z.object({ action: z.string() }) })
        .safeParse(body).data?.request.action;

      if (action === "sources") {
        return json({ outcome: "sources", sources: ["Gusto payroll"] })();
      }

      if (action === "payments") {
        if (paymentQueries(body)) {
          return json({ outcome: "payments_hidden" })();
        }

        return json({
          outcome: "payments",
          payments: [
            {
              id: FIRST,
              reference: "Check 721",
              entryId: paymentState === "free" ? undefined : SECOND,
              entryReference: paymentState === "free" ? undefined : "PR-17",
              possible: paymentState === "possible",
              date: "2026-04-01",
              cents: 15_000,
            },
          ],
        })();
      }

      sent(url, body);

      return url.endsWith("/preview") ? answers.check() : answers.post();
    }

    if (url.startsWith("/api/admin/accounting/restrictions?")) {
      return json({
        state: "found",
        restrictions: {
          legalEntityId: ENTITY,
          state: "native",
          today: TODAY,
          earlierExpense: "not_decided",
          dueCount: 0,
          dueCents: 0,
          more: false,
          beyondEvidenceCount: 0,
          beyondEvidence: [],
          setAsideCount: 0,
          setAside: [],
          restrictions: [
            {
              fundId: FUND,
              fundName: "Clean water",
              restrictionKey: SHA,
              purpose: "New wells",
              version: 1,
              restricted: true,
              endsBy: "purpose",
              endsOn: null,
              heldCents: 5000,
              lowestCents: 5000,
              firstOn: "2026-01-01",
              dueCount: 0,
              dueCents: 0,
              dueSince: null,
              waitsForRuleCents: 0,
              due: [],
            },
          ],
        },
      })();
    }

    if (url.endsWith("/periods")) {
      return periods();
    }

    if (url.endsWith("/book-check")) {
      return answers.bookCheck();
    }

    if (url.startsWith("/api/admin/accounting/fund-transfers?")) {
      return json({
        state: "found",
        legalEntityId: ENTITY,
        openingEntryId: null,
        unpaired: [],
        suggestions: [],
        loans: [],
      })();
    }

    read(url);

    return url.startsWith(`${ROUTE}/`) ? answers.entry() : answers.list();
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

const mount = (canManage = true) =>
  render(
    <QueryClientProvider client={client}>
      <Entries chart={chart} canManage={canManage} canDecide />
    </QueryClientProvider>,
  );

type View = ReturnType<typeof mount>;

const click = (view: View, name: string | RegExp) =>
  fireEvent.click(view.getByRole("button", { name }));

const type = (view: View, label: string, value: string, place = 0) => {
  const field = view.getAllByLabelText(label)[place];

  if (!field) {
    throw new Error(`Expected ${label}`);
  }

  fireEvent.change(field, { target: { value } });
};

async function choose(
  view: View,
  label: string,
  option: string | RegExp,
  place = 0,
) {
  const trigger = view.getAllByLabelText(label)[place];

  if (!trigger) {
    throw new Error(`Expected ${label}`);
  }

  await act(async () => {
    fireEvent.click(trigger);
  });

  const item = await within(document.body).findByRole("option", {
    name: option,
  });

  await act(async () => {
    fireEvent.pointerDown(item);
    fireEvent.click(item);
  });
}

const problems = (view: View) =>
  view.getAllByRole("link").map(({ textContent }) => textContent);

const posts = () =>
  sent.mock.calls.filter(([url]) => url === ROUTE).map(([, body]) => body);

const focused = (name: string) =>
  waitFor(() => {
    expect(document.activeElement?.textContent).toBe(name);
  });

const PURPOSE = "What was it for?";

const PLACE = "Where was the activity?";

const RESTRICTED = "Did donors restrict it?";

const WHICH = "Which restriction does it belong to?";

const fillLines = async (view: View) => {
  await choose(view, "Account", "5000 Expenses", 0);
  await choose(view, PURPOSE, PROGRAM);
  await choose(view, PLACE, "South Asia");
  await choose(view, "Fund", "Clean water", 0);
  await choose(view, "Account", "1000 Bank account", 1);
  await choose(view, "Fund", "Clean water", 1);
  type(view, "Debit", "125", 0);
  type(view, "Credit", "$125.00", 1);
  type(view, REASON, "Rent for\nthe office.");
};

const filling = async (view: View) => {
  await view.findByText("Rent for the office.");
  click(view, "New entry");
  await fillLines(view);
};

const writing = async () => {
  const view = mount();
  await filling(view);

  return view;
};

const checking = async () => {
  const view = await writing();
  click(view, "Check entry");
  await view.findByRole("heading", { name: "Check this entry" });

  return view;
};

const opening = async (canManage = true) => {
  const view = mount(canManage);
  await view.findByText("Rent for the office.");
  click(view, /^Open the entry of/u);

  return view;
};

describe("AL-3702: the entries of books kept in Asym", () => {
  it("lists entries with their date, total, reason and correction", async () => {
    answers.list = found({
      entries: [
        { ...listed, correctedByEntryId: SECOND },
        {
          ...listed,
          entryId: SECOND,
          entryKind: "adjusting",
          correction: "reversal",
          correctsEntryId: FIRST,
        },
      ],
    });
    const view = mount();
    expect(
      view.getByRole("status", { name: "Loading your entries" }),
    ).toBeTruthy();
    const list = await view.findByRole("list", { name: "Entries" });

    const rows = within(list)
      .getAllByRole("listitem")
      .map(({ textContent }) => textContent);

    expect(rows).toEqual([
      expect.stringMatching(
        /^March 5, 2026Corrected\$125\.00.*Rent.*Program · South Asia.*INV-204/u,
      ),
      expect.stringMatching(/AdjustingReversal\$125\.00/u),
    ]);
    expect(view.container.textContent).not.toMatch(/by_hand|entry_|_/u);
  });

  it("asks for the entries of one month, Fund and account, and says when none match", async () => {
    const view = mount();
    await view.findByText("Rent for the office.");
    answers.list = found({ entries: [] });
    await choose(view, "Month", "March 2026");
    await view.findByText("No entry matches these choices.");
    await choose(view, "Fund", "Clean water");
    await choose(view, "Account", "1000 Bank account");
    await choose(view, "Where from", "Made by hand");
    await waitFor(() => {
      expect(read).toHaveBeenLastCalledWith(
        `${LIST}&periodStart=2026-03-01&fundId=${FUND}&accountId=${BANK}&origin=by_hand`,
      );
    });
    answers.list = found();
    await choose(view, "Month", "All months");
    await choose(view, "Fund", "All funds");
    await choose(view, "Account", "All accounts");
    await choose(
      view,
      "Where from",
      "From gifts, refunds, disputes, fees and payouts",
    );
    await waitFor(() => {
      expect(read).toHaveBeenLastCalledWith(`${LIST}&origin=source_fact`);
    });
    await choose(view, "Where from", "Anywhere");
    await view.findByText("Rent for the office.");
    expect(read).toHaveBeenLastCalledWith(LIST);
  });

  it("offers no month that hasn't come", async () => {
    const view = mount();
    await view.findByText("Rent for the office.");
    await act(async () => {
      fireEvent.click(view.getByLabelText("Month"));
    });

    const options = await within(document.body).findAllByRole("option");

    expect(options.map(({ textContent }) => textContent)).toEqual([
      "All months",
      "April 2026",
      "March 2026",
    ]);
  });

  it("shows older entries after the last one it has", async () => {
    answers.list = found({ more: true });
    const view = mount();
    await view.findByText("Rent for the office.");
    answers.list = found({
      entries: [{ ...listed, entryId: SECOND, reason: "An older one." }],
    });
    click(view, "Show older entries");
    await view.findByText("An older one.");
    expect(read).toHaveBeenLastCalledWith(`${LIST}&afterEntryId=${FIRST}`);
    expect(view.getByText("Rent for the office.")).toBeTruthy();
    expect(view.queryByText("Show older entries")).toBeNull();
  });

  it("keeps old rows apart from a new choice while that loads", async () => {
    answers.list = found({ entries: [] });
    const view = mount();
    await view.findByText("These books have no entries yet.");
    await choose(view, "Where from", "Made by hand");
    await view.findByText("No entry matches these choices.");
    const load = Promise.withResolvers<Response>();
    answers.list = () => load.promise;
    await choose(view, "Month", "March 2026");
    expect(view.getByText("Loading your entries…")).toBeTruthy();
    expect(view.queryByText("No entry matches these choices.")).toBeNull();
    load.resolve(await found({ more: true })());
    await view.findByText("Rent for the office.");
    expect(view.queryByText("Loading your entries…")).toBeNull();
    expect(view.getByText("Show older entries")).toBeTruthy();
    answers.list = () => Promise.withResolvers<Response>().promise;
    await choose(view, "Month", "April 2026");
    expect(view.getByText("Loading your entries…")).toBeTruthy();
    expect(view.queryByText("Show older entries")).toBeNull();
  });

  it("says next to the list that older entries could not load, and tries those again", async () => {
    answers.list = found({ more: true });
    const view = mount();
    await view.findByText("Rent for the office.");
    answers.list = failed;
    click(view, "Show older entries");
    await view.findByText("Older entries couldn’t load");
    expect(view.getAllByRole("alert")).toHaveLength(1);
    expect(view.queryByText("These entries may be old")).toBeNull();
    answers.list = found({
      entries: [{ ...listed, entryId: SECOND, reason: "An older one." }],
    });
    click(view, "Try again");
    await view.findByText("An older one.");
    expect(read).toHaveBeenLastCalledWith(`${LIST}&afterEntryId=${FIRST}`);
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("says when there are none, and when they could not load", async () => {
    answers.list = failed;
    const view = mount();
    await view.findByText("Your entries couldn’t load");
    answers.list = found({ entries: [] });
    click(view, "Try again");
    await view.findByText("These books have no entries yet.");
    answers.list = failed;
    await act(() =>
      client.invalidateQueries({ queryKey: ["admin", "accounting"] }),
    );
    await expect(
      view.findByText("These entries may be old"),
    ).resolves.toBeTruthy();
  });

  it("gives people who can only look the entries and no way to post", async () => {
    const view = await opening(false);
    await view.findByRole("table");
    expect(
      view.queryByRole("button", { name: /Reverse|correction/u }),
    ).toBeNull();
    click(view, "Back to all entries");
    expect(view.queryByRole("button", { name: "New entry" })).toBeNull();
    expect(
      view.getByText(/administrators of this organization can post/u),
    ).toBeTruthy();
  });
});

describe("AL-3702: an entry by hand", () => {
  it("keeps the list readable and says why a new entry waits after a restore", async () => {
    answers.bookCheck = bookCheck("restore_check_due");
    const view = mount();
    await view.findByText("Rent for the office.");
    const waits = await view.findByText(WAITS);
    const button = view.getByRole("button", { name: "New entry" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-describedby")).toBe(waits.id);
    fireEvent.click(button);
    expect(view.queryByRole("form", { name: "New entry" })).toBeNull();
  });

  it("says where gifts come from and what not to write, and offers the accounts an entry can use", async () => {
    const view = mount();
    await view.findByText("Rent for the office.");
    click(view, "New entry");
    const form = view.getByRole("form", { name: "New entry" });
    expect(form.textContent).toMatch(/Gifts are recorded in Contributions/u);
    expect(form.textContent).toMatch(/Don’t write the names of workers/u);
    expect(document.activeElement).toBe(view.getByLabelText("Date"));
    await act(async () => {
      fireEvent.click(view.getAllByLabelText("Account")[0] ?? form);
    });

    const options = await within(document.body).findAllByRole("option");

    expect(options.map(({ textContent }) => textContent)).toEqual([
      "1000 Bank account",
      "5000 Expenses",
      "4200 Interest",
      "1099 Old bank (retired)",
    ]);
  });

  it("names every missing answer once, and sends nothing", async () => {
    const view = mount();
    await view.findByText("Rent for the office.");
    click(view, "New entry");
    await choose(view, "Account", "4200 Interest", 1);
    type(view, "Date", "2026-04-11");
    type(view, "Reference (optional)", "x".repeat(101));
    type(view, "Debit", "0", 0);
    type(view, "Debit", "5", 1);
    type(view, "Credit", "5", 1);
    click(view, "Check entry");
    expect(problems(view)).toEqual([
      ENTRY_REFUSED.date_in_future,
      ENTRY_REFUSED.reference_too_long,
      "Line 1: Choose an account.",
      "Line 1: Choose a fund.",
      "Line 1: Enter one amount, as a debit or as a credit.",
      "Line 2: Say whether donors restricted it.",
      "Line 2: Choose a fund.",
      "Line 2: Enter one amount, as a debit or as a credit.",
      ENTRY_REFUSED.reason_missing,
    ]);
    await waitFor(() => {
      expect(document.activeElement?.getAttribute("role")).toBe("alert");
    });
    expect(view.getAllByRole("alert")).toHaveLength(1);
    expect(sent).not.toHaveBeenCalled();
  });

  it("takes income that donors restricted into any fund but the one of the added fees, and says why", async () => {
    const refused =
      "Line 1: Added fees holds what donors pay in fees, so it takes no restricted money.";

    const view = await writing();
    await choose(view, "Account", "4200 Interest", 0);
    await choose(view, "Fund", "Added fees", 0);
    await choose(view, RESTRICTED, "With donor restrictions");
    expect(view.queryByLabelText(WHICH)).toBeNull();
    click(view, "Check entry");
    expect(problems(view)).toEqual([refused]);
    await waitFor(() => {
      expect(document.activeElement).toBe(view.getByRole("alert"));
    });
    fireEvent.click(view.getByRole("link", { name: refused }));
    expect(document.activeElement).toBe(view.getByLabelText(RESTRICTED));
    expect(sent).not.toHaveBeenCalled();
    await choose(view, RESTRICTED, "Without donor restrictions");
    click(view, "Check entry");
    await view.findByRole("heading", { name: "Check this entry" });
  });

  it("points at the credit when only the credit is wrong", async () => {
    const view = await writing();
    type(view, "Credit", "ten", 1);
    click(view, "Check entry");
    const message = "Line 2: Enter one amount, as a debit or as a credit.";
    expect(problems(view)).toEqual([message]);
    const credit = view.getAllByLabelText("Credit")[1];
    click(view, "Check entry");
    fireEvent.click(view.getByRole("link", { name: message }));
    expect(document.activeElement).toBe(credit);
    expect(credit?.getAttribute("aria-invalid")).toBe("true");
    expect(
      view.getAllByLabelText("Debit")[1]?.getAttribute("aria-invalid"),
    ).toBe("false");
  });

  it("adds a line in the same Fund up to the limit, and removes one", async () => {
    const view = render(
      <EntryForm
        id="entry"
        writing={{ correction: null, original: null }}
        chart={chart}
        entries={shown}
        sending={{
          pending: false,
          send: vi.fn<(asked: AskedEntry) => void>(),
          stored: null,
          onStored: vi.fn<(asWritten: boolean) => void>(),
        }}
        lineLimit={3}
        onCancel={vi.fn<() => void>()}
      />,
    );

    await choose(view, "Fund", "Clean water", 1);
    expect(view.queryByRole("button", { name: /^Remove line/u })).toBeNull();
    click(view, "Add line");
    expect(document.activeElement).toBe(view.getAllByLabelText("Account")[2]);
    expect(view.getAllByLabelText("Fund")[2]?.textContent).toContain(
      "Clean water",
    );
    expect(view.queryByRole("button", { name: "Add line" })).toBeNull();
    click(view, "Remove line 1");
    expect(view.getAllByLabelText("Debit")).toHaveLength(2);
    await focused("Add line");
  });

  it("checks first, then posts exactly what was checked, and opens the entry", async () => {
    const view = await checking();
    await focused("Check this entry");

    const asked = {
      entryDate: TODAY,
      entryKind: "ordinary",
      reason: "Rent for the office.",
      reference: null,
      correction: null,
      lines: [
        {
          accountId: EXPENSE,
          fundId: FUND,
          donorRestriction: null,
          restrictionKey: null,
          expenseFunction: "program",
          activityRegion: "south_asia",
          debitCents: 12_500,
          creditCents: null,
        },
        {
          accountId: BANK,
          fundId: FUND,
          donorRestriction: null,
          restrictionKey: null,
          expenseFunction: null,
          activityRegion: null,
          debitCents: null,
          creditCents: 12_500,
        },
      ],
    };

    expect(sent.mock.calls).toEqual([
      [`${ROUTE}/preview`, { legalEntityId: ENTITY, entry: asked }],
    ]);
    const table = within(view.getByRole("table"));
    expect(table.getByText("Total, Clean water")).toBeTruthy();
    expect(table.getByText(/^Line 2 · Clean water/u)).toBeTruthy();
    expect(view.getByText(/Nothing is posted yet/u)).toBeTruthy();
    answers.entry = entry({ entryId: SECOND });
    click(view, "Post entry");
    await view.findByText("The entry was posted");
    expect(posts()).toEqual([
      {
        legalEntityId: ENTITY,
        entry: asked,
        previewSha256: SHA,
        commandId: posts()[0]?.commandId,
      },
    ]);
    expect(posts()[0]?.commandId).toMatch(UUID);
    expect(read).toHaveBeenCalledWith(
      `${ROUTE}/${SECOND}?legalEntityId=${ENTITY}`,
    );
    await focused("Entries");
    expect(view.getByText(/by Ada Finance/u)).toBeTruthy();
  });

  it("blocks a checked entry if a restore starts before posting", async () => {
    const view = await checking();
    answers.bookCheck = bookCheck("restore_check_due");
    await act(() =>
      client.invalidateQueries({
        queryKey: ["admin", "accounting", "book-check"],
      }),
    );
    const post = view.getByRole("button", { name: "Post entry" });
    await waitFor(() =>
      expect(post.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(post.getAttribute("aria-describedby")).toBe(
      view.getByText(WAITS).id,
    );
    fireEvent.click(post);
    expect(sent).toHaveBeenCalledOnce();
    click(view, "Cancel");
    expect(
      view
        .getByRole("button", { name: "Import journals" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it.each([
    [
      false,
      "amounts",
      "An entry with the same day and amounts is in the books.",
    ],
    [true, "reference", "An entry with the same reference is in the books."],
    [true, "payment", "A related payment is in the books."],
  ] as const)(
    "opens the similar booking from a refused undo, imported %s, same %s",
    async (imported, match, description) => {
      answers.check = checked({
        refusals: [
          {
            reason: "entry_replaced",
            imported,
            match,
            reference: "INV-204",
            line: null,
            fundId: null,
            entryId: SECOND,
            amountCents: null,
            reconciled: null,
          },
        ],
      });
      const view = await checking();

      const action = imported
        ? "import this run again and choose “This is a separate event”."
        : "enter it again as a new entry.";

      expect(
        view.getByText(/Correct anything left of this entry to zero/u)
          .textContent,
      ).toBe(
        `${description} Correct anything left of this entry to zero. If both are right, then ${action}`,
      );
      answers.entry = entry({ entryId: SECOND });
      click(view, "Open INV-204");
      await waitFor(() =>
        expect(read).toHaveBeenCalledWith(
          `${ROUTE}/${SECOND}?legalEntityId=${ENTITY}`,
        ),
      );
    },
  );

  it("shows all that would refuse it, offers no posting, and keeps what was typed", async () => {
    answers.check = checked({
      refusals: [
        {
          reason: "period_soft_closed",
          line: null,
          fundId: null,
          entryId: null,
          amountCents: null,
          reconciled: null,
        },
        {
          reason: "account_retired",
          line: 2,
          fundId: null,
          entryId: null,
          amountCents: null,
          reconciled: null,
        },
        {
          reason: "fund_unbalanced",
          line: null,
          fundId: FUND,
          entryId: null,
          amountCents: null,
          reconciled: null,
        },
        {
          reason: "fund_takes_no_restricted_money",
          line: 1,
          fundId: FUND,
          entryId: null,
          amountCents: null,
          reconciled: null,
        },
        {
          reason: "fund_takes_no_restricted_money",
          line: null,
          fundId: FUND,
          entryId: null,
          amountCents: null,
          reconciled: null,
        },
      ],
    });
    const view = await checking();
    const alert = within(view.getByRole("alert"));
    expect(alert.getByText("This can’t be posted yet")).toBeTruthy();
    expect(
      alert.getAllByRole("listitem").map(({ textContent }) => textContent),
    ).toEqual([
      ENTRY_REFUSED.period_soft_closed,
      `Line 2: ${ENTRY_REFUSED.account_retired}`,
      `Clean water: ${ENTRY_REFUSED.fund_unbalanced}`,
      "Line 1: Clean water holds what donors pay in fees, so it takes no restricted money.",
      "Clean water holds what donors pay in fees, so it takes no restricted money.",
    ]);
    expect(view.queryByRole("button", { name: "Post entry" })).toBeNull();
    click(view, "Change it");
    await waitFor(() => {
      expect(document.activeElement).toBe(view.getByLabelText("Date"));
    });
    expect(view.getByLabelText(REASON)).toHaveProperty(
      "value",
      "Rent for\nthe office.",
    );
    expect(view.getAllByLabelText("Debit")[0]).toHaveProperty("value", "125");
  });

  it("says before posting that a finished statement protects the date, in the words of the refusal", async () => {
    answers.check = checked({
      refusals: [
        {
          reason: "balance_is_reconciled",
          line: null,
          fundId: null,
          entryId: null,
          amountCents: null,
          reconciled: {
            bankAccount: "Operating account",
            endDate: "2026-04-30",
          },
        },
      ],
    });
    const view = await checking();

    const saved = reconciledWords({
      code: "23R01",
      details: JSON.stringify({
        bank_account: "Operating account",
        end_date: "2026-04-30",
      }),
    });

    expect(saved).toBe(
      "“Operating account” is reconciled to April 30, 2026, so nothing dated on or before that day can change its balance. Reopen that reconciliation first, or use a later date.",
    );
    expect(
      within(view.getByRole("alert"))
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent),
    ).toEqual([saved]);
    expect(view.queryByRole("button", { name: "Post entry" })).toBeNull();
  });

  it("says that the check failed, and keeps the form", async () => {
    const view = await writing();
    answers.check = failed;
    const button = view.getByRole("button", { name: "Check entry" });
    button.focus();
    fireEvent.click(button);
    await view.findByText("The entry wasn’t checked");
    expect(document.activeElement).toBe(button);
    answers.check = checked();
    click(view, "Check entry");
    await expect(
      view.findByRole("heading", { name: "Check this entry" }),
    ).resolves.toBeTruthy();
  });

  it.each([
    [
      "a person without the right",
      json({ error: "Forbidden" }, { status: 403 }),
      NOT_ALLOWED,
    ],
    [
      "books whose setup has not started",
      json({ state: "blocked", reason: "setup_not_started" }),
      ENTRY_BLOCKED.setup_not_started,
    ],
  ])("says why it can't check an entry for %s", async (_who, answer, said) => {
    const view = await writing();
    answers.check = answer;
    click(view, "Check entry");
    await view.findByText("The entry wasn’t checked");
    expect(view.getByRole("alert").textContent).toContain(said);
  });

  it("opens the matching entry and asks for a separate event before posting by hand", async () => {
    answers.check = checked({
      refusals: [
        {
          reason: "same_by_hand",
          entryId: SECOND,
          line: null,
          fundId: null,
          amountCents: null,
          reconciled: null,
        },
      ],
    });
    const view = await checking();
    expect(view.container.textContent).toContain(
      "The same day, accounts, funds and amounts are already in the books.",
    );
    expect(view.getByRole("button", { name: "Open that entry" })).toBeTruthy();
    expect(view.queryByRole("button", { name: "Post entry" })).toBeNull();
    answers.check = checked({});
    fireEvent.click(
      view.getByRole("checkbox", { name: "This is a separate event" }),
    );
    fireEvent.click(await view.findByRole("button", { name: "Post entry" }));
    await view.findByText("The entry was posted");
    expect(posts()[0]?.entry).toMatchObject({ separate: [SECOND] });
  });

  it("repeats a lost posting exactly", async () => {
    const view = await checking();
    answers.post = lost;
    click(view, "Post entry");
    await view.findByText("The entry isn’t confirmed");
    expect(view.getByText(/won’t be posted twice/u)).toBeTruthy();
    answers.post = applied;
    click(view, "Post entry");
    await view.findByText("The entry was posted");
    const [first, second] = posts();
    expect(first?.commandId).toMatch(UUID);
    expect(second).toEqual(first);
  });

  it("stops saying a lost posting isn’t confirmed after a definite refusal, and sends a new command after checking again", async () => {
    const view = await checking();
    answers.post = lost;
    click(view, "Post entry");
    await view.findByText("The entry isn’t confirmed");
    answers.post = json(
      { code: "stale", error: ENTRY_CHANGED },
      { status: 409 },
    );
    click(view, "Post entry");
    await view.findByText("The entry wasn’t posted");
    expect(view.getByText(ENTRY_CHANGED)).toBeTruthy();
    expect(view.queryByText("The entry isn’t confirmed")).toBeNull();
    expect(
      view.queryByText("An earlier try may still have gone through."),
    ).toBeNull();
    expect(view.queryByRole("button", { name: "Post entry" })).toBeNull();
    answers.post = applied;
    click(view, "Check again");
    fireEvent.click(await view.findByRole("button", { name: "Post entry" }));
    await view.findByText("The entry was posted");
    const [first, second, third] = posts();
    expect(second?.commandId).toBe(first?.commandId);
    expect(third?.commandId).not.toBe(first?.commandId);
  });

  const NEWER = "b".repeat(64);

  const lose = async (view: View) => {
    answers.post = lost;
    click(view, "Post entry");
    await view.findByText("The entry isn’t confirmed");
    answers.post = applied;
    answers.check = checked({ previewSha256: NEWER });
  };

  const checkAgain = async (view: View) => {
    click(view, "Check entry");
    fireEvent.click(await view.findByRole("button", { name: "Post entry" }));
    await view.findByText("The entry was posted");
  };

  it("shows why the new check refuses an unconfirmed entry", async () => {
    const view = await checking();
    await lose(view);
    click(view, "Cancel");
    await filling(view);
    answers.check = checked({
      previewSha256: null,
      refusals: [
        {
          reason: "account_retired",
          line: 1,
          fundId: null,
          entryId: null,
          amountCents: null,
          reconciled: null,
        },
      ],
    });
    click(view, "Check entry");
    await view.findByText("An earlier posting isn’t confirmed");
    expect(
      view.getByText("This check says the entry can’t be posted"),
    ).toBeTruthy();
    expect(
      view.getByText(`Line 1: ${ENTRY_REFUSED.account_retired}`),
    ).toBeTruthy();
    expect(view.queryByText(/Asym couldn’t check this again/)).toBeNull();
  });

  it("focuses the posting refusal when it replaces the original retry", async () => {
    const view = await checking();
    await lose(view);
    click(view, "Cancel");
    await filling(view);
    answers.check = failed;
    click(view, "Check entry");

    const retry = await view.findByRole("button", {
      name: "Try the original posting again",
    });

    answers.post = json(
      { code: "stale", error: ENTRY_CHANGED },
      { status: 409 },
    );
    retry.focus();
    fireEvent.click(retry);
    await view.findByText(ENTRY_CHANGED);
    expect(document.activeElement?.textContent).toBe(
      `The entry wasn’t posted${ENTRY_CHANGED}`,
    );
  });

  it("sends a lost entry under its first command after a newer check", async () => {
    const view = await checking();
    await lose(view);
    click(view, "Change it");
    await checkAgain(view);
    const [first, second] = posts();
    expect(second).toEqual({ ...first, previewSha256: NEWER });
  });

  it("sends it under its first command after another entry was tried and refused", async () => {
    const view = await checking();
    await lose(view);
    click(view, "Change it");
    type(view, REASON, "Another.");
    answers.post = json(
      { code: "stale", error: ENTRY_CHANGED },
      { status: 409 },
    );
    click(view, "Check entry");
    fireEvent.click(await view.findByRole("button", { name: "Post entry" }));
    await view.findByText("The entry wasn’t posted");
    answers.post = applied;
    click(view, "Change it");
    type(view, REASON, "Rent for the office.");
    await checkAgain(view);
    const [first, other, last] = posts();
    expect(other?.commandId).not.toBe(first?.commandId);
    expect(last?.commandId).toBe(first?.commandId);
  });

  it("sends it under its first command when the form was closed and filled in again", async () => {
    const view = await checking();
    await lose(view);
    click(view, "Cancel");
    await filling(view);
    await checkAgain(view);
    const [first, second] = posts();
    expect(second).toEqual({ ...first, previewSha256: NEWER });
  });

  it("remembers the separate event after losing the answer and reopening the form", async () => {
    answers.check = checked({
      refusals: [
        {
          reason: "same_by_hand",
          entryId: SECOND,
          line: null,
          fundId: null,
          amountCents: null,
          reconciled: null,
        },
      ],
    });
    const duplicate = answers.check;
    const view = await checking();
    answers.check = checked({});
    fireEvent.click(
      view.getByRole("checkbox", { name: "This is a separate event" }),
    );
    await view.findByRole("button", { name: "Post entry" });
    await lose(view);
    click(view, "Cancel");
    await filling(view);
    answers.check = duplicate;
    click(view, "Check entry");
    fireEvent.click(
      await view.findByRole("button", {
        name: "Try the original posting again",
      }),
    );
    await view.findByText("The entry was posted");
    const [first, second] = posts();
    expect(second).toEqual(first);
  });

  const turnAway = async (view: View, status: number) => {
    answers.post = json({ error: "Not now." }, { status });
    click(view, "Post entry");
    await view.findByRole("button", { name: "Check again" });
    answers.post = applied;
  };

  it.each([401, 403, 404, 429])(
    "keeps the first command of a lost entry when the next try is turned away with %i",
    async (status) => {
      const view = await checking();
      await lose(view);
      await turnAway(view, status);
      click(view, "Check again");
      await focused("Check this entry");
      fireEvent.click(await view.findByRole("button", { name: "Post entry" }));
      await view.findByText("The entry was posted");
      const [first, second, third] = posts();
      expect(second).toEqual(first);
      expect(third).toEqual({ ...first, previewSha256: NEWER });
    },
  );

  it("keeps it through a closed form and another entry in between", async () => {
    const view = await checking();
    await lose(view);
    await turnAway(view, 403);
    click(view, "Cancel");
    await filling(view);
    type(view, REASON, "Another.");
    click(view, "Check entry");
    await view.findByRole("button", { name: "Post entry" });
    await turnAway(view, 429);
    click(view, "Change it");
    type(view, REASON, "Rent for the office.");
    await checkAgain(view);
    const [first, , other, last] = posts();
    expect(other?.commandId).not.toBe(first?.commandId);
    expect(last).toEqual({ ...first, previewSha256: NEWER });
  });

  it("says when the entry was already posted after losing its answer", async () => {
    const view = await checking();
    await lose(view);
    click(view, "Cancel");
    await filling(view);
    answers.post = json({
      outcome: "exact_replay",
      legalEntityId: ENTITY,
      entryId: SECOND,
    });
    click(view, "Check entry");
    fireEvent.click(await view.findByRole("button", { name: "Post entry" }));
    await view.findByText("The entry was already posted");
    expect(view.queryByText("The entry was posted")).toBeNull();
    expect(posts()[1]).toEqual({ ...posts()[0], previewSha256: NEWER });
  });

  it.each([
    ["at once", (_view: View) => Promise.resolve()],
    [
      "after a lost answer",
      async (view: View) => {
        await lose(view);
      },
    ],
  ])(
    "posts an equal entry on purpose once the first was answered %s",
    async (_when, before) => {
      const view = await checking();
      await before(view);
      click(view, "Post entry");
      await view.findByText("The entry was posted");
      const first = posts().at(-1);
      click(view, "Back to all entries");
      await filling(view);
      await checkAgain(view);
      const second = posts().at(-1);
      expect(second).toMatchObject({ entry: first?.entry });
      expect(second?.commandId).not.toBe(first?.commandId);
    },
  );

  it("offers a retired account by name, to settle what is left on it", async () => {
    const view = await writing();
    await choose(view, "Account", "1099 Old bank (retired)", 1);
    click(view, "Check entry");
    await view.findByRole("heading", { name: "Check this entry" });
    expect(sent.mock.calls[0]?.[1]).toMatchObject({
      entry: {
        lines: [{ accountId: EXPENSE }, { accountId: OLD_BANK }],
      },
    });
  });

  it("asks to check again once something changed, and posts what it then shows", async () => {
    const view = await checking();
    answers.post = json(
      { code: "stale", error: ENTRY_CHANGED },
      { status: 409 },
    );
    click(view, "Post entry");
    await view.findByText("The entry wasn’t posted");
    expect(view.getByText(ENTRY_CHANGED)).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("Check again");
    expect(view.queryByRole("button", { name: "Post entry" })).toBeNull();
    answers.check = checked({ previewSha256: "b".repeat(64) });
    answers.post = applied;
    click(view, "Check again");
    await focused("Check this entry");
    fireEvent.click(await view.findByRole("button", { name: "Post entry" }));
    await view.findByText("The entry was posted");
    const [first, second] = posts();
    expect(second).toMatchObject({ previewSha256: "b".repeat(64) });
    expect(second?.commandId).not.toBe(first?.commandId);
  });
});

describe("AL-3702: one entry and its correction", () => {
  it("shows who imported the journal, when and with which source mapping", async () => {
    answers.entry = entry({
      journalImport: {
        source: "Gusto payroll",
        version: 3,
        importedAt: listed.postedAt,
        importedByName: "Ada Finance",
      },
    });
    const view = await opening();
    await view.findByText(/Gusto payroll · mapping version 3/u);
    expect(view.getByText("Imported").parentElement?.textContent).toContain(
      "Ada Finance",
    );
  });

  it("shows its lines, who posted it, when, and why", async () => {
    const view = await opening();
    const table = await view.findByRole("table");
    expect(table.textContent).toMatch(
      /5000 ExpensesLine 1 · Clean water · Without donor restrictions · Program · South Asia\$125\.00/u,
    );
    expect(table.textContent).toContain(
      "1000 Bank accountLine 2 · Clean water$125.00",
    );
    expect(
      view.getByRole("heading", { name: "Entry of March 5, 2026" }),
    ).toBeTruthy();
    expect(view.getByText("Rent for the office.")).toBeTruthy();
    expect(
      view
        .getByText(/by Ada Finance/u)
        .querySelector("time")
        ?.getAttribute("datetime"),
    ).toBe("2026-03-06T10:00:00Z");
    expect(view.getByText("INV-204")).toBeTruthy();
    click(view, "Back to all entries");
    await focused("Entries");
    expect(view.getByRole("list", { name: "Entries" })).toBeTruthy();
  });

  const NO_EXPENSE = {
    fundId: null,
    fundName: "Clean water",
    restrictionKey: null,
    expenseFunction: null,
    activityRegion: null,
  };

  it("says that a line is toward a missionary's support, and never whose", async () => {
    answers.entry = entry({
      origin: "source_fact",
      entryKind: "release",
      lines: [
        {
          ...NO_EXPENSE,
          ordinal: 1,
          accountNumber: "1100",
          accountName: "Clearing",
          donorRestriction: "not_applicable",
          towardMissionary: false,
          evidence: null,
          debitCents: 12_500,
          creditCents: null,
        },
        {
          ...NO_EXPENSE,
          ordinal: 2,
          debitCents: null,
          creditCents: 12_500,
          accountNumber: "4000",
          accountName: "Contributions",
          donorRestriction: "with_donor_restrictions",
          towardMissionary: true,
          evidence: null,
        },
      ],
    });
    const view = await opening();
    const table = await view.findByRole("table");
    expect(table.textContent).toContain(
      "Line 2 · Clean water · Toward a missionary’s support · With donor restrictions",
    );
    expect(table.textContent?.match(/Toward a missionary/gu)).toHaveLength(1);
  });

  it("names the gift that the team placed by the same mark as the list of restrictions", async () => {
    answers.entry = entry({
      origin: "source_fact",
      entryKind: "release",
      lines: [
        {
          ...NO_EXPENSE,
          ordinal: 1,
          accountNumber: "4000",
          accountName: "Contributions",
          fundId: FUND,
          restrictionKey: "line:1a2b3c4d-0000-4000-8000-000000000000",
          donorRestriction: "with_donor_restrictions",
          towardMissionary: false,
          evidence: null,
          debitCents: null,
          creditCents: 12_500,
        },
      ],
    });
    const view = await opening();
    const table = await view.findByRole("table");
    expect(table.textContent).toContain(
      "With donor restrictions · A gift your team placed (1a2b3c4d)",
    );
  });

  it("reverses an entry with a date from the original on, and asks for no lines", async () => {
    const view = await opening();
    fireEvent.click(await view.findByRole("button", { name: "Reverse entry" }));
    expect(view.queryByRole("button", { name: "Add line" })).toBeNull();
    type(view, "Date", "2026-03-04");
    type(view, REASON, "Booked twice.");
    click(view, "Check entry");
    expect(problems(view)).toEqual([
      "Use the date of the entry you reverse, or a later one.",
    ]);
    type(view, "Date", "2026-03-05");
    click(view, "Check entry");
    await view.findByRole("heading", { name: "Check this entry" });
    expect(sent.mock.calls[0]?.[1]).toEqual({
      legalEntityId: ENTITY,
      entry: {
        entryDate: "2026-03-05",
        entryKind: "ordinary",
        reason: "Booked twice.",
        reference: null,
        correction: "reversal",
        correctsEntryId: FIRST,
      },
    });
    click(view, "Cancel");
    await view.findByRole("button", { name: "Reverse entry" });
  });

  it("links a further entry to the one it corrects", async () => {
    const view = await opening();
    fireEvent.click(
      await view.findByRole("button", { name: "Post a correction" }),
    );
    expect(view.getByRole("form", { name: "Post a correction" })).toBeTruthy();
    await fillLines(view);
    click(view, "Check entry");
    await view.findByRole("heading", { name: "Check this entry" });
    expect(sent.mock.calls[0]?.[1]).toMatchObject({
      entry: {
        correction: "adjustment",
        correctsEntryId: FIRST,
        lines: [{ accountId: EXPENSE }, { accountId: BANK }],
      },
    });
  });

  it("offers no second correction, and leads to the one there is", async () => {
    answers.entry = entry({
      correctedBy: { entryId: SECOND, correction: "reversal" },
    });
    const view = await opening();
    await view.findByText("This entry was reversed.");
    expect(
      view.queryByRole("button", {
        name: /^(Reverse entry|Post a correction)$/u,
      }),
    ).toBeNull();
    answers.entry = entry({
      entryId: SECOND,
      correction: "reversal",
      correctsEntryId: FIRST,
    });
    click(view, "Open the reversal");
    await view.findByRole("button", { name: "Open the entry it corrects" });
    expect(read).toHaveBeenLastCalledWith(
      `${ROUTE}/${SECOND}?legalEntityId=${ENTITY}`,
    );
  });

  it("sends the correction of a source's entry to its source", async () => {
    answers.entry = entry({
      origin: "source_fact",
      reason: null,
      postedByName: null,
    });
    const view = await opening();
    await view.findByText(ENTRY_REFUSED.entry_from_source);
    expect(
      view.queryByRole("button", { name: /Reverse|correction/u }),
    ).toBeNull();
  });

  const FROM_GIFT = {
    entryKind: "release" as const,
    origin: "source_fact" as const,
    reason: "All checked.",
    reference: null,
    source: {
      event: "gift_posted" as const,
      giftEntryId: null,
      returnsEntryId: null,
      dispute: null,
      cost: null,
      payout: null,
      money: null,
      dates: null,
      contributionId: "gift-one",
      releaseId: "release-one",
      releaseSequence: 3,
    },
  };

  it("says which release posted an entry, and leads to its gift", async () => {
    answers.list = found({
      entries: [listed, { ...listed, ...FROM_GIFT, entryId: SECOND }],
    });
    answers.entry = entry(FROM_GIFT);
    const view = mount();
    await view.findByText("Rent for the office.");

    const rows = within(
      view.getByRole("list", { name: "Entries" }),
    ).getAllByRole("listitem");

    expect(
      rows.map((row) => /From a gift in release 3/u.test(row.textContent)),
    ).toEqual([false, true]);
    fireEvent.click(
      view.getAllByRole("button", { name: /^Open the entry of/u })[1] ??
        view.container,
    );

    const link = await view.findByRole("link", {
      name: "A gift in Contributions",
    });

    expect(link.getAttribute("href")).toMatch(/\/contributions\/gift-one$/u);
    expect(link.closest("dd")?.textContent).toBe(
      "A gift in Contributions, posted by release 3",
    );
  });

  it("says that a gift posted an entry when its contribution is not known", async () => {
    answers.entry = entry({
      ...FROM_GIFT,
      source: { ...FROM_GIFT.source, contributionId: null },
    });
    const view = await opening();
    await view.findByText("A gift, posted by release 3");
    expect(view.queryByRole("link")).toBeNull();
  });

  const FROM_MONEY = {
    moneyId: SECOND,
    kind: "excess" as const,
    class: null,
    amount: -4000,
    settledEntryId: null as string | null,
    undoneEntryId: null as string | null,
  };

  const FROM_REFUND = {
    ...FROM_GIFT,
    source: {
      ...FROM_GIFT.source,
      event: "refund_returned" as const,
      giftEntryId: FIRST,
      returnsEntryId: SECOND,
      dates: {
        happenedOn: "2026-01-20",
        recordedOn: "2026-02-11",
        accountingDate: "2026-02-01",
        treatment: "first_open_month" as const,
      },
    },
  };

  it("shows a failed refund with its four dates, and leads to the refund and the gift", async () => {
    answers.list = found({
      entries: [{ ...listed, ...FROM_REFUND, entryId: SECOND }],
    });
    answers.entry = entry(FROM_REFUND);
    const view = mount();
    await view.findByText(/From a failed refund in release 3/u);
    fireEvent.click(view.getByRole("button", { name: /^Open the entry of/u }));

    const link = await view.findByRole("link", {
      name: "A failed refund of a gift in Contributions",
    });

    expect(link.getAttribute("href")).toMatch(/\/contributions\/gift-one$/u);

    const facts = Object.fromEntries(
      view
        .getAllByRole("term")
        .map((term) => [
          term.textContent,
          term.nextElementSibling?.textContent,
        ]),
    );

    expect(facts).toMatchObject({
      "Money moved": "January 20, 2026",
      "Recorded in Asym": "February 11, 2026",
      "Date in your books": "February 1, 2026",
      "Date in outside accounting software":
        "None, because Asym keeps these books",
    });

    for (const [name, entryId] of [
      ["Open the entry of the gift", FIRST],
      ["Open the entry of the refund that failed", SECOND],
    ] as const) {
      click(view, name);
      await waitFor(() =>
        expect(read).toHaveBeenLastCalledWith(
          `${ROUTE}/${entryId}?legalEntityId=${ENTITY}`,
        ),
      );
      await view.findByRole("button", { name: "Open the entry of the gift" });
    }
  });

  it("says that the gift of a refund has no entry when it is from before the books", async () => {
    answers.entry = entry({
      ...FROM_REFUND,
      source: {
        ...FROM_REFUND.source,
        event: "refund",
        giftEntryId: null,
        returnsEntryId: null,
      },
    });
    const view = await opening();
    await view.findByText(
      "Its gift is from before your books opened, so it has no entry here.",
    );
    expect(
      view.queryByRole("button", { name: "Open the entry of the gift" }),
    ).toBeNull();
  });

  it("shows the end of a dispute, leads to the step before it, and says what is above the gift", async () => {
    const source = {
      ...FROM_REFUND.source,
      event: "dispute_won" as const,
      dispute: { disputed: 10_000, ofTheGift: 6000, aboveTheGift: 4000 },
    };

    answers.entry = entry({ ...FROM_REFUND, source });
    const view = await opening();
    await view.findByRole("link", {
      name: "A won dispute of a gift in Contributions",
    });
    expect(view.getByText("Date in the dispute")).toBeTruthy();
    expect(
      view.getByText(
        "$100.00 was disputed. $40.00 of it was above what was left of this gift, so it isn’t in this entry.",
      ),
    ).toBeTruthy();
    click(view, "Open the entry before this one in the dispute");
    await waitFor(() =>
      expect(read).toHaveBeenLastCalledWith(
        `${ROUTE}/${SECOND}?legalEntityId=${ENTITY}`,
      ),
    );
    cleanup();
    client.clear();
    answers.entry = entry({
      ...FROM_REFUND,
      source: {
        ...source,
        dispute: { disputed: 6000, ofTheGift: 6000, aboveTheGift: 0 },
      },
    });
    const whole = await opening();
    await whole.findByText("Date in the dispute");
    expect(whole.queryByText(/was disputed/u)).toBeNull();
  });

  const fromCost = (cost: { bookedBefore: number; whole: number }) => ({
    ...FROM_GIFT,
    source: {
      ...FROM_REFUND.source,
      event: "processor_cost" as const,
      giftEntryId: null,
      returnsEntryId: null,
      contributionId: null,
      cost: { componentId: "txn_one", class: "charge" as const, ...cost },
    },
  });

  it("shows the entry of a fee with its date and its release, and speaks of no gift", async () => {
    const posted = fromCost({ bookedBefore: 0, whole: 320 });
    answers.list = found({
      entries: [{ ...listed, ...posted, entryId: SECOND }],
    });
    answers.entry = entry(posted);
    const view = mount();
    await view.findByText(/From a fee of the payment processor in release 3/u);
    fireEvent.click(view.getByRole("button", { name: /^Open the entry of/u }));
    await view.findByText("Fee for a payment, posted by release 3");
    expect(
      view.getByText("Date of the fee").nextElementSibling?.textContent,
    ).toBe("January 20, 2026");

    for (const other of [
      "Money moved",
      "What changed",
      "Its gift is from before your books opened, so it has no entry here.",
    ]) {
      expect(view.queryByText(other)).toBeNull();
    }

    expect(view.queryByRole("link")).toBeNull();
    expect(view.getByText(ENTRY_REFUSED.entry_from_source)).toBeTruthy();
  });

  it("says from what to what the payment processor changed a fee", async () => {
    answers.entry = entry(fromCost({ bookedBefore: 320, whole: 350 }));
    const view = await opening();
    const changed = await view.findByText("What changed");
    expect(changed.nextElementSibling?.textContent).toBe(
      "The payment processor changed this fee: from $3.20, already in your books, to $3.50.",
    );
  });

  const fromMoney = (
    event: "money_settled" | "money_taken_back" | "money_returned",
    money: Partial<NonNullable<typeof FROM_MONEY>> = {},
    contributionId: string | null = "gift-one",
  ) => ({
    ...FROM_GIFT,
    source: {
      ...FROM_REFUND.source,
      event,
      giftEntryId: null,
      returnsEntryId: null,
      contributionId,
      money: { ...FROM_MONEY, ...money },
    },
  });

  it("shows what a person decided about money that no gift explains", async () => {
    const posted = fromMoney("money_settled");
    answers.list = found({
      entries: [{ ...listed, ...posted, entryId: SECOND }],
    });
    answers.entry = entry(posted);
    const view = mount();
    await view.findByText(
      /From a decision about money at your payment processor in release 3/u,
    );
    fireEvent.click(view.getByRole("button", { name: /^Open the entry of/u }));

    const link = await view.findByRole("link", {
      name: "Part of a dispute that was above its gift, $40.00",
    });

    expect(link.getAttribute("href")).toMatch(/\/contributions\/gift-one$/u);
    expect(view.getByText("It happened").nextElementSibling?.textContent).toBe(
      "January 20, 2026",
    );
    expect(
      view.getByText(
        "Your team decided what this money was. To change it, take it back under “Refunds and disputes”, in “Decided so far”.",
      ),
    ).toBeTruthy();
    expect(
      view.queryByText(
        "Its gift is from before your books opened, so it has no entry here.",
      ),
    ).toBeNull();
    expect(view.queryByRole("button", { name: /undo|undid/u })).toBeNull();
  });

  it.each([
    [
      "money_settled",
      { undoneEntryId: SECOND },
      "Your team decided what this money was. Another entry undid it since.",
      "Open the entry that undid it",
    ],
    [
      "money_taken_back",
      { amount: 4000, settledEntryId: SECOND },
      "This took a decision back. The money waits again, under “Waiting for your decision”, unless your team decided again.",
      "Open the entry it undoes",
    ],
    [
      "money_returned",
      { amount: 4000, settledEntryId: SECOND },
      "The money moved back, so this undoes what your team had decided about it.",
      "Open the entry it undoes",
    ],
  ] as const)(
    "leads from %s to its other entry",
    async (event, money, told, button) => {
      answers.entry = entry(fromMoney(event, money, null));
      const view = await opening();
      await view.findByText(told);
      expect(view.queryByRole("link")).toBeNull();
      click(view, button);
      await waitFor(() =>
        expect(read).toHaveBeenLastCalledWith(
          `${ROUTE}/${SECOND}?legalEntityId=${ENTITY}`,
        ),
      );
    },
  );

  const fromPayout = (
    event: "payout_left" | "payout_arrived" | "payout_returned",
    leftEntryId: string | null,
  ) => ({
    ...FROM_GIFT,
    source: {
      ...FROM_REFUND.source,
      event,
      giftEntryId: null,
      returnsEntryId: null,
      contributionId: null,
      payout: {
        payoutId: "po_one",
        amount: 16_702,
        leftEntryId,
        byHand: false,
        because: null,
        undoesEntryId: null,
        takenBackEntryId: null,
        takeBack: null,
        takeBackProblem: null,
      },
    },
  });

  it.each([
    [
      "payout_left",
      "payout that left your payment processor",
      "Left your payment processor",
    ],
    [
      "payout_arrived",
      "payout that arrived at your bank",
      "Arrived, says your payment processor",
    ],
    ["payout_returned", "payout that came back", "Came back"],
  ] as const)(
    "shows the entry of a step of a payout with its day, and leads to the payout (%s)",
    async (event, name, day) => {
      const posted = fromPayout(event, null);
      answers.list = found({
        entries: [{ ...listed, ...posted, entryId: SECOND }],
      });
      answers.entry = entry(posted);
      const view = mount();
      await view.findByText(new RegExp(`From a ${name} in release 3`, "u"));
      fireEvent.click(
        view.getByRole("button", { name: /^Open the entry of/u }),
      );

      const link = await view.findByRole("link", {
        name: `A ${name} of $167.02`,
      });

      expect(link.getAttribute("href")).toContain("payout=po_one");
      expect(link.parentElement?.textContent).toContain("posted by release 3");
      expect(view.getByText(day).nextElementSibling?.textContent).toBe(
        "January 20, 2026",
      );
      expect(view.queryByText("Money moved")).toBeNull();
      expect(
        view.queryByText(
          "Its gift is from before your books opened, so it has no entry here.",
        ),
      ).toBeNull();
      expect(view.getByText(ENTRY_REFUSED.entry_from_source)).toBeTruthy();
      expect(
        view.queryByRole("button", { name: "Open the entry of when it left" }),
      ).toBeNull();
    },
  );

  it("leads from the arrival of a payout to the entry of when it left", async () => {
    answers.entry = entry(fromPayout("payout_arrived", SECOND));
    const view = await opening();
    await view.findByRole("button", { name: "Open the entry of when it left" });
    answers.entry = entry({
      ...fromPayout("payout_left", null),
      entryId: SECOND,
    });
    click(view, "Open the entry of when it left");
    await expect(
      view.findByText("Left your payment processor"),
    ).resolves.toBeTruthy();
  });

  it("says that the entry could not load, and loads it again on request", async () => {
    answers.entry = failed;
    const view = await opening();
    await view.findByText("This entry couldn’t load");
    answers.entry = entry();
    click(view, "Try again");
    await expect(view.findByRole("table")).resolves.toBeTruthy();
  });
});

describe("AL-3702: what an expense was for, and where", () => {
  const optionsOf = async (view: View, label: string) => {
    await act(async () => {
      fireEvent.click(view.getByLabelText(label));
    });
    const options = await within(document.body).findAllByRole("option");

    return options.map(({ textContent }) => textContent);
  };

  const starting = async (extra: Partial<AccountingEntries> = {}) => {
    answers.list = found(extra);
    const view = mount();
    await view.findByText("Rent for the office.");
    click(view, "New entry");

    return view;
  };

  const helpOf = (view: View, label: string) => {
    const field = view.getByLabelText(label);

    return (field.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.querySelector(`[id="${id}"]`)?.textContent)
      .join(" ");
  };

  it("asks both for an expense account only, with nothing chosen", async () => {
    const view = await starting();
    expect(view.queryByLabelText(PURPOSE)).toBeNull();
    await choose(view, "Account", "1000 Bank account");
    expect(view.queryByLabelText(PURPOSE)).toBeNull();
    expect(view.queryByLabelText(PLACE)).toBeNull();
    await choose(view, "Account", "5000 Expenses");
    expect(view.getByLabelText(PURPOSE).textContent).toContain(
      "Choose an answer",
    );
    expect(view.getByLabelText(PLACE).textContent).toContain("Choose a place");
    expect(helpOf(view, PURPOSE)).toMatch(/Divide a shared cost/u);
  });

  it("offers the four purposes", async () => {
    const view = await starting();
    await choose(view, "Account", "5000 Expenses");
    await expect(optionsOf(view, PURPOSE)).resolves.toEqual([
      PROGRAM,
      "Management: running the organization",
      "Fundraising: asking for support",
      "Shared cost: serves several of these, to divide later",
    ]);
  });

  it("offers the United States and the ten regions, saying what is easily mistaken", async () => {
    const view = await starting();
    await choose(view, "Account", "5000 Expenses");
    const options = await optionsOf(view, PLACE);
    expect(options).toHaveLength(11);
    expect(options[0]).toMatch(/^United States \(.*Puerto Rico.*Guam/u);
    expect(options).toContain("North America (Canada and Mexico)");
    expect(options).toContain("Europe (with Iceland and Greenland)");
  });

  it("keeps the note about the territories in the list, not in the answer", async () => {
    const view = await starting();
    await choose(view, "Account", "5000 Expenses");
    await choose(view, PLACE, /^United States \(.*Guam/u);
    expect(view.getByLabelText(PLACE).textContent).toContain("United States");
    expect(view.getByLabelText(PLACE).textContent).not.toContain("Guam");
  });

  it.each([
    ["where_the_work_was_done", /counts the place where the work was done/u],
    ["where_the_money_was_sent", /counts the place where the money was sent/u],
    [
      "not_decided",
      /hasn’t decided.*Choose United States only if both the work and the money were there.*Anything else has to wait/u,
    ],
  ] as const)("shows the rule %s beside the place", async (rule, said) => {
    const view = await starting({ activityLocation: rule });
    await choose(view, "Account", "5000 Expenses");
    expect(helpOf(view, PLACE)).toMatch(said);
  });

  it("names what is missing, and points at it", async () => {
    const view = await starting();
    await choose(view, "Account", "5000 Expenses");
    click(view, "Check entry");
    expect(problems(view)).toEqual(
      expect.arrayContaining([
        "Line 1: Say what this expense was for.",
        "Line 1: Say where the activity was.",
      ]),
    );
    expect(problems(view).join(" ")).not.toContain("Line 2: Say");
    fireEvent.click(
      view.getByRole("link", { name: "Line 1: Say where the activity was." }),
    );
    expect(document.activeElement).toBe(view.getByLabelText(PLACE));
    expect(helpOf(view, PLACE)).toContain("Say where the activity was.");
    expect(sent).not.toHaveBeenCalled();
  });

  it("sends no answers for an account that is no longer an expense", async () => {
    const view = await writing();
    await choose(view, "Account", "1099 Old bank (retired)", 0);
    expect(view.queryByLabelText(PURPOSE)).toBeNull();
    click(view, "Check entry");
    await view.findByRole("heading", { name: "Check this entry" });
    expect(sent.mock.calls[0]?.[1]).toMatchObject({
      entry: {
        lines: [
          { accountId: OLD_BANK, expenseFunction: null, activityRegion: null },
          { accountId: BANK },
        ],
      },
    });
  });

  it("starts an added expense line with the answers of the last one, where they can be seen", async () => {
    const view = await writing();
    click(view, "Add line");
    expect(view.getAllByLabelText(PURPOSE)).toHaveLength(1);
    await choose(view, "Account", "5000 Expenses", 2);
    expect(view.getAllByLabelText(PURPOSE)[1]?.textContent).toContain(PROGRAM);
    expect(view.getAllByLabelText(PLACE)[1]?.textContent).toContain(
      "South Asia",
    );
    await choose(view, PLACE, "Antarctica", 1);
    click(view, "Add line");
    await choose(view, "Account", "5000 Expenses", 3);
    expect(view.getAllByLabelText(PLACE)[2]?.textContent).toContain(
      "Antarctica",
    );
  });

  it.each(["Post a correction", "Reverse entry"])(
    "shows the lines of the entry it corrects beside “%s”",
    async (action) => {
      const view = await opening();
      fireEvent.click(await view.findByRole("button", { name: action }));

      const original = view.getByRole("region", {
        name: "The entry you correct",
      });

      expect(original.textContent).toContain("Program · South Asia");
    },
  );

  it("says which line waits for the rule about activity abroad", async () => {
    answers.check = checked({
      refusals: [
        {
          reason: "activity_rule_not_decided",
          line: 1,
          fundId: null,
          entryId: null,
          amountCents: null,
          reconciled: null,
        },
      ],
    });
    const view = await checking();
    expect(view.getByRole("alert").textContent).toContain(
      `Line 1: ${ENTRY_REFUSED.activity_rule_not_decided}`,
    );
  });
});

describe("AL-3702: the amount of a line", () => {
  const line = {
    key: "1",
    accountId: "",
    fundId: "",
    donorRestriction: "",
    restrictionKey: "",
    onlyTakesOut: false,
    expenseFunction: "",
    activityRegion: "",
    debit: "",
    credit: "",
  };

  it.each([
    ["1.05", "", { debitCents: 105, creditCents: null }],
    ["", "2", { debitCents: null, creditCents: 200 }],
    [
      "99,999,999,999.99",
      "",
      { debitCents: 9_999_999_999_999, creditCents: null },
    ],
    ["100000000000", "", null],
    ["", "", null],
    ["0", "", null],
    ["1", "1", null],
    ["-1", "", null],
  ])("reads debit “%s” and credit “%s”", (debit, credit, amounts) => {
    expect(amountsOf({ ...line, debit, credit })).toEqual(amounts);
  });
});

test("offers journal imports beside New entry to a person who can manage the books", async () => {
  const view = mount();
  await view.findByText("Rent for the office.");
  click(view, "Import journals");
  expect(view.getByLabelText("Journal source")).toBeTruthy();
  await view.findByRole("button", { name: "Gusto payroll" });
  expect(view.getByLabelText("CSV file")).toBeTruthy();
  expect(view.getByText(/names of workers/iu)).toBeTruthy();
});

test.each([true, false])(
  "reuses matches, sends totals without names, and retries a lost posting with the same command when payments are hidden %s",
  async (hidden) => {
    paymentQueries.mockReturnValue(hidden);
    const view = mount();
    await view.findByText("Rent for the office.");
    click(view, "Import journals");

    const bytes = new TextEncoder().encode(
      [
        "Date,Reference,Account,Fund,Function,Amount,Worker,Note",
        "2026-04-01,PR42,cost,A,P,100,Anna,Smith",
        "2026-04-01,PR42,cost,A,P,50,Beth,Smith",
        "2026-04-01,PR42,cash,A,,-150,,",
      ].join("\n"),
    );

    const file = new File([bytes], "pay.csv");
    Object.defineProperty(file, "arrayBuffer", {
      value: () => Promise.resolve(bytes.buffer),
    });
    type(view, "Journal source", "Gusto");
    fireEvent.change(view.getByLabelText("CSV file"), {
      target: { files: [file] },
    });
    answers.post = json({
      outcome: "mapping",
      version: 2,
      setBy: FIRST,
      setAt: "2026-03-01T12:00:00Z",
      mapping: {
        columns: {
          date: "Date",
          reference: "Reference",
          account: "Account",
          fund: "Fund",
          purpose: "Function",
          amount: "Amount",
        },
        accounts: { cost: EXPENSE, cash: BANK },
        funds: { A: FUND },
        functions: { P: "program" },
      },
    });
    click(view, "Choose columns");

    await view.findByText(/Using mapping version 2/u);

    if (hidden) {
      await view.findByText(/ask someone who records them to import it/u);
    } else {
      await view.findByLabelText("Payment for row 4");
      await choose(view, "Payment for row 4", "Another payment");
    }

    expect(view.queryByLabelText("Payment for row 4") === null).toBe(hidden);
    await waitFor(() => expect(view.queryByText("Check 721")).toBeNull());
    answers.post = json({ outcome: "ready", version: 3, preview: SHA });
    click(view, "Check journals");
    const post = await view.findByRole("button", { name: "Post all journals" });

    answers.bookCheck = bookCheck("restore_check_due");
    await act(() =>
      client.invalidateQueries({
        queryKey: ["admin", "accounting", "book-check"],
      }),
    );
    await waitFor(() =>
      expect(post.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(post.getAttribute("aria-describedby")).toBe(
      view.getByText(WAITS).id,
    );
    fireEvent.click(post);
    expect(sent).toHaveBeenCalledTimes(2);
    answers.bookCheck = bookCheck(null);
    await act(() =>
      client.invalidateQueries({
        queryKey: ["admin", "accounting", "book-check"],
      }),
    );
    await waitFor(() =>
      expect(post.getAttribute("aria-disabled")).not.toBe("true"),
    );
    expect(JSON.stringify(sent.mock.calls)).not.toMatch(
      /Anna|Beth|Smith|Worker/u,
    );
    expect(sent.mock.calls[1]?.[1]).toMatchObject({
      request: {
        action: "preview",
        file: {
          version: 2,
          journals: [
            {
              reference: "PR42",
              lines: [{ cents: 15_000 }, { cents: -15_000 }],
            },
          ],
        },
      },
    });
    answers.post = lost;
    click(view, "Post all journals");
    await view.findByText(/couldn’t confirm the posting/u);
    answers.post = json({
      outcome: "exact_replay",
      version: 3,
      entries: [{ entryId: FIRST, turnId: null, reference: "PR42" }],
    });
    click(view, "Post all journals");
    await view.findByRole("button", { name: "Open PR42" });
    expect(sent.mock.calls[2]).toEqual(sent.mock.calls[3]);
    expect(
      view.queryByRole("button", { name: "Post all journals" }),
    ).toBeNull();
  },
);

test("remembers a journal after Cancel and another check", async () => {
  paymentQueries.mockReturnValue(true);
  const view = mount();

  for (const repeat of [false, true]) {
    await view.findByText("Rent for the office.");
    click(view, "Import journals");

    const bytes = new TextEncoder().encode(
      [
        "Date,Reference,Account,Fund,Function,Amount,Worker,Note",
        "2026-04-01,PR42,cost,A,P,100,Anna,Smith",
        "2026-04-01,PR42,cost,A,P,50,Beth,Smith",
        "2026-04-01,PR42,cash,A,,-150,,",
      ].join("\n"),
    );

    const file = new File([bytes], "pay.csv");
    Object.defineProperty(file, "arrayBuffer", {
      value: () => Promise.resolve(bytes.buffer),
    });
    type(view, "Journal source", "Gusto");
    fireEvent.change(view.getByLabelText("CSV file"), {
      target: { files: [file] },
    });
    answers.post = json({
      outcome: "mapping",
      version: 2,
      setBy: FIRST,
      setAt: "2026-03-01T12:00:00Z",
      mapping: {
        columns: {
          date: "Date",
          reference: "Reference",
          account: "Account",
          fund: "Fund",
          purpose: "Function",
          amount: "Amount",
        },
        accounts: { cost: EXPENSE, cash: BANK },
        funds: { A: FUND },
        functions: { P: "program" },
      },
    });
    click(view, "Choose columns");

    await view.findByText(/Using mapping version 2/u);

    await view.findByText(/ask someone who records them to import it/u);
    answers.post = json({
      outcome: "ready",
      version: 3,
      preview: repeat ? "b".repeat(64) : SHA,
    });
    click(view, "Check journals");
    const post = await view.findByRole("button", { name: "Post all journals" });
    answers.post = repeat
      ? json({
          outcome: "exact_replay",
          version: 3,
          entries: [{ entryId: FIRST, turnId: null, reference: "PR42" }],
        })
      : lost;
    fireEvent.click(post);

    if (!repeat) {
      await view.findByText(/couldn’t confirm the posting/u);
      click(view, "Cancel");
    }
  }

  const postRequest = z.object({ action: z.literal("post") });
  await view.findByText(
    "These entries already stand. Nothing more was posted.",
  );

  const ids = sent.mock.calls
    .filter(([, body]) => postRequest.safeParse(body.request).success)
    .map(([, body]) => body.commandId);

  expect(ids).toHaveLength(2);
  expect(new Set(ids).size).toBe(1);
});

test("discards employee codes after changing the column and never sends the file name", async () => {
  const view = mount();
  await view.findByText("Rent for the office.");
  click(view, "Import journals");

  const bytes = new TextEncoder().encode(
    [
      "Date,Reference,Employee,GL,Fund,Function,Amount",
      "2026-04-01,PR42,Anna Smith,cost,A,P,100",
      "2026-04-01,PR42,Beth Jones,cost,A,P,50",
      "2026-04-01,PR42,Net pay,cash,A,Ignore,-150",
    ].join("\n"),
  );

  const file = new File([bytes], "pay Anna Smith.csv");
  Object.defineProperty(file, "arrayBuffer", {
    value: () => Promise.resolve(bytes.buffer),
  });
  type(view, "Journal source", "Gusto");
  fireEvent.change(view.getByLabelText("CSV file"), {
    target: { files: [file] },
  });
  answers.post = json({
    outcome: "mapping",
    version: 0,
    mapping: null,
    setBy: null,
    setAt: null,
  });
  click(view, "Choose columns");
  await view.findByLabelText("Account");
  await choose(view, "Account", "Employee");
  await choose(view, "Account for Anna Smith", "5000 Expenses");
  await choose(view, "Account", "GL");

  const pick = async (label: string, id: string) =>
    await choose(view, label, id);

  const expense = "5000 Expenses";
  fireEvent.click(view.getByLabelText("Account for cost"));
  const menu = within(document.body);
  const choice = await menu.findByRole("option", { name: expense });
  expect(
    menu.queryByRole("option", { name: /Bills to pay|Contributions/u }),
  ).toBeNull();
  await act(async () => {
    fireEvent.pointerDown(choice);
    fireEvent.click(choice);
  });
  await pick("Account for cash", "1000 Bank account");
  await pick("Fund for A", "Clean water");
  await pick("Function for P", "Program");
  expect(view.queryByLabelText("Function for Ignore")).toBeNull();
  expect(view.queryByText(/named any payments/u)).toBeNull();
  await view.findByLabelText("Payment for row 4");
  expect(
    view
      .getByRole("button", { name: "Check journals" })
      .hasAttribute("disabled"),
  ).toBe(true);
  await choose(view, "Payment for row 4", "Check 721");
  click(view, /Show entry type/u);
  await choose(view, "Entry type", "Adjusting");
  expect(view.getByText("Give a reason for this entry.")).toBeTruthy();
  type(view, "Reason for this entry", "Year-end correction");
  answers.post = json({
    outcome: "refused",
    problems: [
      {
        row: 2,
        reason: "same_journal",
        entryId: FIRST,
        entryReference: "INV-204",
      },
    ],
  });
  click(view, "Check journals");
  fireEvent.click(
    await view.findByRole("checkbox", { name: /This is a separate event/u }),
  );

  answers.post = json({ outcome: "ready", version: 1, preview: SHA });
  click(view, "Check journals");
  await view.findByRole("button", { name: "Post all journals" });
  expect(sent.mock.calls.at(-1)?.[1]).toMatchObject({
    request: {
      file: {
        journals: [
          {
            kind: "adjusting",
            separate: [{ entryId: FIRST }],
            reason: "Year-end correction",
          },
        ],
      },
    },
  });
  expect(JSON.stringify(sent.mock.calls)).toContain(FIRST);
  expect(
    view.getByText(/ignored on lines that are not expenses/u),
  ).toBeTruthy();
  expect(JSON.stringify(sent.mock.calls)).not.toMatch(
    /Anna|Beth|Smith|Employee|\.csv/u,
  );
}, 30_000);

test("offers restrictions on an interest line and names the entry that still stands", async () => {
  const view = mount();
  await view.findByText("Rent for the office.");
  click(view, "Import journals");
  await view.findByRole("button", { name: "Gusto payroll" });
  click(view, "Gusto payroll");

  const bytes = new TextEncoder().encode(
    [
      "Date,Reference,Account,Fund,Amount",
      "2026-03-05,INV-204,cash,A,50",
      "2026-03-05,INV-204,income,A,-50",
    ].join("\n"),
  );

  const file = new File([bytes], "interest.csv");
  Object.defineProperty(file, "arrayBuffer", {
    value: () => Promise.resolve(bytes.buffer),
  });
  fireEvent.change(view.getByLabelText("CSV file"), {
    target: { files: [file] },
  });
  answers.post = json({
    outcome: "mapping",
    version: 1,
    setBy: FIRST,
    setAt: listed.postedAt,
    mapping: {
      columns: {
        date: "Date",
        reference: "Reference",
        account: "Account",
        fund: "Fund",
        purpose: "Function",
        amount: "Amount",
      },
      accounts: { cash: BANK, income: INTEREST.accountId },
      funds: { A: FUND },
      functions: {},
    },
  });
  click(view, "Choose columns");
  await view.findByLabelText("Did donors restrict it?");
  await choose(view, "Did donors restrict it?", "With donor restrictions");
  await view.findByLabelText("Which restriction does it belong to?");
  await choose(view, "Which restriction does it belong to?", /New wells/u);
  answers.post = json({ outcome: "ready", preview: SHA, version: 1 });
  click(view, "Check journals");
  await view.findByRole("button", { name: "Post all journals" });
  expect(view.getByText(/New wells/u)).toBeTruthy();
  expect(view.queryByText(new RegExp(SHA, "u"))).toBeNull();
  click(view, "Change choices");
  answers.post = json({
    outcome: "refused",
    problems: [
      {
        row: 2,
        reason: "correction_stands",
        balance: [{ accountId: BANK, fundId: FUND, cents: 4000 }],
        entryId: FIRST,
        entryReference: "INV-204",
        entryDate: "2026-03-05",
      },
    ],
  });
  click(view, "Check journals");
  await view.findByRole("button", { name: /Open INV-204.*2026-03-05/u });
  expect(sent.mock.calls.at(-1)?.[1]).toMatchObject({
    request: {
      action: "preview",
      file: {
        journals: [
          {
            lines: [
              { cents: 5000 },
              { restriction: "with_donor_restrictions", restrictionKey: SHA },
            ],
          },
        ],
      },
    },
  });
  click(view, /Open INV-204/u);
  await view.findByText("INV-204");
  click(view, "Back to import");
  await view.findByText(/Using mapping version 1/u);
  expect(view.getByText(/Post a correction.*opposite/iu)).toBeTruthy();
  expect(view.getByText(/40\.00/u)).toBeTruthy();
  expect(view.getByText(/New wells/u)).toBeTruthy();
}, 30_000);

const dayRun = async (amount: number) => {
  const view = mount();
  await view.findByText("Rent for the office.");
  click(view, "Import journals");
  type(view, "Journal source", "Gusto");

  const bytes = new TextEncoder().encode(
    [
      "Date,Account,Fund,Function,Amount",
      `2026-04-01,cost,A,P,${amount}`,
      `2026-04-01,cash,A,,-${amount}`,
    ].join("\n"),
  );

  const file = new File([bytes], "office.csv");
  Object.defineProperty(file, "arrayBuffer", {
    value: () => Promise.resolve(bytes.buffer),
  });
  fireEvent.change(view.getByLabelText("CSV file"), {
    target: { files: [file] },
  });
  answers.post = json({
    outcome: "mapping",
    version: 1,
    setBy: FIRST,
    setAt: listed.postedAt,
    mapping: {
      columns: {
        date: "Date",
        account: "Account",
        fund: "Fund",
        purpose: "Function",
        amount: "Amount",
      },
      accounts: { cost: EXPENSE, cash: BANK },
      funds: { A: FUND },
      functions: { P: "program" },
    },
  });
  click(view, "Choose columns");
  await view.findByText(/Using mapping version 1/u);

  return view;
};

test.each(["exact_replay", "already_imported"] as const)(
  "can name another group after %s without paying twice",
  async (outcome) => {
    const view = await dayRun(50);
    answers.post = json(
      outcome === "exact_replay"
        ? {
            outcome,
            version: 1,
            entries: [
              { reference: "2026-04-01", entryId: FIRST, turnId: null },
            ],
          }
        : {
            outcome: "refused",
            problems: [
              {
                reason: outcome,
                row: 2,
                entryId: FIRST,
                entryReference: "2026-04-01",
              },
            ],
          },
    );
    await waitFor(() =>
      expect(
        view
          .getByRole("button", { name: "Check journals" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    click(view, "Check journals");

    const question = await view.findByRole("checkbox", {
      name: /Is this another run of 1 April/u,
    });

    expect(view.queryByRole("alert")).toBeNull();
    expect(
      view
        .getByRole("button", { name: "Check journals" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(question);
    type(view, "Short name for this run", "Field");
    answers.post = json({ outcome: "ready", version: 1, preview: SHA });
    await waitFor(() =>
      expect(
        view
          .getByRole("button", { name: "Check journals" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    click(view, "Check journals");
    await view.findByRole("button", { name: "Post all journals" });
    expect(sent.mock.calls.at(-1)?.[1]).toMatchObject({
      request: { file: { journals: [{ reference: "2026-04-01 Field" }] } },
    });
  },
  30_000,
);

test("checks booked bank lines first and asks only for runs still missing", async () => {
  paymentState = "booked";
  const view = await dayRun(150);
  await view.findByText(/Already booked in entry PR-17/u);
  expect(view.queryByLabelText("Payment for row 3")).toBeNull();
  answers.post = json({ outcome: "ready", version: 1, preview: SHA });
  click(view, "Check journals");
  await view.findByLabelText("Payment for row 3");

  const status = view.getByText(
    "Answer the question about a payment below, then check again.",
  );

  expect(status.getAttribute("role")).toBe("status");
  expect(status.parentElement).toBe(
    view.getByRole("heading", { name: "Import journals" }).parentElement,
  );
  expect(view.queryByRole("button", { name: "Post all journals" })).toBeNull();
  await choose(view, "Payment for row 3", "Another payment");
  expect(status.isConnected).toBe(false);
  click(view, "Check journals");
  await view.findByRole("button", { name: "Post all journals" });
}, 30_000);

test("warns about a possible payment but lets Finance identify a separate withdrawal", async () => {
  paymentState = "possible";
  const view = await dayRun(150);
  await view.findByText(/may already be booked in entry PR-17/iu);
  await choose(view, "Payment for row 3", "Check 721");
  answers.post = json({
    outcome: "refused",
    problems: [
      {
        reason: "payment_booked",
        row: 2,
        entryId: SECOND,
        entryReference: "PR-17",
        possible: true,
      },
    ],
  });
  click(view, "Check journals");

  const separate = await view.findByRole("checkbox", {
    name: /This is a separate event/u,
  });

  expect(view.getByRole("alert").textContent).toMatch(/may already be booked/u);
  fireEvent.click(separate);
  type(view, "Reason for this entry", "Different bank reference");
  answers.post = json({ outcome: "ready", version: 1, preview: SHA });
  click(view, "Check journals");
  await view.findByRole("button", { name: "Post all journals" });
  expect(sent.mock.calls.at(-1)?.[1]).toMatchObject({
    request: {
      file: {
        journals: [
          {
            separate: [{ entryId: SECOND }],
            lines: [{ cents: 15_000 }, { factId: FIRST }],
          },
        ],
      },
    },
  });
}, 30_000);

test("asks once about 60 bank lines, leaves out old runs and sends only the chosen days", async () => {
  paymentState = "booked";
  const view = mount();
  await view.findByText("Rent for the office.");
  click(view, "Import journals");
  type(view, "Journal source", "Gusto");

  const rows = Array.from({ length: 60 }, (_worker, i) => [
    `2026-04-01,cost,A,P,${100 + i}`,
    `2026-04-01,cash,A,,-${100 + i}`,
  ]).flat();

  const bytes = new TextEncoder().encode(
    [
      "Date,Account,Fund,Function,Amount",
      ...rows,
      "2026-04-02,cost,A,P,5",
      "2026-04-02,cash,A,,-5",
      "2026-04-03,cost,A,P,4",
      "2026-04-03,cash,A,,-4",
    ].join("\n"),
  );

  const file = new File([bytes], "many.csv");
  Object.defineProperty(file, "arrayBuffer", {
    value: () => Promise.resolve(bytes.buffer),
  });
  fireEvent.change(view.getByLabelText("CSV file"), {
    target: { files: [file] },
  });
  answers.post = json({
    outcome: "mapping",
    version: 1,
    setBy: FIRST,
    setAt: listed.postedAt,
    mapping: {
      columns: {
        date: "Date",
        account: "Account",
        fund: "Fund",
        purpose: "Function",
        amount: "Amount",
      },
      accounts: { cost: EXPENSE, cash: BANK },
      funds: { A: FUND },
      functions: { P: "program" },
    },
  });
  click(view, "Choose columns");
  await view.findByText(/Already booked in entry PR-17/u);
  expect(paymentQueries).toHaveBeenCalledOnce();
  expect(view.getByText(/Already booked in entry PR-17/u)).toBeTruthy();
  expect(view.queryByLabelText(/Payment for row/u)).toBeNull();
  answers.post = json({
    outcome: "refused",
    problems: [
      {
        row: 122,
        reason: "already_imported",
        entryId: FIRST,
        entryReference: "2026-04-02",
      },
    ],
  });
  click(view, "Check journals");
  await view.findByRole("button", { name: /Open 2026-04-02/u });
  await view.findByLabelText("Payment for row 103");
  await choose(view, "Payment for row 103", "Another payment");
  fireEvent.click(
    view.getByRole("checkbox", { name: /Leave out 2026-04-03/u }),
  );
  answers.post = json({
    outcome: "refused",
    problems: [
      {
        row: 2,
        reason: "reference_changed",
        differenceKind: "lines",
        entryId: FIRST,
        entryReference: "2026-04-01",
      },
    ],
  });
  await waitFor(() =>
    expect(
      view
        .getByRole("button", { name: "Check journals" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  click(view, "Check journals");

  const nextRun = await view.findByRole("checkbox", {
    name: /Is this another run of 1 April/u,
  });

  expect(view.getByRole("alert").textContent).toContain(
    "A run with different details is in the books for this day. If this is the same run with new amounts, open that entry and reverse it first. If it is another run, give it a name below.",
  );
  fireEvent.click(nextRun);
  type(view, "Short name for this run", "Field staff");
  answers.post = json({ outcome: "ready", version: 1, preview: SHA });
  await waitFor(() =>
    expect(
      view
        .getByRole("button", { name: "Check journals" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  click(view, "Check journals");
  await view.findByRole("button", { name: "Post all journals" });
  expect(sent.mock.calls.at(-1)?.[1]).toMatchObject({
    request: { file: { journals: [{ reference: "2026-04-01 Field staff" }] } },
  });
}, 30_000);

test.each(["stay", "change"])(
  "remembers exactly the shown entries when the lines %s",
  async (when) => {
    const view = mount();
    await view.findByText("Rent for the office.");
    click(view, "Import journals");

    const bytes = new TextEncoder().encode(
      [
        "Date,Reference,Account,Fund,Function,Amount",
        "2026-04-01,PR42,cost,A,P,99",
        "2026-04-01,PR42,cash,A,,-99",
      ].join("\n"),
    );

    const file = new File([bytes], "pay.csv");
    Object.defineProperty(file, "arrayBuffer", {
      value: () => Promise.resolve(bytes.buffer),
    });
    type(view, "Journal source", "Gusto");
    fireEvent.change(view.getByLabelText("CSV file"), {
      target: { files: [file] },
    });
    answers.post = json({
      outcome: "mapping",
      version: 0,
      mapping: null,
      setBy: null,
      setAt: null,
    });
    click(view, "Choose columns");
    await view.findByLabelText("Account for cost");
    await choose(view, "Account for cost", "5000 Expenses");
    await choose(view, "Account for cash", "1000 Bank account");
    await choose(view, "Fund for A", "Clean water");
    await choose(view, "Function for P", "Program");
    answers.post = json({
      outcome: "refused",
      problems: [
        {
          row: 2,
          reason: "same_journal",
          entryId: FIRST,
          entryReference: "INV-204",
          entryDate: "2026-04-01",
        },
        { row: 2, reason: "same_journal", entryReference: "PR41" },
      ],
    });
    await waitFor(() =>
      expect(
        view
          .getByRole("button", { name: "Check journals" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    click(view, "Check journals");
    await view.findByText(/Compare with PR41 in this file/u);
    fireEvent.click(
      await view.findByRole("checkbox", { name: /This is a separate event/u }),
    );
    type(view, "Reason for this entry", "Office rent");

    if (when === "change") {
      await choose(view, "Function for P", "Management");
    }

    answers.post = json({ outcome: "ready", version: 1, preview: SHA });
    await waitFor(() =>
      expect(
        view
          .getByRole("button", { name: "Check journals" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    click(view, "Check journals");
    await view.findByRole("button", { name: "Post all journals" });
    const last = JSON.stringify(sent.mock.calls.at(-1)?.[1]);
    expect(last.includes('"separate"')).toBe(when === "stay");
    expect(last.includes(FIRST)).toBe(when === "stay");
    expect(last.includes('{"reference":"PR41"}')).toBe(when === "stay");
    expect(
      view.container.textContent?.includes("Separate from PR41 in this file"),
    ).toBe(when === "stay");
    expect(
      view.container.textContent?.includes(
        "Separate from entry INV-204 of 1 April",
      ),
    ).toBe(when === "stay");
  },
  30_000,
);

test("does not suggest reversing an old run for a payment question", async () => {
  const { journalWords } =
    await import("../../../../../apps/admin/app/(app)/accounting/journal-words");

  expect(
    journalWords({
      row: 2,
      reason: "reference_changed",
      differenceKind: "payment",
    }),
  ).not.toMatch(/Reverse the incorrect entry/u);
});
