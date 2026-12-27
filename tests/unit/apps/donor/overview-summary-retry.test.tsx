// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { ViewTransitionRouteLayerContext } from "@asym/lib/view-transitions";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DonorDashboardMainBody } from "../../../../apps/donor/features/donor/components/donor-dashboard-main-body";

import { getQueryClient, QueryProvider } from "@asym/database/providers";

const client = getQueryClient();
const defaults = client.getDefaultOptions();
const portalKey = ["donor", "portal"];
const walletKey = ["donor", "wallet"];
const load = vi.fn<() => Promise<Response>>();

const transport = vi.fn(async (path: string, init: RequestInit) => {
  if (
    path === "/api/donor/payment-methods" &&
    (init.method ?? "GET") === "GET"
  ) {
    return await pending.promise;
  }

  if (path === "/api/donor/portal" && init.method === "GET") {
    return await load();
  }

  throw new Error(`Unexpected request: ${path}`);
});

let pending: ReturnType<typeof Promise.withResolvers<Response>>;

function query(key: string[]) {
  return client
    .getQueryCache()
    .build(client, client.defaultQueryOptions({ queryKey: key }));
}

const snapshot = {
  profile: { displayName: "Avery Lopez" },
  summary: { statementYears: [] },
  donations: [],
  recurringGifts: [],
};

beforeEach(() => {
  client.clear();
  client.setDefaultOptions({
    queries: {
      ...client.getDefaultOptions().queries,
      retry: false,
      retryOnMount: false,
      refetchOnMount: false,
    },
  });
  pending = Promise.withResolvers<Response>();
  load.mockImplementation(() => pending.promise);
  vi.stubGlobal("fetch", transport);
  client.setQueryData(["donor-feed-posts", "published", 5], []);
  client.setQueryData(walletKey, { status: "unavailable", methods: [] });
});

function Overview() {
  return (
    <QueryProvider>
      <ViewTransitionRouteLayerContext.Provider value={true}>
        <DonorDashboardMainBody />
      </ViewTransitionRouteLayerContext.Provider>
    </QueryProvider>
  );
}

afterEach(() => {
  cleanup();
  client.clear();
  client.setDefaultOptions(defaults);
  pending.resolve(Response.json({ portal: snapshot }));
  vi.unstubAllGlobals();

  for (const result of transport.mock.settledResults) {
    if (result.type === "rejected") {
      throw result.value;
    }
  }
});

function failToLoad() {
  query(portalKey).setState({
    error: new Error("Offline fixture"),
    status: "error",
    errorUpdateCount: 1,
  });
  const view = render(<Overview />);
  const retry = screen.getByRole("button", { name: "Try again" });
  act(() => retry.focus());

  return { view, retry };
}

test("offers Try again instead of asking the donor to refresh the page", () => {
  failToLoad();
  expect(screen.getByRole("alert").textContent).toBe(
    "We couldn’t load your giving summary.",
  );
  expect(screen.queryByText(/Refresh the page/)).toBeNull();
});

test.each([
  {
    missing: "donations",
    data: { recurringGifts: [], donationsComplete: true },
  },
  { missing: "recurring gifts", data: { donations: [] } },
])("retries a successful response missing $missing", async ({ data }) => {
  client.setQueryData(portalKey, { profile: snapshot.profile, ...data });
  render(<Overview />);

  expect(screen.queryByText("$0.00")).toBeNull();
  expect(screen.queryByText("0 gifts")).toBeNull();
  expect(screen.queryByText("None scheduled")).toBeNull();
  expect(screen.getByRole("alert").textContent).toBe(
    "We couldn’t load your giving summary.",
  );
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
    "Welcome back, Avery",
  );
  expect(screen.getByRole("link", { name: "All updates" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(load).toHaveBeenCalledExactlyOnceWith();
  expect(screen.getByRole("button", { name: "Trying again…" })).toBeTruthy();

  await act(async () => pending.resolve(Response.json({ portal: snapshot })));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("$0.00")).toBeTruthy();
  expect(screen.getByText("0 gifts")).toBeTruthy();
  expect(screen.getByText("None scheduled")).toBeTruthy();
});

test("keeps focus on Try again while it retries, then moves it to the heading once the summary loads", async () => {
  const { view, retry } = failToLoad();
  fireEvent.click(retry);
  expect(load).toHaveBeenCalledOnce();

  // With nothing cached, TanStack Query clears the error and loads again; the
  // button stays put instead of giving way to the skeleton.
  view.rerender(<Overview />);
  const busy = screen.getByRole("button", { name: "Trying again…" });
  expect(busy).toBe(retry);
  expect(busy.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(retry);
  fireEvent.click(busy);
  expect(load).toHaveBeenCalledOnce();

  await act(async () => pending.resolve(Response.json({ portal: snapshot })));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: /Try/ })).toBeNull(),
  );
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
  expect(screen.getByRole("region", { name: "Next gift" })).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { level: 1, name: "Welcome back, Avery" }),
  );
});

test("returns to Try again and says so again when the retry fails", async () => {
  const { view, retry } = failToLoad();
  const firstAlert = screen.getByRole("alert");
  fireEvent.click(retry);

  view.rerender(<Overview />);

  await act(async () =>
    pending.resolve(Response.json({ error: "Still offline" }, { status: 503 })),
  );
  await screen.findByRole("button", { name: "Try again" });
  const again = screen.getByRole("button", { name: "Try again" });
  expect(again).toBe(retry);
  expect(again.getAttribute("aria-disabled")).not.toBe("true");
  expect(document.activeElement).toBe(again);
  // A new alert, so the failure is announced again.
  const secondAlert = screen.getByRole("alert");
  expect(secondAlert).not.toBe(firstAlert);
  expect(secondAlert.textContent).toBe("We couldn’t load your giving summary.");

  load.mockResolvedValue(Response.json({ portal: snapshot }));
  fireEvent.click(again);
  expect(load).toHaveBeenCalledTimes(2);
  await screen.findByText("Welcome back, Avery");
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { level: 1, name: "Welcome back, Avery" }),
  );
});

const heading = () => screen.getByRole("heading", { level: 1 });

test("hydrates without changing the first frame when the browser is in statement season", async () => {
  const container = document.createElement("div");
  const recoverable = vi.fn<() => void>();
  let root: ReturnType<typeof hydrateRoot> | undefined;
  vi.useFakeTimers({ toFake: ["Date"] });

  try {
    vi.setSystemTime(new Date(2025, 11, 2));
    client.setQueryData(["donor-feed-posts", "published", 5], []);
    client.setQueryData(walletKey, { status: "unavailable", methods: [] });
    container.innerHTML = renderToString(<Overview />);
    document.body.append(container);

    vi.setSystemTime(new Date(2026, 1, 2));
    await act(async () => {
      root = hydrateRoot(container, <Overview />, {
        onRecoverableError: recoverable,
      });
    });
    expect(recoverable).not.toHaveBeenCalled();
  } finally {
    await act(async () => root?.unmount());
    container.remove();
    vi.useRealTimers();
  }
});

test("replaces the loading cards with the settled Home sections", () => {
  const view = render(<Overview />);
  const nextGift = screen.getByRole("region", { name: "Next gift" });
  const supported = screen.getByRole("region", { name: "Who you support" });
  const latest = screen.getByRole("region", { name: "Latest update" });
  expect(screen.queryByRole("link", { name: "Find a missionary" })).toBeNull();
  expect(screen.queryByText("None scheduled")).toBeNull();

  client.setQueryData(portalKey, snapshot);
  view.rerender(<Overview />);

  expect(nextGift.isConnected).toBe(false);
  expect(supported.isConnected).toBe(false);
  expect(latest.isConnected).toBe(false);
  expect(screen.getByRole("region", { name: "Next gift" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Who you support" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Latest update" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Find a missionary" })).toBeNull();
  expect(
    screen
      .queryAllByRole("link")
      .map((link) => link.getAttribute("href"))
      .filter((href) => href === "/workers"),
  ).toEqual([]);
  expect(screen.getByText("None scheduled")).toBeTruthy();
});

test("reveals content when the wallet is unavailable and keeps it revealed while retrying", () => {
  client.setQueryData(portalKey, snapshot);
  query(walletKey).setState({
    status: "pending",
    fetchStatus: "fetching",
    data: undefined,
    dataUpdateCount: 0,
  });
  const view = render(<Overview />);
  expect(screen.queryByRole("link", { name: "All updates" })).toBeNull();

  client.setQueryData(walletKey, { status: "unavailable", methods: [] });
  view.rerender(<Overview />);
  expect(screen.queryByRole("region", { name: "Needs attention" })).toBeNull();
  const updates = screen.getByRole("link", { name: "All updates" });
  updates.focus();

  query(walletKey).setState({
    status: "pending",
    fetchStatus: "fetching",
    data: undefined,
  });
  view.rerender(<Overview />);
  expect(screen.getByRole("link", { name: "All updates" })).toBe(updates);
  expect(document.activeElement).toBe(updates);
});

test("shows the giving summary loading, not a failure, while a first load waits offline for the connection", () => {
  // Nothing has loaded or failed, and nothing is fetching.
  query(portalKey).setState({ status: "pending", fetchStatus: "paused" });
  render(<Overview />);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    screen.queryByText("We couldn’t load your giving summary."),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
  expect(
    screen
      .getByRole("region", { name: "Who you support" })
      .closest('[aria-busy="true"]'),
  ).toBeTruthy();
  expect(
    screen.getByRole("status", { name: "Loading the latest ministry update" }),
  ).toBeTruthy();
  expect(screen.queryByRole("link", { name: "All updates" })).toBeNull();
});

test("moves focus to the heading when the summary recovers on its own while Try again has focus", async () => {
  const { view, retry } = failToLoad();
  fireEvent.click(retry);
  await act(async () =>
    pending.resolve(Response.json({ error: "Still offline" }, { status: 503 })),
  );
  await screen.findByRole("button", { name: "Try again" });
  expect(document.activeElement).toBe(retry);

  // Later the connection returns and the query refetches by itself. With
  // nothing cached it loads afresh, removing the button the keyboard is on.
  query(portalKey).setState({
    status: "pending",
    error: null,
    fetchStatus: "fetching",
  });
  view.rerender(<Overview />);
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
  expect(document.activeElement).toBe(heading());

  client.setQueryData(portalKey, snapshot);
  view.rerender(<Overview />);
  expect(screen.getByRole("region", { name: "Next gift" })).toBeTruthy();
  expect(document.activeElement).toBe(heading());
});

test("keeps the loaded summary and shows a retained notice on a transient 500 refresh failure", async () => {
  client.setQueryData(portalKey, snapshot);
  render(<Overview />);

  expect(screen.getByRole("region", { name: "Next gift" })).toBeTruthy();
  query(portalKey).setState({
    status: "error",
    error: Object.assign(new Error("Server error"), { status: 500 }),
    errorUpdateCount: 1,
  });

  await waitFor(() =>
    expect(
      screen.getByText(
        "These are your last loaded totals. They may be out of date.",
      ),
    ).toBeTruthy(),
  );

  const notice = screen.getByText(
    "These are your last loaded totals. They may be out of date.",
  );

  expect(notice.closest("[role=status]")).not.toBeNull();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(screen.getByRole("region", { name: "Next gift" })).toBeTruthy();

  const retry = screen.getByRole("button", { name: "Retry" });
  const before = load.mock.calls.length;
  act(() => retry.focus());
  fireEvent.click(retry);
  fireEvent.click(retry);
  expect(load).toHaveBeenCalledTimes(before + 1);
  await act(async () => pending.resolve(new Response(null, { status: 403 })));
  await screen.findByText("We couldn’t load your giving summary.");
  expect(client.getQueryData(portalKey)).toBeUndefined();
  expect(document.activeElement).toBe(heading());
});

test.each(["Retry", "All updates"])(
  "handles automatic summary recovery with focus on %s",
  (focused) => {
    client.setQueryData(portalKey, snapshot);
    query(portalKey).setState({
      status: "error",
      error: Object.assign(new Error("Server error"), { status: 500 }),
    });
    const view = render(<Overview />);
    const retry = screen.getByRole("button", { name: "Retry" });
    const updates = screen.getByRole("link", { name: "All updates" });
    act(() => retry.focus());

    if (focused === "All updates") {
      act(() => updates.focus());
    }

    client.setQueryData(portalKey, snapshot);
    view.rerender(<Overview />);
    expect(retry.isConnected).toBe(false);
    expect(document.activeElement).toBe(
      focused === "Retry" ? heading() : updates,
    );
  },
);

test("clears the summary and shows Try again on a 403 refusal", async () => {
  client.setQueryData(portalKey, snapshot);
  render(<Overview />);

  query(portalKey).setState({
    status: "error",
    error: Object.assign(new Error("Forbidden"), { status: 403 }),
    errorUpdateCount: 1,
  });

  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy(),
  );

  expect(
    screen.queryByText(
      "These are your last loaded totals. They may be out of date.",
    ),
  ).toBeNull();
});
