// @vitest-environment jsdom
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryClientProvider } from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { donorHistoryTransactionsCollection as history } from "../../../../packages/database/collections/donor-history";
import { ViewTransitionRouteLayerContext } from "@asym/lib/view-transitions";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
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

const scopeCue = `Search and filters change only the list below. The ${thisYear} summary stays the same.`;

function summaryTotal() {
  const label = screen.getByText(`Paid in ${thisYear}`, { exact: true });

  return label.nextElementSibling?.textContent;
}

test("keeps the year total whole while filters narrow the list, and says so beside it", async () => {
  render(<DonorHistoryPage />, { wrapper: RouteLayer });
  expect(summaryTotal()).toBe("$200.00");
  expect(screen.queryByText(scopeCue)).toBeNull();

  const search = screen.getByRole("textbox", { name: "Search giving history" });
  fireEvent.change(search, { target: { value: "jordan" } });
  expect(summaryTotal()).toBe("$200.00");
  expect(screen.getByText(scopeCue)).toBeTruthy();
  expect(screen.getByText(/checks and bank transfers.*import/i)).toBeTruthy();

  fireEvent.change(search, { target: { value: "" } });
  expect(screen.queryByText(scopeCue)).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Status: All statuses" }));
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Failed" }));
  await screen.findByRole("button", { name: "Status: Failed" });
  expect(summaryTotal()).toBe("$200.00");
  expect(screen.getByText(scopeCue)).toBeTruthy();
});

test("gives the same cue when older gifts are left out of a capped history", async () => {
  const client = getQueryClient();
  client.setQueryData(
    ["donor", "history", "transactions"],
    transactions.map((item, index) =>
      index === 0 ? { ...item, olderGiftsOmitted: true } : item,
    ),
  );
  render(<DonorHistoryPage />, { wrapper: RouteLayer });
  await expect(
    screen.findByText(`Paid in the ${thisYear} gifts shown`, { exact: true }),
  ).resolves.toBeTruthy();
  expect(screen.queryByText(scopeCue)).toBeNull();

  fireEvent.change(
    screen.getByRole("textbox", { name: "Search giving history" }),
    { target: { value: "nairobi" } },
  );
  expect(screen.getByText(scopeCue)).toBeTruthy();
});
