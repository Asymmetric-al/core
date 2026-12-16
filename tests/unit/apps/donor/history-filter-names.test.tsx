// @vitest-environment jsdom
import { getQueryClient } from "@asym/database/providers";
import { QueryClientProvider } from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { donorHistoryTransactionsCollection } from "../../../../packages/database/collections/donor-history";
import { ViewTransitionRouteLayerContext } from "@asym/lib/view-transitions";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import DonorHistoryPage from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/page-content";

function RouteLayer({ children }: { children: React.ReactNode }) {
  return (
    <QueryClientProvider client={getQueryClient()}>
      <ViewTransitionRouteLayerContext value>
        {children}
      </ViewTransitionRouteLayerContext>
    </QueryClientProvider>
  );
}

const unexpected: string[] = [];

async function loadHistory() {
  const client = getQueryClient();
  client.setQueryData(["donor", "history", "transactions"], []);
  await donorHistoryTransactionsCollection.preload();
}

beforeEach(() => {
  vi.stubGlobal("fetch", (path: string, init: RequestInit = {}) => {
    if (path === "/api/donor/portal" && init.method === "GET") {
      return new Promise<Response>(() => {});
    }

    unexpected.push(`${init.method} ${path}`);
    throw new Error(`Unexpected request ${path}`);
  });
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

afterEach(async () => {
  cleanup();
  await donorHistoryTransactionsCollection.cleanup();
  getQueryClient().clear();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }

  vi.unstubAllGlobals();
});

test("names each filter menu button by its filter as well as its value", async () => {
  await loadHistory();
  render(<DonorHistoryPage />, { wrapper: RouteLayer });
  expect(
    screen.getByRole("button", { name: "Type: All types" }).textContent,
  ).toBe("Type");

  const status = screen.getByRole("button", { name: "Status: All statuses" });
  fireEvent.click(status);
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Paid" }));

  // The visible value stays, and the name still says which filter it is.
  const filtered = await screen.findByRole("button", { name: "Status: Paid" });
  expect(filtered.textContent).toBe("Paid");
});
