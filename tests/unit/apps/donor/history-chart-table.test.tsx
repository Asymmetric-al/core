// @vitest-environment jsdom
import { ViewTransitionRouteLayerContext } from "@asym/lib/view-transitions";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";

import DonorHistoryPage from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/page-content";

import type { DonorHistoryTransaction as Transaction } from "@asym/database/hooks";

const year = new Date().getFullYear();

const gift = (overrides: Partial<Transaction>): Transaction => ({
  id: "gift",
  date: `${year}-01-15T12:00:00`,
  amount: 50,
  recipient: "Jordan Hale",
  fund: null,
  type: "One-Time",
  method: "Card",
  status: "Paid",
  ...overrides,
});

const fixture = vi.hoisted(() => ({
  data: [] as unknown[],
  donorName: null as string | null,
}));

const originalTz = process.env.TZ;

function RouteLayer({ children }: { children: React.ReactNode }) {
  return (
    <ViewTransitionRouteLayerContext value>
      {children}
    </ViewTransitionRouteLayerContext>
  );
}

vi.mock("@asym/database/hooks", () => ({
  useDonorHistoryTransactions: () => ({
    data: fixture.data,
    isLoading: false,
    isError: false,
  }),
  useDonorPortalSnapshot: () => ({
    data:
      fixture.donorName === null
        ? undefined
        : { profile: { displayName: fixture.donorName } },
  }),
}));

// The plotted chart loads on demand; a stand-in keeps the graphic's place.
vi.mock("next/dynamic", () => ({
  default: () =>
    function MonthlyGivingChartStub() {
      return <svg data-testid="monthly-giving-chart" />;
    },
}));

beforeAll(() => {
  process.env.TZ = "America/Los_Angeles";
});

beforeEach(() => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  );
  fixture.donorName = null;
  fixture.data = [
    gift({ id: "jan", amount: 50 }),
    gift({ id: "mar-1", date: `${year}-03-02T12:00:00`, amount: 500 }),
    gift({ id: "mar-2", date: `${year}-03-20T12:00:00`, amount: 206.67 }),
    // Not paid, so not plotted.
    gift({
      id: "apr",
      date: `${year}-04-02T12:00:00`,
      amount: 75,
      status: "Processing",
    }),
  ];
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

afterAll(() => {
  if (originalTz === undefined) {
    delete process.env.TZ;
  } else {
    process.env.TZ = originalTz;
  }
});

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

test("uses the retained amount after a partial refund and qualifies an incomplete year", () => {
  fixture.donorName = null;
  fixture.data = [
    gift({ amount: 80, refundedAmount: 12.25, olderGiftsOmitted: true }),
  ];
  render(<DonorHistoryPage />, { wrapper: RouteLayer });
  expect(screen.getByText(/older gifts may be missing/i)).toBeTruthy();
  expect(screen.getByText("$67.75")).toBeTruthy();
  expect(
    screen.queryByRole("table", { name: `Paid gifts by month in ${year}` }),
  ).toBeNull();
});

test("keeps amounts from different currencies separate", () => {
  fixture.donorName = null;
  fixture.data = [
    gift({ id: "us", amount: 50, currency: "USD" }),
    gift({ id: "ca", amount: 45, currency: "CAD" }),
  ];
  render(<DonorHistoryPage />, { wrapper: RouteLayer });
  expect(screen.queryByText("$95.00")).toBeNull();
  expect(screen.getAllByText("CA$45.00").length).toBeGreaterThan(0);
});

test("offers the export for its eligible gifts and does not promise a download for an excluded gift", () => {
  fixture.donorName = null;
  fixture.data = [gift({ statementYear: null })];
  const view = render(<DonorHistoryPage />, { wrapper: RouteLayer });
  expect(
    screen.queryByRole("button", { name: `Download ${year} giving activity` }),
  ).toBeNull();
  fixture.donorName = null;
  fixture.data = [gift({ statementYear: year })];
  view.rerender(<DonorHistoryPage />);
  expect(
    screen.getByRole("button", { name: `Download ${year} giving activity` }),
  ).toBeTruthy();
});

test("lists a gift's statement year among the Year choices and adds no year for a gift without one", () => {
  fixture.donorName = null;
  fixture.data = [
    gift({ id: "old-statement", statementYear: year - 9 }),
    gift({ id: "no-statement", statementYear: null }),
    gift({ id: "unset-statement" }),
  ];
  render(<DonorHistoryPage />, { wrapper: RouteLayer });
  fireEvent.click(screen.getByRole("combobox", { name: "Year" }));
  expect(
    screen.getAllByRole("option").map((option) => option.textContent),
  ).toEqual(
    [year, year - 1, year - 2, year - 3, year - 4, year - 9].map(String),
  );
});

test("shows Giving activity for <name> even when the signed-in donor has zero gifts", () => {
  fixture.data = [];
  fixture.donorName = "  Avery Donor  ";
  render(<DonorHistoryPage />, { wrapper: RouteLayer });
  expect(screen.getByText("Giving activity for Avery Donor.")).toBeTruthy();
});

test("lets donors open every month’s exact paid amount from the chart", () => {
  render(<DonorHistoryPage />, { wrapper: RouteLayer });

  const trigger = screen.getByRole("button", { name: "Monthly amounts" });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(trigger);

  const table = screen.getByRole("table", {
    name: `Paid gifts by month in ${year}`,
  });

  expect(table.closest(".sr-only")).toBeNull();
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent),
  ).toEqual(["Month", "Paid"]);

  const rows = within(table).getAllByRole("row").slice(1);
  expect(rows).toHaveLength(12);
  expect(
    rows.map((row) => within(row).getByRole("rowheader").textContent),
  ).toEqual(MONTHS);
  const paid = rows.map((row) => within(row).getByRole("cell").textContent);
  expect(paid[0]).toBe("$50.00");
  expect(paid[1]).toBe("$0.00");
  expect(paid[2]).toBe("$706.67");
  expect(paid[3]).toBe("$0.00");
});

test("hides the plotted graphic from assistive tech instead of wrapping it in an image role", () => {
  render(<DonorHistoryPage />, { wrapper: RouteLayer });

  expect(
    screen.queryByRole("img", { name: `Paid gifts by month in ${year}` }),
  ).toBeNull();
  expect(
    screen.getByTestId("monthly-giving-chart").closest('[aria-hidden="true"]'),
  ).not.toBeNull();
});

test("keeps the hidden chart out of the tab order", () => {
  // Recharts 3 makes the chart surface focusable by default; a focusable
  // element inside aria-hidden would be announced as nothing.
  const source = readFileSync(
    path.join(
      process.cwd(),
      "apps/donor/app/(dashboard)/donor-dashboard/history/monthly-giving-chart.tsx",
    ),
    "utf-8",
  );

  expect(source).toMatch(/accessibilityLayer=\{false\}/);
});

test("offers no table when there is nothing to chart", () => {
  fixture.donorName = null;
  fixture.data = [];
  render(<DonorHistoryPage />, { wrapper: RouteLayer });

  expect(screen.getByText(`Nothing to chart for ${year}.`)).toBeTruthy();
  expect(
    screen.queryByRole("table", { name: `Paid gifts by month in ${year}` }),
  ).toBeNull();
});

test("counts date-only New Year's gifts in the selected year", () => {
  fixture.donorName = null;
  fixture.data = [gift({ id: "new-year", date: `${year}-01-01`, amount: 10 })];
  render(<DonorHistoryPage />, { wrapper: RouteLayer });

  expect(screen.getAllByText("$10.00").length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole("button", { name: "Monthly amounts" }));

  const table = screen.getByRole("table", {
    name: `Paid gifts by month in ${year}`,
  });

  const rows = within(table).getAllByRole("row").slice(1);
  const row1 = rows[0];
  assert.isDefined(row1);
  expect(within(row1).getByRole("cell").textContent).toBe("$10.00");
});

test("keeps the year summary short on phones so the records start sooner", () => {
  render(<DonorHistoryPage />, { wrapper: RouteLayer });

  const graphic = screen
    .getByTestId("monthly-giving-chart")
    .closest('[aria-hidden="true"]');

  assert.isNotNull(graphic);
  const chartArea = graphic.parentElement;
  assert.isNotNull(chartArea);

  // A shorter chart on phones; full height from sm up.
  expect(chartArea.className).toMatch(/(^|\s)h-28(\s|$)/);
  expect(chartArea.className).toMatch(/(^|\s)sm:h-40(\s|$)/);
  // Every figure is still there.
  expect(screen.getByText("$756.67")).toBeTruthy();
  expect(screen.getByText(/Not counted: 1 processing/)).toBeTruthy();
});

test("says so in the table when a year has no months to list", async () => {
  const { MonthlyGivingTable } =
    await import("../../../../apps/donor/app/(dashboard)/donor-dashboard/history/monthly-giving-table");

  render(
    <MonthlyGivingTable
      caption="Paid gifts by month in 2026"
      year="2026"
      data={[]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Monthly amounts" }));

  const table = screen.getByRole("table", {
    name: "Paid gifts by month in 2026",
  });

  expect(within(table).getByRole("cell").textContent).toBe("No gifts in 2026.");
});
