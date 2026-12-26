// @vitest-environment jsdom
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryClientProvider } from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { donorHistoryTransactionsCollection as history } from "../../../../packages/database/collections/donor-history";
import { ViewTransitionRouteLayerContext } from "@asym/lib/view-transitions";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { assert, afterEach, beforeEach, expect, test, vi } from "vitest";
import DonorHistoryPage from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/page-content";

const thisYear = new Date().getFullYear();

const gift = (id: string, recipient: string, month: number) => ({
  id,
  date: `${thisYear}-${String(month).padStart(2, "0")}-10T10:00:00`,
  amount: 50,
  recipient,
  fund: null,
  type: "One-Time" as const,
  method: "Card",
  status: "Paid" as const,
});

const transactions = [
  gift("TX-1", "Jordan Hale", 1),
  gift("TX-2", "Jordan Hale", 2),
  gift("TX-3", "Field Team 1", 3),
  gift("TX-4", "Nairobi Water Wells", 4),
];

function RouteLayer({ children }: { children: React.ReactNode }) {
  return (
    <ViewTransitionRouteLayerContext value>
      <QueryClientProvider client={getQueryClient()}>
        {children}
      </QueryClientProvider>
    </ViewTransitionRouteLayerContext>
  );
}

const unexpected: string[] = [];

beforeEach(async () => {
  vi.stubGlobal("fetch", async (path: string) => {
    unexpected.push(path);
    throw new Error(path);
  });

  const client = getQueryClient();
  client.setQueryData(["donor", "portal"], {
    profile: { displayName: "Avery Donor" },
  });
  client.setQueryData(["donor", "history", "transactions"], transactions);
  await history.preload();

  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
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
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

test("names the signed-in giver and explains which offline gifts can be missing", () => {
  render(<DonorHistoryPage />, { wrapper: RouteLayer });
  expect(screen.getByText(/giving activity for Avery Donor/i)).toBeTruthy();
  expect(
    screen.getByText(
      /^Checks and bank transfers [^.]*after the latest import aren’t shown yet\.$/u,
    ),
  ).toBeTruthy();
});

/** What the page's polite live regions currently say. */
function announced() {
  return screen
    .queryAllByRole("status")
    .map((status) => status.textContent?.trim() ?? "")
    .filter(Boolean);
}

test("says how many gifts match while a search narrows the list, from one region present from the start", () => {
  render(<DonorHistoryPage />, { wrapper: RouteLayer });
  const atFirstPaint = screen.getAllByRole("status");
  expect(announced()).toEqual([]);

  const search = screen.getByRole("textbox", { name: "Search giving history" });
  fireEvent.change(search, { target: { value: "jordan" } });
  expect(announced()).toEqual([`2 gifts match in ${thisYear}`]);

  const region = screen
    .getAllByRole("status")
    .find((status) => status.textContent === `2 gifts match in ${thisYear}`);

  assert.isDefined(region);
  expect(atFirstPaint).toContain(region);

  fireEvent.change(search, { target: { value: "nairobi" } });
  expect(announced()).toEqual([`1 gift matches in ${thisYear}`]);

  // No results is said once, by the same region, not again by the empty state.
  fireEvent.change(search, { target: { value: "nothing like this" } });
  expect(
    screen.getByText("Try another search, or clear the filters."),
  ).toBeTruthy();
  expect(announced()).toEqual([`No gifts match in ${thisYear}`]);
  expect(region.textContent).toBe(`No gifts match in ${thisYear}`);

  fireEvent.change(search, { target: { value: "" } });
  expect(announced()).toEqual([]);
});

test.each([
  ["Failed", `No gifts match in ${thisYear}: Failed`],
  ["Paid", `4 gifts match in ${thisYear}: Paid`],
])("counts the gifts the %s status filter leaves", async (choice, said) => {
  render(<DonorHistoryPage />, { wrapper: RouteLayer });
  fireEvent.click(screen.getByRole("button", { name: "Status: All statuses" }));
  fireEvent.click(await screen.findByRole("menuitemradio", { name: choice }));
  await screen.findByRole("button", { name: `Status: ${choice}` });
  expect(announced()).toEqual([said]);
});

test.each([
  ["Type", "All types", "One-time gift", "One-time"],
  ["Type", "All types", "Monthly gift", "Monthly"],
  ["Status", "All statuses", "Received, awaiting review", "Received"],
  ["Status", "All statuses", "Paid", "Paid"],
])(
  "the %s button shows the short form of %s once %s is chosen, and its name keeps the full choice",
  async (filter, all, choice, shown) => {
    render(<DonorHistoryPage />, { wrapper: RouteLayer });
    const idle = screen.getByRole("button", { name: `${filter}: ${all}` });
    expect(idle.textContent).toBe(filter);

    fireEvent.click(idle);
    fireEvent.click(await screen.findByRole("menuitemradio", { name: choice }));

    const chosen = await screen.findByRole("button", {
      name: `${filter}: ${choice}`,
    });

    expect(chosen.textContent).toBe(shown);
  },
);

test("clears a combined search and status filter and returns focus to search", async () => {
  render(<DonorHistoryPage />, { wrapper: RouteLayer });
  const search = screen.getByRole("textbox", { name: "Search giving history" });
  fireEvent.change(search, { target: { value: "missing" } });
  fireEvent.click(screen.getByRole("button", { name: "Status: All statuses" }));
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Failed" }));
  const focused = document.activeElement;
  assert.isNotNull(focused);
  fireEvent.keyDown(focused, { key: "Escape" });
  const clear = await screen.findByRole("button", { name: "Clear filters" });
  fireEvent.click(clear);
  expect(search).toHaveProperty("value", "");
  expect(
    screen.getByRole("button", { name: "Status: All statuses" }),
  ).toBeTruthy();
  expect(document.activeElement).toBe(search);
  expect(screen.queryByText("No gifts match", { exact: true })).toBeNull();
  expect(announced()).toEqual([]);
});

test("names the filters, so two choices that leave the same count each get it said", async () => {
  render(<DonorHistoryPage />, { wrapper: RouteLayer });
  fireEvent.click(screen.getByRole("button", { name: "Status: All statuses" }));
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Failed" }));
  await screen.findByRole("button", { name: "Status: Failed" });

  const region = screen
    .getAllByRole("status")
    .find((status) => status.textContent?.startsWith("No gifts match"));

  assert.isDefined(region);

  const before = region.textContent;
  expect(before).toBe(`No gifts match in ${thisYear}: Failed`);

  // A radio item keeps the menu open, so the next choice is one click away.
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: "Refunded" }),
  );
  await screen.findByRole("button", { name: "Status: Refunded" });
  expect(region.textContent).not.toBe(before);
  expect(region.textContent).toBe(`No gifts match in ${thisYear}: Refunded`);
});
