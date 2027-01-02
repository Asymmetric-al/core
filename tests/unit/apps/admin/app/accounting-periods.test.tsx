// @vitest-environment jsdom
import {
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { WAITS } from "../../../../../apps/admin/app/(app)/accounting/book-check-words";
import { NOT_ALLOWED } from "../../../../../apps/admin/app/(app)/accounting/books-words";
import { Periods } from "../../../../../apps/admin/app/(app)/accounting/periods";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  PERIODS_CHANGED,
  PERIOD_REFUSED,
} from "../../../../../packages/api/src/admin/accounting/periods-answer";
import type {
  AccountingPeriods,
  Period,
  PeriodChange,
} from "../../../../../packages/api/src/admin/accounting/periods-answer";
import { ENTITY } from "./accounting-chart-fixture";

const URL = "/api/admin/accounting/periods";

const REASON = "What did you check?";

const closed: PeriodChange = {
  sequence: 1,
  fromState: "open",
  toState: "soft_closed",
  reason: "The bank agrees.",
  changedAt: "2026-02-03T10:00:00Z",
  changedByName: "Ada Finance",
  commandId: "aaaaaaaa-0000-4000-8000-000000000000",
};

const pad = (value: number) => String(value).padStart(2, "0");

const month = (year: number, place: number, extra: Partial<Period> = {}) => ({
  periodStart: `${year}-${pad(place)}-01`,
  periodEnd: new Date(Date.UTC(year, place, 0)).toISOString().slice(0, 10),
  fiscalYearStart: `${year}-01-01`,
  numberInYear: place,
  state: "open" as const,
  outOfDate: false,
  softCloseRefusal: "period_not_over" as const,
  sharedCosts: [],
  changes: [],
  ...extra,
});

const softClosed: Partial<Period> = {
  state: "soft_closed",
  softCloseRefusal: "period_is_soft_closed",
  changes: [closed],
};

const fromMarch = Array.from({ length: 9 }, (_, index) =>
  month(2026, index + 4),
);

const PERIODS: Period[] = [
  month(2026, 1, softClosed),
  month(2026, 2, { softCloseRefusal: null }),
  month(2026, 3, { softCloseRefusal: "earlier_period_open" }),
  ...fromMarch,
];

const shown: AccountingPeriods = {
  legalEntityId: ENTITY,
  state: "native",
  today: "2026-04-10",
  revision: 1,
  twoPeople: false,
  mayOpenFully: false,
  periods: PERIODS,
};

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const found = (extra: Partial<AccountingPeriods> = {}) =>
  json({ state: "found", periods: { ...shown, ...extra } });

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const applied: Answer = json({
  outcome: "applied",
  legalEntityId: ENTITY,
  periodStart: "2026-02-01",
  revision: 2,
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

const answers = { bookCheck: bookCheck(null), read: found(), write: applied };

const sentSchema = z.looseObject({ commandId: z.uuid() });

const sent = vi.fn<(route: string, body: z.infer<typeof sentSchema>) => void>();

const februaryClosed = (change: Partial<PeriodChange>) =>
  found({
    revision: 2,
    periods: PERIODS.map((period) =>
      period.numberInYear === 2
        ? month(2026, 2, {
            ...softClosed,
            changes: [
              { ...closed, sequence: 2, reason: "All checked.", ...change },
            ],
          })
        : period,
    ),
  });

const FEBRUARY_CLOSED: Answer = () =>
  februaryClosed({ commandId: sent.mock.calls[0]?.[1].commandId ?? "" })();

let client: QueryClient;

configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => {
  answers.bookCheck = bookCheck(null);
  answers.read = found();
  answers.write = applied;
  sent.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (init?.method !== "POST") {
      return url.endsWith("/book-check") ? answers.bookCheck() : answers.read();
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

const mount = (canManage = true) =>
  render(
    <QueryClientProvider client={client}>
      <Periods canManage={canManage} />
    </QueryClientProvider>,
  );

async function show(canManage = true) {
  const view = mount(canManage);
  await view.findByRole("heading", { name: "Periods" });

  return view;
}

type View = Awaited<ReturnType<typeof show>>;

const click = (view: View, name: string) =>
  fireEvent.click(view.getByRole("button", { name }));

const type = (view: View, label: string, value: string) =>
  fireEvent.change(view.getByLabelText(label), { target: { value } });

const rowOf = (view: View, name: string) => {
  const row = view
    .getAllByRole("listitem")
    .find(({ textContent }) => textContent.startsWith(name));

  if (!row) {
    throw new Error(`Expected a row for ${name}`);
  }

  return row;
};

const steps = (view: View) =>
  view
    .queryAllByRole("button")
    .map((button) => button.getAttribute("aria-label"));

const said = (view: View) =>
  view
    .queryAllByRole("status")
    .map(({ textContent }) => textContent)
    .join("");

const closing = async () => {
  const view = await show();
  click(view, "Soft close February 2026");
  type(view, REASON, "All checked.");

  return view;
};

describe("AL-3702: the periods of books kept in Asym", () => {
  it("keeps the months readable and says why a change of a month waits after a restore", async () => {
    answers.bookCheck = bookCheck("restore_check_due");
    const view = await show();
    const waits = await view.findByText(WAITS);

    const button = view.getByRole("button", {
      name: "Soft close February 2026",
    });

    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-describedby")).toBe(waits.id);
    fireEvent.click(button);
    expect(view.queryByLabelText(REASON)).toBeNull();
    expect(rowOf(view, "January 2026").textContent).toContain("Soft closed");
  });

  it("lists each month with its state, who changed it and why, and offers one next step", async () => {
    const view = await show();
    const list = view.getByRole("list", { name: /^Fiscal year from/u });
    expect(within(list).getAllByRole("listitem")).toHaveLength(12);
    expect(rowOf(view, "January 2026").textContent).toMatch(
      /Soft closed.*by Ada FinanceWhy: The bank agrees\./u,
    );
    expect(rowOf(view, "March 2026").textContent).toContain(
      PERIOD_REFUSED.earlier_period_open,
    );
    expect(rowOf(view, "April 2026").textContent).toContain(
      "This month isn’t over yet.",
    );
    expect(steps(view)).toEqual([
      "Close for good January 2026",
      "Reopen January 2026",
      "Soft close February 2026",
    ]);
    expect(view.container.textContent).not.toContain("isn’t available yet");
    expect(view.container.textContent).not.toMatch(/soft_closed|period_/u);
  });

  const pool = (amountCents: number): Period["sharedCosts"][number] => ({
    fundId: "eeeeeeee-0000-4000-8000-000000000000",
    fundName: "Clean water",
    accountId: "bbbbbbbb-0000-4000-8000-000000000003",
    accountNumber: "5000",
    accountName: "Expenses",
    activityRegion: "united_states",
    amountCents,
  });

  it("shows the shared costs a month still has to divide, and closes it softly all the same", async () => {
    answers.read = found({
      periods: PERIODS.map((period) =>
        period.numberInYear === 2
          ? { ...period, sharedCosts: [pool(12_550), pool(-5)] }
          : period,
      ),
    });
    const view = await show();
    const february = rowOf(view, "February 2026").textContent;
    expect(february).toContain("Shared costs still to divide");
    expect(february).toContain(
      "Clean water · 5000 Expenses · United States: $125.50",
    );
    expect(february).toContain(
      "Clean water · 5000 Expenses · United States: $0.05 too much divided",
    );
    expect(rowOf(view, "January 2026").textContent).not.toContain(
      "Shared costs still to divide",
    );
    expect(steps(view)).toContain("Soft close February 2026");
  });

  it("opens the earlier fiscal years when one still has shared costs to divide", async () => {
    const before = month(2025, 12, softClosed);
    answers.read = found({ periods: [before, ...PERIODS] });
    const quiet = await show();
    expect(
      quiet.getByText("Earlier fiscal years").closest("details")?.open,
    ).toBe(false);
    quiet.unmount();
    client.clear();
    answers.read = found({
      periods: [{ ...before, sharedCosts: [pool(1)] }, ...PERIODS],
    });
    const view = await show();
    expect(
      view.getByText("Earlier fiscal years").closest("details")?.open,
    ).toBe(true);
  });

  it("offers nothing to a person who may only read, and says who can", async () => {
    const view = await show(false);
    expect(steps(view)).toEqual([]);
    expect(view.getByText(/Finance staff and administrators/u)).toBeTruthy();
  });

  it("closes with a reason and the revision that was shown, then moves focus to the heading", async () => {
    const view = await closing();
    answers.read = FEBRUARY_CLOSED;
    click(view, "Soft close");
    await view.findByRole("button", { name: "Reopen February 2026" });
    expect(sent.mock.calls).toEqual([
      [
        URL,
        {
          action: "soft_close",
          legalEntityId: ENTITY,
          periodStart: "2026-02-01",
          expectedRevision: 1,
          reason: "All checked.",
          commandId: sent.mock.calls[0]?.[1].commandId,
        },
      ],
    ]);
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Periods");
    });
    expect(said(view)).toBe("The month was soft closed");
    click(view, "Reopen February 2026");
    expect(said(view)).toBe("");
    click(view, "Cancel");
    expect(said(view)).toBe("");
  });

  it("sends nothing without a reason", async () => {
    const view = await show();
    click(view, "Soft close February 2026");
    expect(document.activeElement).toBe(view.getByLabelText(REASON));
    click(view, "Soft close");
    await waitFor(() => {
      expect(document.activeElement?.getAttribute("role")).toBe("alert");
    });
    expect(sent).not.toHaveBeenCalled();
  });

  it("warns that later closed months go out of date, and reopens fully", async () => {
    answers.read = found({
      revision: 2,
      periods: PERIODS.map((period) =>
        period.numberInYear <= 2
          ? month(2026, period.numberInYear, softClosed)
          : period,
      ),
    });
    const view = await show();
    click(view, "Reopen February 2026");
    expect(view.queryByText(/out of date/u)).toBeNull();
    click(view, "Cancel");
    click(view, "Reopen January 2026");
    expect(view.getByText(/out of date/u)).toBeTruthy();
    type(view, "Why are you reopening it?", "A bill came late.");
    click(view, "Reopen month");
    await waitFor(() => {
      expect(sent.mock.calls[0]?.[1]).toMatchObject({
        action: "reopen_to_open",
        periodStart: "2026-01-01",
        expectedRevision: 2,
      });
    });
  });

  it("marks what must be closed again, first the earliest", async () => {
    answers.read = found({
      periods: [
        month(2026, 1, {
          ...softClosed,
          outOfDate: true,
          softCloseRefusal: null,
          changes: [
            { ...closed, sequence: 2, reason: "A second look." },
            closed,
          ],
        }),
        month(2026, 2, {
          ...softClosed,
          outOfDate: true,
          softCloseRefusal: "earlier_period_out_of_date",
        }),
      ],
    });
    const view = await show();
    expect(view.getAllByText("Close again")).toHaveLength(2);
    expect(steps(view)).toEqual([
      "Soft close again January 2026",
      "Close for good January 2026",
      "Reopen January 2026",
      "Close for good February 2026",
      "Reopen February 2026",
    ]);
    expect(rowOf(view, "February 2026").textContent).toContain(
      PERIOD_REFUSED.earlier_period_out_of_date,
    );
    expect(rowOf(view, "January 2026").textContent).toMatch(
      /Earlier changes to January 2026.*The bank agrees\./u,
    );
  });

  it.each([
    [false, "reopen_to_soft_closed", "It goes back to soft closed."],
    [true, "reopen_to_open", "Any entry can go into it again."],
  ])(
    "reopens a hard-closed month to soft closed, or fully for a person who may (%s)",
    async (mayOpenFully, action, words) => {
      answers.read = found({
        mayOpenFully,
        periods: [
          month(2026, 1, {
            state: "hard_closed",
            softCloseRefusal: "period_is_hard_closed",
            changes: [
              { ...closed, fromState: "soft_closed", toState: "hard_closed" },
            ],
          }),
        ],
      });
      const view = await show();
      click(view, "Reopen January 2026");
      expect(view.queryAllByRole("radio")).toHaveLength(mayOpenFully ? 2 : 0);

      if (mayOpenFully) {
        fireEvent.click(view.getByRole("radio", { name: /^Fully/u }));
      }

      expect(view.getByRole("form").textContent).toContain(words);
      click(view, "Reopen month");
      expect(sent).not.toHaveBeenCalled();
      expect(view.queryAllByRole("radio")).toHaveLength(mayOpenFully ? 2 : 0);
      type(view, "Why are you reopening it?", "A bill came late.");
      click(view, "Reopen month");
      await waitFor(() => {
        expect(sent.mock.calls[0]?.[1]).toMatchObject({ action });
      });
    },
  );

  it.each([
    [
      true,
      ["Close for good January 2026", "Reopen January 2026"],
      "It was hard closed before. Close it for good again when you’re done.",
    ],
    [
      false,
      ["Close for good January 2026"],
      "It was hard closed before, so only an administrator of this organization can open it fully.",
    ],
  ])(
    "offers to open what was hard closed only to a person who may, and says what it waits for (%s)",
    async (mayOpenFully, offered, words) => {
      answers.read = found({
        mayOpenFully,
        periods: [
          month(2026, 1, {
            state: "soft_closed",
            outOfDate: true,
            softCloseRefusal: "period_is_soft_closed",
            changes: [
              { ...closed, fromState: "hard_closed", toState: "soft_closed" },
            ],
          }),
        ],
      });
      const view = await show();
      expect(steps(view)).toEqual(offered);
      expect(view.getByText(words)).toBeTruthy();
      expect(view.queryByText("This month is already soft closed.")).toBeNull();
    },
  );

  it("says that somebody else was first", async () => {
    const view = await closing();
    answers.write = json(
      { code: "stale", error: PERIODS_CHANGED },
      { status: 409 },
    );
    answers.read = found({
      revision: 2,
      periods: PERIODS.map((period) =>
        period.numberInYear === 1
          ? month(2026, 1, {
              softCloseRefusal: null,
              changes: [
                {
                  ...closed,
                  sequence: 2,
                  fromState: "soft_closed",
                  toState: "open",
                },
                closed,
              ],
            })
          : period,
      ),
    });
    click(view, "Soft close");
    await view.findByText("The month wasn’t closed");
    expect(view.getByText(PERIODS_CHANGED)).toBeTruthy();
    expect(view.queryByRole("form")).toBeNull();
  });

  it("repeats a lost request exactly, and stops when the page shows it was stored", async () => {
    const view = await closing();
    answers.write = lost;
    click(view, "Soft close");
    await view.findByText("The close isn’t confirmed");
    answers.read = FEBRUARY_CLOSED;
    click(view, "Soft close");
    await view.findByRole("button", { name: "Reopen February 2026" });
    const [first, second] = sent.mock.calls.map(([, body]) => body.commandId);
    expect(second).toBe(first);
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("closes the form and says so when a later read shows that a lost request was stored", async () => {
    const view = await closing();
    answers.write = lost;
    answers.read = lost;
    click(view, "Soft close");
    await view.findByText("The close isn’t confirmed");
    answers.read = FEBRUARY_CLOSED;
    click(view, "Try again");
    await view.findByRole("button", { name: "Reopen February 2026" });
    expect(view.queryByRole("form")).toBeNull();
    expect(view.queryByRole("alert")).toBeNull();
    expect(said(view)).toBe("The month was soft closed");
    expect(document.activeElement?.textContent).toBe("Periods");
  });

  it("keeps a form in which something else was written since", async () => {
    const view = await closing();
    answers.write = lost;
    answers.read = lost;
    click(view, "Soft close");
    await view.findByText("The close isn’t confirmed");
    type(view, REASON, "Checked once more.");
    answers.read = FEBRUARY_CLOSED;
    click(view, "Try again");
    await view.findByText("The month was soft closed");
    expect(said(view)).toContain("close this form");
    expect(view.getByLabelText(REASON)).toHaveProperty(
      "value",
      "Checked once more.",
    );
    answers.write = json(
      { code: "semantic_conflict", error: "Already used." },
      { status: 409 },
    );
    click(view, "Soft close");
    await view.findByText(
      "Your earlier version was saved. Check what it says now.",
    );
    expect(view.queryByRole("form")).toBeNull();
    const [first, second] = sent.mock.calls.map(([, body]) => body.commandId);
    expect(second).toBe(first);
  });

  it("does not take somebody else’s same close for its own", async () => {
    const view = await closing();
    answers.write = lost;
    answers.read = februaryClosed({});
    click(view, "Soft close");
    await view.findByText("The month wasn’t closed");
    expect(view.getByText(PERIODS_CHANGED)).toBeTruthy();
    expect(view.queryByText("The month was soft closed")).toBeNull();
    expect(view.queryByRole("form")).toBeNull();
  });

  it.each([
    [403, { error: "No." }, NOT_ALLOWED],
    [
      409,
      { code: "semantic_conflict", error: "Already used." },
      "Already used.",
    ],
  ])(
    "keeps what a refusal said also when somebody else was first (%i)",
    async (status, body, words) => {
      const view = await closing();
      answers.write = json(body, { status });
      answers.read = found({
        revision: 2,
        periods: PERIODS.map((period) =>
          period.numberInYear === 2
            ? month(2026, 2, {
                ...softClosed,
                changes: [{ ...closed, sequence: 2, reason: "Theirs." }],
              })
            : period,
        ),
      });
      click(view, "Soft close");
      await view.findByText("The month wasn’t closed");
      expect(view.getByText(words)).toBeTruthy();
      expect(view.queryByText(PERIODS_CHANGED)).toBeNull();
    },
  );

  it("keeps the form and the reason when the person must confirm who they are", async () => {
    answers.read = found({
      periods: [
        month(2026, 1, {
          state: "hard_closed",
          softCloseRefusal: "period_is_hard_closed",
          changes: [
            { ...closed, fromState: "soft_closed", toState: "hard_closed" },
          ],
        }),
      ],
    });
    const view = await show();
    click(view, "Reopen January 2026");
    type(view, "Why are you reopening it?", "A bill came late.");
    answers.write = json(
      {
        code: "FRESH_PROOF_REQUIRED",
        error: "Confirm your identity to continue.",
      },
      { status: 403, headers: { "x-asym-fresh-proof": "required" } },
    );
    click(view, "Reopen month");
    await view.findByText("Confirm your identity to continue.");
    expect(view.getByLabelText("Why are you reopening it?")).toHaveProperty(
      "value",
      "A bill came late.",
    );
  });

  it("says that a close was saved when the page can’t load it", async () => {
    const view = await closing();
    answers.read = lost;
    click(view, "Soft close");
    await view.findByText("The month was soft closed");
    expect(view.getByText("These periods may be old")).toBeTruthy();
  });

  it("shows this fiscal year first and keeps earlier ones folded until they need work", async () => {
    const earlier = Array.from({ length: 12 }, (_, index) =>
      month(2025, index + 1, softClosed),
    );

    answers.read = found({ periods: [...earlier, ...PERIODS] });
    const view = await show();
    const folded = view.getByText("Earlier fiscal years").closest("details");
    expect(folded?.open).toBe(false);
    expect(
      view.getAllByRole("list", { name: /^Fiscal year from/u })[0]?.textContent,
    ).toContain("January 2026");
    cleanup();
    client.clear();
    answers.read = found({
      periods: [
        ...earlier.slice(0, 11),
        month(2025, 12, { softCloseRefusal: null }),
        ...PERIODS,
      ],
    });
    const again = await show();
    expect(
      again.getByText("Earlier fiscal years").closest("details")?.open,
    ).toBe(true);
  });

  it("says who closes a month for good only where the organization always asks for two people", async () => {
    const secondPerson = /someone other than the one who last soft closed/u;
    const alone = await show();
    expect(alone.queryByText(secondPerson)).toBeNull();
    cleanup();
    client.clear();
    answers.read = found({ twoPeople: true });
    const view = await show();
    expect(view.getByText(secondPerson)).toBeTruthy();
  });

  const hardClosed = (place: number, extra: Partial<Period> = {}) =>
    month(2026, place, {
      state: "hard_closed",
      softCloseRefusal: "period_is_hard_closed",
      changes: [
        {
          ...closed,
          sequence: 20 + place,
          fromState: "soft_closed",
          toState: "hard_closed",
          changedByName: place === 5 ? "Grace Finance" : "Ada Finance",
        },
      ],
      ...extra,
    });

  const wholeYear = Array.from({ length: 12 }, (_, index) =>
    hardClosed(index + 1),
  );

  const YEAR_CLOSED = /This fiscal year is closed/u;

  it("says that a fiscal year is closed, when and by whom, once all its months are", async () => {
    answers.read = found({
      periods: wholeYear.map((period) =>
        period.numberInYear === 5
          ? {
              ...period,
              changes: period.changes.map((change) => ({
                ...change,
                sequence: 40,
              })),
            }
          : period,
      ),
    });
    const view = await show();
    expect(view.getByText(YEAR_CLOSED).textContent).toContain(
      "by Grace Finance.",
    );
  });

  it.each([
    ["a month is out of date", { outOfDate: true }],
    ["a month is only soft closed", { state: "soft_closed" as const }],
  ])("does not call a fiscal year closed while %s", async (_, extra) => {
    answers.read = found({
      periods: wholeYear.map((period) =>
        period.numberInYear === 4 ? { ...period, ...extra } : period,
      ),
    });
    const view = await show();
    expect(view.queryByText(YEAR_CLOSED)).toBeNull();
    expect(steps(view)).toContain("Close for good April 2026");
  });

  it("shows that it loads, and lets a failed read be tried again", async () => {
    answers.read = lost;
    const view = mount();
    expect(
      view.getByRole("status", { name: "Loading your periods" }),
    ).toBeTruthy();
    await view.findByText("Your periods couldn’t load");
    answers.read = found();
    click(view, "Try again");
    await view.findByRole("heading", { name: "Periods" });
  });

  it("shows nothing for books Asym doesn’t keep, and says when there are no months", async () => {
    answers.read = found({ periods: [] });
    const view = await show();
    expect(view.getByText("These books have no months yet.")).toBeTruthy();
    cleanup();
    client.clear();
    answers.read = found({ state: "external", periods: [] });
    const other = mount();
    await waitFor(() => {
      expect(other.queryByRole("status")).toBeNull();
    });
    expect(other.queryByRole("heading")).toBeNull();
  });
});
