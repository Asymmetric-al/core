// @vitest-environment jsdom
import { ViewTransitionRouteLayerContext } from "@asym/lib/view-transitions";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import DonorHistoryPage from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/page-content";

function RouteLayer({ children }: { children: React.ReactNode }) {
  return (
    <ViewTransitionRouteLayerContext value>
      {children}
    </ViewTransitionRouteLayerContext>
  );
}

vi.mock("@asym/database/hooks", () => ({
  useDonorHistoryTransactions: () => ({
    data: [],
    isLoading: false,
    isError: false,
  }),
  useDonorPortalSnapshot: () => ({ data: undefined }),
}));

vi.mock("next/dynamic", () => ({
  default: () =>
    function MonthlyGivingChartStub() {
      return <svg data-testid="monthly-giving-chart" />;
    },
}));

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
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("names each filter menu button by its filter as well as its value", async () => {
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
