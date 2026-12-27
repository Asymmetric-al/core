// @vitest-environment jsdom
import { ViewTransitionRouteLayerContext } from "@asym/lib/view-transitions";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { assert, afterEach, beforeEach, expect, test, vi } from "vitest";
import HistoryPage, {
  DonorHistoryView,
} from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/page-content";

import { donorHistoryTransactionsCollection } from "../../../../packages/database/collections/donor-history";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { useCalendarNow } from "@asym/lib/hooks";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";

const history = vi.hoisted(() => ({
  isError: false,
  isLoading: false,
  refetch: vi.fn(),
}));

function RouteLayer({ children }: { children: React.ReactNode }) {
  return (
    <ViewTransitionRouteLayerContext value>
      {children}
    </ViewTransitionRouteLayerContext>
  );
}

const client = new QueryClient({
  defaultOptions: { queries: { staleTime: Infinity, retry: false } },
});

function DonorHistoryPage() {
  const monthKey = useCalendarNow("month");

  return monthKey === null ? null : (
    <QueryClientProvider client={client}>
      <DonorHistoryView
        monthKey={monthKey}
        transactionsQuery={{ ...history, data: [] }}
      />
    </QueryClientProvider>
  );
}

const unexpected: string[] = [];

beforeEach(() => {
  client.setQueryData(["donor", "portal"], null);
  vi.stubGlobal("fetch", async (path: string) => {
    unexpected.push(path);
    throw new Error("Unexpected history read");
  });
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

afterEach(async () => {
  cleanup();
  vi.unstubAllEnvs();
  await donorHistoryTransactionsCollection.cleanup();
  getQueryClient().setQueryDefaults(["donor", "history", "transactions"], {});
  getQueryClient().clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  history.isError = false;
  history.isLoading = false;
  history.refetch.mockReset();
  client.clear();
  assert.deepEqual(unexpected.splice(0), []);
});

function failToLoad() {
  history.isError = true;
  const view = render(<DonorHistoryPage />, { wrapper: RouteLayer });
  const retry = screen.getByRole("button", { name: "Try again" });
  act(() => retry.focus());

  return { view, retry };
}

test("keeps the yearly summary card and the filters mounted while the gifts load", () => {
  history.isLoading = true;
  const { rerender } = render(<DonorHistoryPage />, { wrapper: RouteLayer });

  const summary = screen
    .getByText(/^Paid in \d{4}$/)
    .closest('[data-slot="card"]');

  const search = screen.getByRole<HTMLInputElement>("textbox", {
    name: "Search giving history",
  });

  fireEvent.change(search, { target: { value: "Jordan" } });
  expect(summary?.getAttribute("aria-busy")).toBe("true");
  expect(screen.queryByText("$0.00")).toBeNull();

  history.isLoading = false;
  rerender(<DonorHistoryPage />);

  expect(screen.getByText("$0.00").closest('[data-slot="card"]')).toBe(summary);
  expect(summary?.getAttribute("aria-busy")).not.toBe("true");
  expect(screen.getByRole("textbox", { name: "Search giving history" })).toBe(
    search,
  );
  expect(search.value).toBe("Jordan");
});

test("offers Try again instead of asking the donor to refresh the page", () => {
  failToLoad();
  expect(screen.getByRole("alert").textContent).toBe(
    "We couldn’t load your giving history.",
  );
  expect(screen.queryByText(/Refresh the page/)).toBeNull();
});

test("keeps focus on Try again while it retries, then moves it to the heading once the gifts load", async () => {
  const pending = Promise.withResolvers<unknown>();
  history.refetch.mockReturnValue(pending.promise);
  const { view, retry } = failToLoad();
  fireEvent.click(retry);
  expect(history.refetch).toHaveBeenCalledOnce();

  // The collection stays in its error state until the refetch lands.
  const busy = screen.getByRole("button", { name: "Trying again…" });
  expect(busy).toBe(retry);
  expect(busy.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(retry);
  fireEvent.click(busy);
  expect(history.refetch).toHaveBeenCalledOnce();

  history.isError = false;
  view.rerender(<DonorHistoryPage />);
  await act(async () => pending.resolve([{ isError: false, data: [] }]));
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
  expect(
    screen.getByRole("textbox", { name: "Search giving history" }),
  ).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { level: 1, name: "Giving history" }),
  );
});

test("returns to Try again and says so again when the retry fails", async () => {
  const pending = Promise.withResolvers<unknown>();
  history.refetch.mockReturnValue(pending.promise);
  const { view, retry } = failToLoad();
  const firstAlert = screen.getByRole("alert");
  fireEvent.click(retry);

  // A refetch the collection gives up on rejects rather than resolving.
  await act(async () => pending.reject(new Error("Still offline")));
  const again = screen.getByRole("button", { name: "Try again" });
  expect(again).toBe(retry);
  expect(again.getAttribute("aria-disabled")).not.toBe("true");
  expect(document.activeElement).toBe(again);
  const secondAlert = screen.getByRole("alert");
  expect(secondAlert).not.toBe(firstAlert);
  expect(secondAlert.textContent).toBe("We couldn’t load your giving history.");

  history.refetch.mockResolvedValue([{ isError: true }]);
  fireEvent.click(again);
  await act(async () => {});
  const third = screen.getByRole("alert");
  expect(third).not.toBe(secondAlert);
  expect(document.activeElement).toBe(again);

  history.refetch.mockResolvedValue([{ isError: false, data: [] }]);
  fireEvent.click(again);
  expect(history.refetch).toHaveBeenCalledTimes(3);
  history.isError = false;
  view.rerender(<DonorHistoryPage />);
  await act(async () => {});
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { level: 1, name: "Giving history" }),
  );
});

test("moves focus to the heading when the gifts recover on their own while Try again has focus", async () => {
  const pending = Promise.withResolvers<unknown>();
  history.refetch.mockReturnValue(pending.promise);
  const { view, retry } = failToLoad();
  fireEvent.click(retry);
  await act(async () => pending.reject(new Error("Still offline")));
  expect(document.activeElement).toBe(retry);

  // Later the connection returns and the collection refetches by itself,
  // removing the button the keyboard is on.
  history.isError = false;
  view.rerender(<DonorHistoryPage />);
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { level: 1, name: "Giving history" }),
  );
});

test("leaves focus alone when the gifts recover on their own while nothing has focus", async () => {
  const pending = Promise.withResolvers<unknown>();
  history.refetch.mockReturnValue(pending.promise);
  const { view } = failToLoad();
  // A tap on Safari does not focus the button; nothing holds focus.
  const focused = document.activeElement;
  assert.instanceOf(focused, HTMLElement);
  act(() => focused.blur());
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await act(async () => pending.reject(new Error("Still offline")));
  expect(document.activeElement).toBe(document.body);

  history.isError = false;
  view.rerender(<DonorHistoryPage />);
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
  expect(document.activeElement).toBe(document.body);
  expect(
    screen
      .getByRole("heading", { level: 1, name: "Giving history" })
      .hasAttribute("tabindex"),
  ).toBe(false);
});

test("the history page reads the transaction collection and keeps the search available", async () => {
  vi.setSystemTime(new Date("2024-12-01T12:00:00Z"));
  render(
    <QueryClientProvider client={client}>
      <HistoryPage />
    </QueryClientProvider>,
    { wrapper: RouteLayer },
  );
  await screen.findByRole("textbox", { name: "Search giving history" });
  await screen.findByText(
    /2 gifts to Clean Water Initiative and The Miller Family/,
  );
  expect(screen.getByText("$600.00")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Giving history" })).toBeTruthy();
});

test("Try again refetches the failed transaction collection and shows the returned gift", async () => {
  vi.stubEnv("NODE_ENV", "development");
  vi.setSystemTime(new Date("2024-12-01T12:00:00Z"));
  getQueryClient().setQueryDefaults(["donor", "history", "transactions"], {
    retry: false,
  });
  const pending = Promise.withResolvers<Response>();

  const read = vi
    .fn<() => Promise<Response>>()
    .mockResolvedValueOnce(new Response(null, { status: 500 }))
    .mockReturnValueOnce(pending.promise);

  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path === "/api/donor/portal" && init?.method === "GET") {
      return await read();
    }

    unexpected.push(path);
    throw new Error("Unexpected history read");
  });

  render(
    <QueryClientProvider client={client}>
      <HistoryPage />
    </QueryClientProvider>,
    { wrapper: RouteLayer },
  );
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(read).toHaveBeenCalledOnce();
  act(() => retry.focus());
  fireEvent.click(retry);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(screen.getByRole("button", { name: "Trying again…" })).toBe(retry);
  expect(document.activeElement).toBe(retry);

  const gift = {
    id: "TX-recovered",
    date: "2024-11-10",
    amount: 42,
    method: "Card",
    type: "One-Time",
    status: "Paid",
    designation: { name: "Recovered gift", type: "fund", avatarUrl: null },
    receiptFile: null,
  };

  await act(async () => {
    pending.resolve(Response.json({ portal: { donations: [gift] } }));
  });
  await screen.findByText(/1 gift to Recovered gift/);
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { level: 1, name: "Giving history" }),
  );
  expect(read).toHaveBeenCalledTimes(2);
});
