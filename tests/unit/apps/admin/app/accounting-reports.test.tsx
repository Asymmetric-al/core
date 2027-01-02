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
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NOTICE } from "../../../../../apps/admin/app/(app)/accounting/book-check-words";
import ReportsPage from "../../../../../apps/admin/app/(app)/accounting/reports/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  ACCOUNTING_AUTHORITIES,
  accountingSourceSchema,
} from "../../../../../packages/api/src/admin/accounting/answer";
import type { EntryDetail } from "../../../../../packages/api/src/admin/accounting/entries-answer";
import { REPORT_REFUSED } from "../../../../../packages/api/src/admin/accounting/reports-answer";
import type { AccountingReport } from "../../../../../packages/api/src/admin/accounting/reports-answer";
import { HELD_BOOKS } from "./accounting-book-check-fixture";
import { ENTITY } from "./accounting-chart-fixture";
import {
  ENTRY,
  GAPS,
  GENERAL,
  MONTHS,
  MOVED,
  REFUND_LINES,
  REFUND_LINES_REST,
  REPORT,
  WORKER,
} from "./accounting-reports-fixture";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const ROUTE = "/api/admin/accounting";

const PAGE = "/accounting/reports";

const CONTRIBUTION = "88888888-8888-4888-8888-888888888888";

const ENTRY_DETAIL: EntryDetail = {
  entryId: ENTRY,
  origin: "source_fact",
  entryKind: "ordinary",
  entryDate: "2026-02-10",
  amountCents: 3000,
  reason: null,
  reference: "RF-7",
  correction: null,
  correctsEntryId: null,
  source: {
    event: "gift_posted",
    giftEntryId: null,
    returnsEntryId: null,
    dispute: null,
    cost: null,
    payout: null,
    money: null,
    dates: null,
    contributionId: CONTRIBUTION,
    releaseId: "77777777-7777-4777-8777-777777777777",
    releaseSequence: 4,
  },
  postedAt: "2026-02-11T10:00:00Z",
  postedByName: null,
  lines: [],
  funds: [],
  legalEntityId: ENTITY,
  correctedBy: null,
  contentSha256: "0".repeat(64),
};

type Answer = (url: URL) => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const reading = (extra: Partial<AccountingReport> = {}) =>
  json({ state: "found", report: { ...REPORT, ...extra } });

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const doorway = json({
  state: "found",
  doorway: {
    view: "ready_for_accounting",
    legalEntity: { id: ENTITY, name: "Quiet Org Inc." },
    setup: {
      status: "started",
      revision: 1,
      startedAt: "2026-01-02T10:00:00Z",
    },
    freshness: { observedAt: "2026-04-10T10:05:00Z", basis: "projection" },
    authorities: ACCOUNTING_AUTHORITIES,
    sources: accountingSourceSchema.shape.source.options.map((source) => ({
      source,
      status: "ready",
    })),
  },
});

const usual = {
  capabilities: ["accounting.view", "accounting.manage_setup"],
  doorway,
  report: reading(),
  gaps: json({ gaps: GAPS }),
  lines: ((url) =>
    json({
      page: url.searchParams.has("afterEntryId")
        ? REFUND_LINES_REST
        : REFUND_LINES,
    })(url)) satisfies Answer,
  entry: json({ entry: ENTRY_DETAIL }),
  bookCheck: json({ state: "blocked", reason: "setup_not_started" }),
};

const answers = { ...usual };

const asked = vi.fn<(path: string, query: Record<string, string>) => void>();

const visited = vi.fn<(how: "push" | "replace", href: string) => void>();

let visit: (href: string) => void = () => undefined;

const answerTo = (path: string): Answer => {
  switch (path) {
    case ROUTE: {
      return answers.doorway;
    }

    case `${ROUTE}/reports`: {
      return answers.report;
    }

    case `${ROUTE}/book-check`: {
      return answers.bookCheck;
    }

    case `${ROUTE}/reports/gaps`: {
      return answers.gaps;
    }

    case `${ROUTE}/reports/lines`: {
      return answers.lines;
    }

    case `${ROUTE}/entries/${ENTRY}`: {
      return answers.entry;
    }

    default: {
      return json({ user: { id: "staff", email: "staff@example.test" } });
    }
  }
};

let client: QueryClient;

configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => {
  Object.assign(answers, usual);
  asked.mockReset();
  visited.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("fetch", (given: string) => {
    const url = new URL(given, "http://localhost");
    asked(url.pathname, Object.fromEntries(url.searchParams));

    return answerTo(url.pathname)(url);
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Address({ at, children }: { at: string; children: ReactNode }) {
  const [href, setHref] = useState(at);
  const url = new URL(href, "http://localhost");

  useEffect(() => {
    visit = setHref;
  }, []);

  const router = useMemo((): AppRouterInstance => {
    const go = (how: "push" | "replace") => (next: string) => {
      visited(how, next);
      setHref(next);
    };

    return {
      push: go("push"),
      replace: go("replace"),
      back() {},
      forward() {},
      refresh() {},
      prefetch() {},
      experimental_gesturePush() {},
      bfcacheId: "",
    };
  }, []);

  return (
    <AppRouterContext value={router}>
      <PathnameContext value={url.pathname}>
        <SearchParamsContext value={url.searchParams}>
          {children}
        </SearchParamsContext>
      </PathnameContext>
    </AppRouterContext>
  );
}

const show = (query = "") => {
  const initialState = createMCBootstrapState({
    userId: "staff",
    tenantId: "11111111-1111-4111-8111-111111111111",
    email: "staff@example.test",
    role: "finance",
    capabilities: answers.capabilities,
  });

  return render(
    <QueryClientProvider client={client}>
      <MCProvider initialState={initialState}>
        <Address at={`${PAGE}${query}`}>
          <ReportsPage />
        </Address>
      </MCProvider>
    </QueryClientProvider>,
  );
};

const spoken = (element: Element) => {
  const copy = document.createElement("div");
  copy.innerHTML = element.innerHTML;

  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
    hidden.remove();
  }

  return copy.textContent;
};

const REFUNDS = "bbbbbbbb-0000-4000-8000-000000004900";

function rowOf(table: HTMLElement, name: RegExp | string) {
  const row = within(table).getByRole("rowheader", { name }).closest("tr");

  if (!row) {
    throw new Error(`Expected the row ${String(name)}`);
  }

  return within(row);
}

const amounts = (table: HTMLElement, row: RegExp | string) =>
  rowOf(table, row)
    .getAllByRole("cell")
    .map((cell) => spoken(cell).replace(/, show the lines of .*/u, ""));

const tableOf = async (view: ReturnType<typeof show>, name: RegExp | string) =>
  await view.findByRole("table", { name });

const askedFor = (path: string) =>
  asked.mock.calls
    .filter(([one]) => one === `${ROUTE}${path}`)
    .map(([, query]) => query);

const openFigure = (table: HTMLElement, name: RegExp | string) =>
  fireEvent.click(within(table).getByRole("button", { name }));

const POSITION = "?report=financial-position&through=2026-03-01";

const ACTIVITIES = "?report=activities&through=2026-03-01";

describe("AL-3702: the reports of the books kept in Asym", () => {
  it("says above a readable report that the books wait for a check", async () => {
    answers.bookCheck = json({ state: "found", check: HELD_BOOKS });
    const view = show();
    await tableOf(view, /^Trial balance/u);
    await view.findByText(NOTICE);
    expect(
      view.getByRole("link", { name: "Go to the check" }).getAttribute("href"),
    ).toBe("/accounting");
  });

  it("shows the trial balance, with earlier years on a line of their own", async () => {
    const view = show();
    const table = await tableOf(view, /^Trial balance/u);

    expect(
      view.getByRole("heading", { level: 2, name: /Trial balance/u }),
    ).toBeTruthy();
    expect(view.getByText("Quiet Org Inc.")).toBeTruthy();
    expect(view.getByText(/^As of March 31, 2026/u)).toBeTruthy();

    for (const [row, debit, credit] of [
      [/^1000 Checking/u, "$1,050.00", ""],
      [/^2500 Borrowed/u, "", "$200.00"],
      [/^4000 Contributions/u, "", "$500.00"],
      [/^4900 Refunds/u, "$50.00", ""],
      [/^5000 Expenses/u, "$300.00", ""],
      ["Earlier years’ activity, without donor restrictions", "", "$200.00"],
      ["Total", "$2,100.00", "$2,100.00"],
    ] as const) {
      expect(amounts(table, row), String(row)).toEqual([debit, credit]);
    }

    expect(
      within(
        within(table).getByRole("rowheader", { name: /^5000/u }),
      ).getByText("Retired"),
    ).toBeTruthy();
    expect(within(table).queryByText(/Travel/u)).toBeNull();
    expect(view.getByText(/^2 accounts .* aren’t shown/u)).toBeTruthy();
    expect(view.getByText(/posts no closing entries/u)).toBeTruthy();
  });

  it("shows the financial position, with loans, designations and their shortfall", async () => {
    const view = show(POSITION);
    const table = await tableOf(view, /^Financial position/u);

    for (const [row, amount] of [
      [/^1000 Checking/u, "$1,050.00"],
      ["Total cash", "$1,550.00"],
      ["Total assets", "$1,550.00"],
      ["Total liabilities", "$0.00"],
      ["Without donor restrictions", "$1,300.00"],
      ["Set aside by the board: Building", "$1,500.00"],
      ["Short of what the board set aside", "$200.00"],
      ["With donor restrictions", "$250.00"],
      ["Total net assets", "$1,550.00"],
      ["Total liabilities and net assets", "$1,550.00"],
    ] as const) {
      expect(amounts(table, row), String(row)).toEqual([amount]);
    }

    expect(
      within(table).queryByRole("rowheader", { name: "Other assets" }),
    ).toBeNull();

    const loans = await tableOf(view, /^Loans between funds/u);
    expect(amounts(loans, "General")).toEqual(["$200.00", "$0.00"]);
    expect(amounts(loans, /^A missionary’s fund/u)).toEqual([
      "$0.00",
      "$200.00",
    ]);
    expect(view.queryByText(/doesn’t accept what Asym counts/u)).toBeNull();
  });

  it("shows what loans between funds don’t cancel out", async () => {
    const [bank, ...others] = REPORT.figures;

    answers.report = reading({
      figures: bank
        ? [{ ...bank, beforeCents: 70_000 }, ...others].map((held) =>
            held.accountId.endsWith("1500")
              ? { ...held, debitCents: 50_000 }
              : held,
          )
        : [],
    });
    const view = show(POSITION);
    const table = await tableOf(view, /^Financial position/u);
    expect(amounts(table, "Loans between funds that don’t match")).toEqual([
      "$300.00",
    ]);
    expect(amounts(table, "Total assets")).toEqual(["$1,550.00"]);
    expect(view.queryByText(/cancel each other out, so/u)).toBeNull();
    expect(
      view.getByText(/don’t cancel each other out.*in the total assets/u),
    ).toBeTruthy();

    openFigure(table, /, show the lines of Total assets$/u);
    await view.findByRole("dialog", { name: "Total assets" });
    expect(askedFor("/reports/lines").at(-1)?.accountRoles).toBe(
      "bank,processor_clearing,due_from_other_funds,due_to_other_funds",
    );
  });

  it("keeps loans that cancel each other out from the lines of the total assets", async () => {
    const view = show(POSITION);
    const table = await tableOf(view, /^Financial position/u);
    expect(view.getByText(/cancel each other out, so/u)).toBeTruthy();

    openFigure(table, /, show the lines of Total assets$/u);
    await view.findByRole("dialog", { name: "Total assets" });
    expect(askedFor("/reports/lines").at(-1)?.accountRoles).toBe(
      "bank,processor_clearing",
    );
  });

  it("counts accounts of loans repaid to nothing among those it doesn’t show", async () => {
    const view = show(POSITION);
    await expect(
      view.findByText(/^1 account has nothing to show here/u),
    ).resolves.toBeTruthy();

    cleanup();
    client.clear();
    answers.report = reading({
      figures: REPORT.figures.map((held) => {
        const lent = held.accountId.endsWith("1500");
        const borrowed = held.accountId.endsWith("2500");

        return lent || borrowed
          ? { ...held, debitCents: 20_000, creditCents: 20_000 }
          : held;
      }),
    });
    const repaid = show(POSITION);
    await expect(
      repaid.findByText(/^3 accounts have nothing to show here/u),
    ).resolves.toBeTruthy();
    expect(
      repaid.queryByRole("table", { name: /^Loans between funds/u }),
    ).toBeNull();
  });

  it.each([
    ["not_accepted", /doesn’t accept what Asym counts as cash/u],
    ["not_decided", /hasn’t decided whether it accepts/u],
  ] as const)(
    "says beside cash when what counts is %s",
    async (cash, words) => {
      answers.report = reading({ cashDefinition: cash });
      const view = show(POSITION);
      await expect(view.findByText(words)).resolves.toBeTruthy();
    },
  );

  it("shows the activities in three columns, and the funds that add up to them", async () => {
    const view = show(ACTIVITIES);
    const table = await tableOf(view, /^Activities/u);

    expect(view.getByText(/^January 2026 through March 2026/u)).toBeTruthy();

    for (const [row, ...columns] of [
      [/^4000 Contributions/u, "$500.00", "$0.00", "$500.00"],
      [/^4900 Refunds/u, "minus $50.00", "$0.00", "minus $50.00"],
      ["Total income", "$450.00", "$0.00", "$450.00"],
      [/^4800 Released/u, "$150.00", "minus $150.00", "$0.00"],
      ["Total program", "$150.00", "$0.00", "$150.00"],
      ["Total management and general", "$120.00", "$0.00", "$120.00"],
      ["Total shared costs not yet divided", "$30.00", "$0.00", "$30.00"],
      ["Total expenses", "$300.00", "$0.00", "$300.00"],
      ["Change in net assets", "$300.00", "minus $150.00", "$150.00"],
      ["Net assets at the start", "$1,000.00", "$400.00", "$1,400.00"],
      ["Net assets at the end", "$1,300.00", "$250.00", "$1,550.00"],
    ] as const) {
      expect(amounts(table, row), String(row)).toEqual(columns);
    }

    const netAssets = within(table)
      .getByRole("rowheader", { name: "Net assets" })
      .closest("tbody");

    expect(within(netAssets ?? table).queryByText("Total expenses")).toBeNull();

    const funds = await tableOf(view, /^Each fund/u);
    expect(amounts(funds, "General")).toEqual([
      "$450.00",
      "$150.00",
      "$300.00",
      "$1,300.00",
    ]);
    expect(amounts(funds, /^A missionary’s fund/u)).toEqual([
      "$0.00",
      "$150.00",
      "minus $150.00",
      "$250.00",
    ]);
    expect(amounts(funds, "All funds")).toEqual([
      "$450.00",
      "$300.00",
      "$150.00",
      "$1,550.00",
    ]);
  });

  it("shows what was released for each fund when a fund’s sum isn’t zero", async () => {
    const view = show(ACTIVITIES);

    const columns = async (from: ReturnType<typeof show>) =>
      within(await tableOf(from, /^Each fund/u))
        .getAllByRole("columnheader")
        .map((head) => head.textContent);

    await expect(columns(view)).resolves.toEqual([
      "Fund",
      "Income",
      "Expenses",
      "Change",
      "Net assets at the end",
    ]);

    cleanup();
    client.clear();
    answers.report = reading({
      figures: REPORT.figures.map((held) =>
        held.accountId.endsWith("4800") && held.creditCents > 0
          ? { ...held, fundId: GENERAL }
          : held,
      ),
    });
    const across = show(ACTIVITIES);
    await expect(columns(across)).resolves.toEqual([
      "Fund",
      "Income",
      "Released from donor restrictions",
      "Expenses",
      "Change",
      "Net assets at the end",
    ]);
    const funds = await tableOf(across, /^Each fund/u);
    expect(amounts(funds, "General").slice(0, 4)).toEqual([
      "$450.00",
      "$150.00",
      "$150.00",
      "$450.00",
    ]);
    expect(amounts(funds, /^A missionary’s fund/u).slice(0, 4)).toEqual([
      "$0.00",
      "minus $150.00",
      "$150.00",
      "minus $300.00",
    ]);
    expect(amounts(funds, "All funds").slice(0, 4)).toEqual([
      "$450.00",
      "$0.00",
      "$300.00",
      "$150.00",
    ]);
  });

  it("shows money that moved between funds with each fund, and leaves the totals of the organization as they were", async () => {
    const before = show(ACTIVITIES);
    const totals = ["Total income", "Total expenses", "Change in net assets"];
    const table = await tableOf(before, /^Activities/u);
    const were = totals.map((row) => amounts(table, row));
    cleanup();
    client.clear();

    answers.report = json({ state: "found", report: MOVED });
    const view = show(ACTIVITIES);
    const whole = await tableOf(view, /^Activities/u);
    expect(totals.map((row) => amounts(whole, row))).toEqual(were);
    expect(within(whole).queryByText(/Moved between/u)).toBeNull();

    const funds = await tableOf(view, /^Each fund/u);

    for (const [row, moved] of [
      ["General", "minus $80.00"],
      [/^A missionary’s fund/u, "$80.00"],
      ["All funds", "$0.00"],
    ] as const) {
      expect(amounts(funds, row)[1], String(row)).toBe(moved);
    }

    cleanup();
    client.clear();
    const one = show(`${ACTIVITIES}&fund=${GENERAL}`);
    const general = await tableOf(one, /^Activities.*General/u);
    expect(within(general).getByText("Moved between funds")).toBeTruthy();
    expect(amounts(general, /^4950 Moved between Funds/u)).toEqual([
      "minus $80.00",
      "$0.00",
      "minus $80.00",
    ]);
  });

  it("keeps the figures of one fund at an address without its name", async () => {
    const view = show(`${ACTIVITIES}&fund=${GENERAL}`);
    const table = await tableOf(view, /^Activities.*General/u);
    expect(amounts(table, "Total expenses")).toEqual([
      "$150.00",
      "$0.00",
      "$150.00",
    ]);
    expect(view.queryByRole("table", { name: /^Each fund/u })).toBeNull();
  });

  it("says that a fund has nothing in the report instead of showing zeros", async () => {
    const view = show(`${ACTIVITIES}&fund=${ENTRY}`);
    await expect(
      view.findByText(/This fund has nothing in your books/u),
    ).resolves.toBeTruthy();
    expect(view.queryByRole("table")).toBeNull();
  });

  it("puts the months it chose into the address without asking twice", async () => {
    const view = show();
    await tableOf(view, /^Trial balance/u);
    await waitFor(() =>
      expect(visited).toHaveBeenCalledWith(
        "replace",
        `${PAGE}?entity=${ENTITY}&report=trial-balance&through=2026-03-01`,
      ),
    );
    expect(askedFor("/reports")).toEqual([{ legalEntityId: ENTITY }]);

    const links = within(view.getByRole("navigation", { name: "Reports" }));

    expect(
      links
        .getByRole("link", { name: "Trial balance" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(
      links
        .getByRole("link", { name: "Activities by fund" })
        .getAttribute("href"),
    ).toBe(`${PAGE}?entity=${ENTITY}&report=activities&through=2026-03-01`);
    expect(
      view
        .getByRole("link", { name: "Back to Accounting" })
        .getAttribute("href"),
    ).toBe("/accounting");
  });

  it("reads the months the address names", async () => {
    const view = show(`${ACTIVITIES}&from=2026-02-01`);
    await tableOf(view, /^Activities/u);
    expect(askedFor("/reports")).toEqual([
      {
        legalEntityId: ENTITY,
        firstMonth: "2026-02-01",
        lastMonth: "2026-03-01",
      },
    ]);
    expect(askedFor("/reports/gaps")).toEqual([
      { legalEntityId: ENTITY, lastMonth: "2026-03-01" },
    ]);
  });

  it("says on its face that it is a working report, and why", async () => {
    const view = show();
    await expect(view.findByText("Working report")).resolves.toBeTruthy();
    const why = view.getByRole("note", { name: /This is a working report/u });

    for (const words of [
      "Still open: January 2026, February 2026 and March 2026.",
      "Soft closed only: December 2025.",
      "Changed since the hard close: November 2025.",
    ]) {
      expect(within(why).getByText(words)).toBeTruthy();
    }
  });

  it("is no working report once every month it holds is hard closed", async () => {
    answers.report = reading({
      months: MONTHS.map((month) => ({
        ...month,
        state: month.periodStart <= "2026-03-01" ? "hard_closed" : "open",
        outOfDate: false,
      })),
    });
    const view = show();
    await tableOf(view, /^Trial balance/u);
    expect(view.queryByText(/working report/iu)).toBeNull();
    expect(view.getByText(/isn’t an issued statement/u)).toBeTruthy();
  });

  it("distinguishes an earlier report without a fee count from a report with no fees waiting", async () => {
    const {
      feesNotReleased: _fees,
      payoutsNotReleased: _payouts,
      placedGiftsNotDecided: _placed,
      ...earlier
    } = GAPS;

    answers.gaps = json({ gaps: earlier });
    const view = show();
    await view.findByText(
      "This report doesn’t say how many processing fees are waiting.",
    );
    expect(view.queryByText(/^0 processing fees/u)).toBeNull();

    cleanup();
    client.clear();
    answers.gaps = json({ gaps: { ...GAPS, feesNotReleased: 0 } });
    const current = show();
    await current.findByText(/^3 gifts aren’t released/u);
    expect(
      current.queryByText(/how many processing fees are waiting/u),
    ).toBeNull();
  });

  it("distinguishes a missing payout count from a report with no payouts waiting", async () => {
    const {
      payoutsNotReleased: _payouts,
      placedGiftsNotDecided: _placed,
      ...earlier
    } = GAPS;

    answers.gaps = json({ gaps: earlier });
    const view = show();
    await view.findByText(
      "This report doesn’t say how many payouts are waiting.",
    );
    expect(view.getByText(/^2 processing fees aren’t released/u)).toBeTruthy();

    cleanup();
    client.clear();
    answers.gaps = json({ gaps: { ...GAPS, payoutsNotReleased: 0 } });
    const current = show();
    await current.findByText(/^3 gifts aren’t released/u);
    expect(current.queryByText(/how many payouts are waiting/u)).toBeNull();
    expect(current.queryByText(/payouts aren’t fully released/u)).toBeNull();
  });

  it("distinguishes an earlier report from one with no placed gifts waiting", async () => {
    const { placedGiftsNotDecided: _placed, ...earlier } = GAPS;
    answers.gaps = json({ gaps: earlier });
    const view = show();
    await view.findByText(
      "This report doesn’t say how many gifts your team placed are waiting for a decision.",
    );
    expect(view.getByText(/^3 payouts aren’t fully released/u)).toBeTruthy();

    cleanup();
    client.clear();
    answers.gaps = json({ gaps: { ...GAPS, placedGiftsNotDecided: 0 } });
    const current = show();
    await current.findByText(/^3 gifts aren’t released/u);
    expect(current.queryByText(/gifts your team placed/u)).toBeNull();
  });

  it("lists what Asym knows to be missing, and never claims to be complete", async () => {
    const view = show();

    const missing = await view.findByRole("region", {
      name: "What this report may be missing",
    });

    for (const words of [
      /^3 gifts aren’t released to these books yet/u,
      /^1 posted gift was refunded, disputed, voided or corrected, and these books don’t show all of that yet\. Release refunds and disputes under “Refunds and disputes”\. Asym can’t record corrections yet, or a dispute that isn’t listed there\./u,
      /^2 sets of donor terms aren’t decided yet/u,
      /^4 gifts your team placed aren’t decided yet, so they wait\. Decide them at the end of “Donor terms”\./u,
      /^1 gift can’t be decided under “Donor terms”, because its fund became a missionary’s after it was given\. It keeps waiting\./u,
      /^Shared costs of 1 month aren’t divided yet/u,
      /^2 processing fees aren’t released to these books yet/u,
      /^3 payouts aren’t fully released to these books yet/u,
      /which place counts for activity abroad/u,
      /can’t know about anything nobody recorded/u,
    ]) {
      await expect(within(missing).findByText(words)).resolves.toBeTruthy();
    }

    cleanup();
    client.clear();
    answers.gaps = lost;
    const again = show();
    await expect(
      again.findByText("This list couldn’t load"),
    ).resolves.toBeTruthy();
    expect(again.queryByText(/^0 gifts/u)).toBeNull();
  });

  it("lists the same gaps for books approved at zero as for books opened with balances", async () => {
    const listed = async (openingRecorded: boolean) => {
      answers.gaps = json({ gaps: { ...GAPS, openingRecorded } });

      const missing = await show().findByRole("region", {
        name: "What this report may be missing",
      });

      await within(missing).findByText(/^3 gifts aren’t released/u);

      const words = within(missing)
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent);

      cleanup();
      client.clear();

      return words;
    };

    const withBalances = await listed(true);

    await expect(listed(false)).resolves.toEqual(withBalances);
  });

  it("lists no gaps for books nobody approved, and says Asym doesn’t keep them", async () => {
    answers.report = json({ state: "books_not_started" });
    const view = show();
    await expect(
      view.findByText("Asym doesn’t keep these books"),
    ).resolves.toBeTruthy();
    expect(
      view.queryByRole("region", { name: "What this report may be missing" }),
    ).toBeNull();
    expect(askedFor("/reports/gaps")).toEqual([]);
  });

  it("says when entries came in since, and reads the report again when asked", async () => {
    answers.gaps = json({ gaps: { ...GAPS, entries: 11 } });
    const view = show("?through=2026-03-01");
    await expect(
      view.findByText(/^2 entries came in since this report was read/u),
    ).resolves.toBeTruthy();
    answers.report = reading({ mark: { entryId: ENTRY, entries: 11 } });
    fireEvent.click(view.getByRole("button", { name: "Read again" }));
    await waitFor(() =>
      expect(view.queryByText(/came in since this report/u)).toBeNull(),
    );
    expect(askedFor("/reports")).toHaveLength(2);
    expect(document.activeElement).toBe(
      view.getByRole("heading", { level: 2, name: /Trial balance/u }),
    );
  });

  it("opens a figure into its lines, all of them, and a line into its entry", async () => {
    const view = show(ACTIVITIES);
    const table = await tableOf(view, /^Activities/u);

    fireEvent.click(
      within(table).getByRole("button", {
        name: "minus $50.00, show the lines of 4900 Refunds, total",
      }),
    );

    const lines = await view.findByRole("dialog", {
      name: /4900 Refunds, total/u,
    });

    await expect(within(lines).findByText(/^2 lines/u)).resolves.toBeTruthy();
    expect(askedFor("/reports/lines")).toEqual([
      {
        legalEntityId: ENTITY,
        lastMonth: "2026-03-01",
        firstDay: "2026-01-01",
        markEntryId: ENTRY,
        markEntries: "9",
        accountId: REFUNDS,
      },
    ]);
    expect(within(lines).queryByText(/doesn’t add up/u)).toBeNull();

    fireEvent.click(
      within(lines).getByRole("button", { name: "Show more lines" }),
    );
    await expect(
      within(lines).findByText(/A missionary’s fund/u),
    ).resolves.toBeTruthy();
    expect(askedFor("/reports/lines")[1]).toMatchObject({
      afterEntryId: ENTRY,
      afterOrdinal: "1",
    });
    expect(
      within(lines).queryByRole("button", { name: "Show more lines" }),
    ).toBeNull();

    fireEvent.click(
      within(lines).getByRole("button", {
        name: "Open the entry of February 10, 2026, line 1",
      }),
    );
    await expect(within(lines).findByText("RF-7")).resolves.toBeTruthy();
    expect(
      within(lines)
        .getByRole("link", { name: "A gift in Contributions" })
        .getAttribute("href"),
    ).toBe(`/contributions/${CONTRIBUTION}`);
    expect(
      within(lines).queryByRole("button", { name: "Reverse entry" }),
    ).toBeNull();
    fireEvent.click(
      within(lines).getByRole("button", { name: "Back to the lines" }),
    );
    await expect(within(lines).findByText(/^2 lines/u)).resolves.toBeTruthy();
  });

  it("closes an opened figure when another report stands in its place, and keeps it closed", async () => {
    answers.report = (url) =>
      reading({
        firstMonth: url.searchParams.get("firstMonth") ?? "2026-01-01",
      })(url);
    const view = show(ACTIVITIES);
    await tableOf(view, /^Activities.*January 2026 through March 2026/u);
    act(() => visit(`${PAGE}${ACTIVITIES}&from=2026-02-01`));
    openFigure(
      await tableOf(view, /^Activities.*February 2026 through March 2026/u),
      /4900 Refunds, total$/u,
    );
    await view.findByRole("dialog");

    act(() => visit(`${PAGE}${ACTIVITIES}`));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    await tableOf(view, /^Activities.*January 2026 through March 2026/u);

    act(() => visit(`${PAGE}${ACTIVITIES}&from=2026-02-01`));
    await tableOf(view, /^Activities.*February 2026 through March 2026/u);
    expect(view.queryByRole("dialog")).toBeNull();
  });

  it("closes an opened figure when the same months are read with new figures", async () => {
    const view = show(ACTIVITIES);
    openFigure(await tableOf(view, /^Activities/u), /4900 Refunds, total$/u);
    await view.findByRole("dialog");
    answers.report = reading({ mark: { entryId: ENTRY, entries: 11 } });
    await act(() =>
      client.refetchQueries({
        predicate: ({ queryKey }) => queryKey.includes("report"),
      }),
    );
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  });

  it("names the purpose of an expense account that serves several", async () => {
    const view = show(ACTIVITIES);
    const table = await tableOf(view, /^Activities/u);

    const names = within(table)
      .getAllByRole("button")
      .map((button) => spoken(button).replace(/^.*show the lines of /u, ""));

    expect(new Set(names).size).toBe(names.length);
    openFigure(table, /5000 Expenses, management and general, total$/u);
    await expect(
      view.findByRole("dialog", {
        name: "5000 Expenses, management and general, total",
      }),
    ).resolves.toBeTruthy();
  });

  it("opens a balance on the unusual side as it was shown, with its side", async () => {
    answers.report = reading({
      figures: REPORT.figures.map((held) =>
        held.accountId.endsWith("1200")
          ? { ...held, creditCents: 70_000 }
          : held,
      ),
    });
    const view = show();
    const table = await tableOf(view, /^Trial balance/u);
    expect(amounts(table, /^1200/u)).toEqual(["", "$200.00"]);
    openFigure(table, /1200 Payment processor$/u);
    const lines = await view.findByRole("dialog", { name: /^1200/u });
    expect(within(lines).getByText(/^\$200\.00 credit$/u)).toBeTruthy();
    expect(within(lines).queryByText(/-\$200/u)).toBeNull();
  });

  it("offers to read the report again where the lines tell of newer entries, and the page learns of them", async () => {
    const view = show(ACTIVITIES);
    const table = await tableOf(view, /^Activities/u);
    await view.findByText(/^3 gifts/u);
    expect(view.queryByText("New entries came in")).toBeNull();

    answers.lines = json({ page: { ...REFUND_LINES, newer: 2 } });
    answers.gaps = json({ gaps: { ...GAPS, entries: 11 } });
    openFigure(table, /4900 Refunds, total$/u);
    const lines = await view.findByRole("dialog");
    await expect(
      within(lines).findByText(/^2 entries came in since/u),
    ).resolves.toBeTruthy();
    await expect(view.findByText("New entries came in")).resolves.toBeTruthy();

    answers.report = reading({ mark: { entryId: ENTRY, entries: 11 } });
    fireEvent.click(
      within(lines).getByRole("button", { name: "Read the report again" }),
    );
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(view.queryByText("New entries came in")).toBeNull(),
    );
    expect(askedFor("/reports")).toHaveLength(2);
    expect(document.activeElement).toBe(
      view.getByRole("heading", { level: 2, name: /Activities/u }),
    );
  });

  it.each([
    [undefined, undefined],
    [undefined, 0],
    [0, undefined],
  ])(
    "leaves month changes unknown for revisions %s and %s",
    async (report, lines) => {
      answers.report = reading({ periodRevision: report });
      answers.lines = json({
        page: { ...REFUND_LINES, periodRevision: lines },
      });
      const view = show(ACTIVITIES);
      openFigure(await tableOf(view, /^Activities/u), /4900 Refunds, total$/u);
      const details = within(await view.findByRole("dialog"));
      await details.findByText(/^2 lines/u);
      expect(
        details.getByText(
          "Asym can’t tell whether a month was closed or reopened",
        ),
      ).toBeTruthy();
      expect(details.queryByText("A month was closed or reopened")).toBeNull();
    },
  );

  it("can compare two month revisions of zero", async () => {
    answers.report = reading({ periodRevision: 0 });
    answers.lines = json({ page: { ...REFUND_LINES, periodRevision: 0 } });
    const view = show(ACTIVITIES);
    openFigure(await tableOf(view, /^Activities/u), /4900 Refunds, total$/u);
    const details = within(await view.findByRole("dialog"));
    await details.findByText(/^2 lines/u);
    expect(details.queryByText(/month was closed or reopened/u)).toBeNull();
  });

  it("tells an open report when a month was closed or reopened after it was read", async () => {
    const view = show(ACTIVITIES);
    const table = await tableOf(view, /^Activities/u);
    openFigure(table, /4900 Refunds, total$/u);
    const same = await view.findByRole("dialog");
    await within(same).findByText(/^2 lines/u);
    expect(
      within(same).queryByText("A month was closed or reopened"),
    ).toBeNull();
    cleanup();
    client.clear();

    answers.lines = json({ page: { ...REFUND_LINES, periodRevision: 5 } });
    const again = show(ACTIVITIES);
    openFigure(await tableOf(again, /^Activities/u), /4900 Refunds, total$/u);
    const lines = await again.findByRole("dialog");
    await within(lines).findByText("A month was closed or reopened");
    const reads = askedFor("/reports").length;
    fireEvent.click(
      within(lines).getByRole("button", { name: "Read the report again" }),
    );
    await waitFor(() => {
      expect(askedFor("/reports")).toHaveLength(reads + 1);
    });
  });

  it("says so when the lines don’t add up, or the books changed under the report", async () => {
    answers.lines = json({ page: { ...REFUND_LINES, debitCents: 4900 } });
    const view = show(ACTIVITIES);

    const open = async () => {
      fireEvent.click(
        within(await tableOf(view, /^Activities/u)).getByRole("button", {
          name: "minus $50.00, show the lines of 4900 Refunds, total",
        }),
      );
    };

    await open();
    await expect(
      view.findByText(/doesn’t add up to the figure/u),
    ).resolves.toBeTruthy();

    cleanup();
    client.clear();
    answers.lines = json(
      { code: "report_changed", error: REPORT_REFUSED.report_changed },
      { status: 409 },
    );
    const again = show(ACTIVITIES);
    fireEvent.click(
      within(await tableOf(again, /^Activities/u)).getByRole("button", {
        name: "minus $50.00, show the lines of 4900 Refunds, total",
      }),
    );
    await expect(
      again.findByText("They changed since this report was read."),
    ).resolves.toBeTruthy();
    fireEvent.click(
      again.getByRole("button", { name: "Read the report again" }),
    );
    await waitFor(() => expect(again.queryByRole("dialog")).toBeNull());
  });

  it("gives no figure for a time before the books", async () => {
    answers.report = json({
      state: "before_opening",
      books: {
        legalEntityId: ENTITY,
        openingDate: "2025-01-01",
        months: MONTHS,
      },
    });
    const view = show("?through=2024-12-01");
    await expect(
      view.findByText(/^Asym’s books start on January 1, 2025/u),
    ).resolves.toBeTruthy();
    expect(view.queryByRole("table")).toBeNull();
    expect(view.queryByText(/\$/u)).toBeNull();
  });

  it("shows no bare date for a first month the books don’t have", async () => {
    answers.report = json({
      state: "before_opening",
      books: {
        legalEntityId: ENTITY,
        openingDate: "2025-01-01",
        months: MONTHS,
      },
    });
    const view = show(`${ACTIVITIES}&from=2024-12-01`);
    const from = await view.findByRole("combobox", { name: "From" });
    expect(from.textContent).toMatch(/^Choose a month/u);
  });

  it("says why it can’t show a report, and offers a way on", async () => {
    answers.report = json(
      { code: "month_unknown", error: REPORT_REFUSED.month_unknown },
      { status: 422 },
    );
    const view = show("?through=2031-01-01");
    await expect(
      view.findByText(REPORT_REFUSED.month_unknown),
    ).resolves.toBeTruthy();
    expect(
      view
        .getByRole("link", { name: "Show the last full month" })
        .getAttribute("href"),
    ).toBe(`${PAGE}?entity=${ENTITY}&report=trial-balance`);

    cleanup();
    client.clear();
    answers.report = json({ state: "books_not_started" });
    await expect(
      show().findByText("Asym doesn’t keep these books"),
    ).resolves.toBeTruthy();

    cleanup();
    client.clear();
    answers.report = lost;
    const failing = show();
    await expect(
      failing.findByText("This report couldn’t load"),
    ).resolves.toBeTruthy();
    answers.report = reading();
    fireEvent.click(failing.getByRole("button", { name: "Try again" }));
    await expect(tableOf(failing, /^Trial balance/u)).resolves.toBeTruthy();
  });

  it("refuses the other states the way the Accounting page does", async () => {
    answers.doorway = json({
      state: "blocked",
      reason: "multi_entity_not_ready",
    });
    await expect(
      show().findByText("One legal entity only for now"),
    ).resolves.toBeTruthy();

    cleanup();
    client.clear();
    answers.doorway = json({ error: "Not found" }, { status: 404 });
    await expect(
      show().findByText("No access to Accounting"),
    ).resolves.toBeTruthy();

    cleanup();
    client.clear();
    answers.doorway = doorway;
    const other = show(`?entity=${WORKER}`);
    await expect(
      other.findByText("This report isn’t in your books"),
    ).resolves.toBeTruthy();
    expect(askedFor("/reports")).toEqual([]);

    cleanup();
    client.clear();
    asked.mockReset();
    answers.capabilities = [];
    expect(show().getByText("No access to Accounting")).toBeTruthy();
    expect(askedFor("")).toEqual([]);
  });

  it("offers the months of the books, and the first month within one fiscal year", async () => {
    const view = show(ACTIVITIES);
    await tableOf(view, /^Activities/u);

    fireEvent.click(view.getByRole("combobox", { name: "From" }));
    const first = await view.findAllByRole("option");
    expect(first.map(({ textContent }) => textContent)).toEqual([
      "March 2026",
      "February 2026",
      "January 2026",
    ]);
    const february = view.getByRole("option", { name: "February 2026" });
    fireEvent.pointerDown(february);
    fireEvent.click(february);
    await waitFor(() =>
      expect(visited).toHaveBeenLastCalledWith(
        "push",
        `${PAGE}?entity=${ENTITY}&report=activities&from=2026-02-01&through=2026-03-01`,
      ),
    );
  });

  it("lets the keyboard scroll a table that is wider than its place", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(500);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
    const view = show();
    await tableOf(view, /^Trial balance/u);
    const region = view.getByRole("region", { name: /^Trial balance/u });
    await waitFor(() => expect(region.tabIndex).toBe(0));
  });

  it("scrolls a wide table in a region with a name, and prints without the page around it", async () => {
    const view = show(ACTIVITIES);
    const table = await tableOf(view, /^Activities/u);
    const region = view.getByRole("region", { name: /^Activities/u });
    expect(region.contains(table)).toBe(true);
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((head) => head.getAttribute("scope")),
    ).toEqual(["col", "col", "col", "col"]);
    expect(within(table).getAllByRole("rowgroup").length).toBeGreaterThan(5);

    const print = vi.fn<() => void>();
    vi.stubGlobal("print", print);
    fireEvent.click(view.getByRole("button", { name: "Print" }));
    expect(print).toHaveBeenCalledOnce();
  });
});
