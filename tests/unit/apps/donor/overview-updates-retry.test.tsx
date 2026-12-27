// @vitest-environment jsdom

import { ViewTransitionRouteLayerContext } from "@asym/lib/view-transitions";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { Mock } from "vitest";
import { assert, afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  DonorDashboardMainBody as Dashboard,
  DonorDashboardView,
} from "../../../../apps/donor/features/donor/components/donor-dashboard-main-body";

import type { DonorFeedPost } from "@asym/database/hooks";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";

const feed = vi.hoisted<{
  isLoading: boolean;
  isPending: boolean;
  isPaused: boolean;
  error: Error | null;
  data: DonorFeedPost[] | undefined;
  refetch: Mock;
}>(() => ({
  isLoading: false,
  // Nothing has loaded or failed yet.
  isPending: false,
  // Offline, a load waits for the connection without fetching.
  isPaused: false,
  error: null,
  data: [],
  refetch: vi.fn(),
}));

const snapshot = {
  profile: { displayName: "Avery Lopez" },
  summary: { statementYears: [] },
  donations: [],
  recurringGifts: [],
};

const update = {
  id: "post-1",
  post_author_public_name: "Jordan Hale",
  title: "Wells completed in Kajiado",
  content: "Three new boreholes.",
  created_at: "2026-01-29T09:00:00.000Z",
};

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

const unexpected: string[] = [];

beforeEach(() => {
  client.setQueryData(["donor", "portal"], snapshot);
  client.setQueryData(["donor", "wallet"], { status: "linked", methods: [] });
  vi.stubGlobal("fetch", async (path: string) => {
    unexpected.push(path);
    throw new Error("Unexpected overview request");
  });
});

function DonorDashboardMainBody() {
  return (
    <QueryClientProvider client={client}>
      <DonorDashboardView
        feedQuery={{
          ...feed,
          data: feed.data ?? [],
          hasData: feed.data !== undefined,
          isFetching: feed.isLoading,
        }}
      />
    </QueryClientProvider>
  );
}

afterEach(() => {
  cleanup();
  feed.isLoading = false;
  feed.isPending = false;
  feed.isPaused = false;
  feed.error = null;
  feed.data = [];
  feed.refetch.mockReset();
  client.clear();
  vi.unstubAllGlobals();
  assert.deepEqual(unexpected.splice(0), []);
});

function latest() {
  return within(screen.getByRole("region", { name: "Latest update" }));
}

function more() {
  return within(screen.getByRole("region", { name: "More updates" }));
}

function failToLoad() {
  feed.error = new Error("Offline fixture");
  feed.data = undefined;

  return render(<DonorDashboardMainBody />, { wrapper: RouteLayer });
}

test("one failed overview request shows one message and retry for all updates", async () => {
  const read = vi.fn(async () =>
    Response.json({ error: "Service unavailable" }, { status: 503 }),
  );

  vi.stubGlobal("fetch", read);
  render(
    <QueryClientProvider client={client}>
      <Dashboard />
    </QueryClientProvider>,
    { wrapper: RouteLayer },
  );
  await latest().findByRole("alert");
  expect(read).toHaveBeenCalledOnce();
  expect(
    screen.getAllByText(/Updates couldn['’]t load right now/),
  ).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Try again" })).toBe(
    latest().getByRole("button", { name: "Try again" }),
  );
  expect(screen.queryByRole("region", { name: "More updates" })).toBeNull();
  expect(
    latest().getByRole("link", { name: "Go to Updates" }).getAttribute("href"),
  ).toBe("/donor-dashboard/feed");
  expect(
    screen.getAllByRole("alert").map((alert) => alert.textContent),
  ).toEqual(["Updates couldn't load right now"]);
});

test("keeps focus on Try again while updates load again, then moves it to the heading", async () => {
  const pending = Promise.withResolvers<unknown>();
  feed.refetch.mockReturnValue(pending.promise);
  const view = failToLoad();
  const retry = latest().getByRole("button", { name: "Try again" });
  act(() => retry.focus());
  fireEvent.click(retry);
  expect(feed.refetch).toHaveBeenCalledOnce();

  feed.error = null;
  feed.isLoading = true;
  view.rerender(<DonorDashboardMainBody />);
  const busy = screen.getByRole("button", { name: "Trying again…" });
  expect(busy).toBe(retry);
  expect(busy.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(retry);
  expect(screen.queryByRole("region", { name: "More updates" })).toBeNull();
  fireEvent.click(busy);
  expect(feed.refetch).toHaveBeenCalledOnce();

  feed.isLoading = false;
  feed.data = [update, { ...update, id: "post-2", title: "Clinic opened" }];
  view.rerender(<DonorDashboardMainBody />);
  await act(async () => pending.resolve({ isError: false, data: feed.data }));
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
  expect(
    latest().getByRole("heading", { name: "Wells completed in Kajiado" }),
  ).toBeTruthy();
  expect(more().getByText("Clinic opened")).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { level: 1, name: "Welcome back, Avery" }),
  );
});

test("returns to Try again and says so again when updates still don’t load", async () => {
  const pending = Promise.withResolvers<unknown>();
  feed.refetch.mockReturnValue(pending.promise);
  const view = failToLoad();
  const firstAlert = screen.getByRole("alert");
  const retry = latest().getByRole("button", { name: "Try again" });
  act(() => retry.focus());
  fireEvent.click(retry);

  feed.error = null;
  feed.isLoading = true;
  view.rerender(<DonorDashboardMainBody />);
  expect(document.activeElement).toBe(retry);

  feed.isLoading = false;
  feed.error = new Error("Still offline");
  view.rerender(<DonorDashboardMainBody />);
  await act(async () => pending.resolve({ isError: true, error: feed.error }));
  const again = latest().getByRole("button", { name: "Try again" });
  expect(again).toBe(retry);
  expect(again.getAttribute("aria-disabled")).not.toBe("true");
  expect(document.activeElement).toBe(again);
  // A new alert, so the failure is announced again.
  const secondAlert = screen.getByRole("alert");
  expect(secondAlert).not.toBe(firstAlert);
  expect(secondAlert.textContent).toBe("Updates couldn't load right now");
});

test("leaves focus alone when updates recover on their own after a retry that failed again", async () => {
  const pending = Promise.withResolvers<unknown>();
  feed.refetch.mockReturnValue(pending.promise);
  const view = failToLoad();
  // A tap on Safari does not focus the button; nothing holds focus.
  fireEvent.click(latest().getByRole("button", { name: "Try again" }));
  expect(document.activeElement).toBe(document.body);

  feed.error = new Error("Still offline");
  view.rerender(<DonorDashboardMainBody />);
  await act(async () => pending.resolve({ isError: true, error: feed.error }));
  expect(latest().getByRole("button", { name: "Try again" })).toBeTruthy();

  // Later the connection returns and the query refetches by itself.
  feed.error = null;
  feed.data = [update];
  view.rerender(<DonorDashboardMainBody />);
  expect(
    latest().getByRole("heading", { name: "Wells completed in Kajiado" }),
  ).toBeTruthy();
  const heading = screen.getByRole("heading", { level: 1 });
  expect(document.activeElement).toBe(document.body);
  expect(heading.hasAttribute("tabindex")).toBe(false);
});

const heading = () => screen.getByRole("heading", { level: 1 });

test("shows updates loading, not an empty feed, while a first load waits offline for the connection", () => {
  // Nothing has loaded or failed, and nothing is fetching.
  feed.isPending = true;
  feed.isPaused = true;
  render(<DonorDashboardMainBody />, { wrapper: RouteLayer });
  expect(
    latest().getByRole("status", {
      name: "Loading the latest ministry update",
    }),
  ).toBeTruthy();
  expect(screen.queryByText("No ministry updates yet")).toBeNull();
  expect(
    more().queryByText(
      "New updates from the missionaries you support will show up here.",
    ),
  ).toBeNull();
  expect(
    screen
      .getByRole("region", { name: "More updates" })
      .querySelector('[aria-busy="true"]'),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
});

test("moves focus to the heading on automatic recovery from an uncached failure", async () => {
  const pending = Promise.withResolvers<unknown>();
  feed.refetch.mockReturnValue(pending.promise);
  const view = failToLoad();
  const retry = latest().getByRole("button", { name: "Try again" });
  act(() => retry.focus());
  fireEvent.click(retry);
  feed.error = new Error("Still offline");
  view.rerender(<DonorDashboardMainBody />);
  await act(async () => pending.resolve({ isError: true, error: feed.error }));
  expect(document.activeElement).toBe(retry);

  // Later the connection returns and the query refetches by itself. With
  // nothing cached it loads afresh, removing the button the keyboard is on.
  feed.error = null;
  feed.isLoading = true;
  view.rerender(<DonorDashboardMainBody />);
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
  expect(document.activeElement).toBe(heading());

  feed.isLoading = false;
  feed.data = [update, { ...update, id: "post-2", title: "Clinic opened" }];
  view.rerender(<DonorDashboardMainBody />);
  expect(more().getByText("Clinic opened")).toBeTruthy();
  expect(document.activeElement).toBe(heading());
});

test("moves focus to the heading when updates recover on their own while the latest update's Try again has focus", async () => {
  const pending = Promise.withResolvers<unknown>();
  feed.refetch.mockReturnValue(pending.promise);
  // A refresh failed over a cached update, so the error shows while the
  // update is kept.
  feed.error = new Error("Offline fixture");
  feed.data = [update];
  const view = render(<DonorDashboardMainBody />, { wrapper: RouteLayer });
  const retry = latest().getByRole("button", { name: "Try again" });
  act(() => retry.focus());
  fireEvent.click(retry);
  view.rerender(<DonorDashboardMainBody />);
  await act(async () => pending.resolve({ isError: true, error: feed.error }));
  expect(document.activeElement).toBe(retry);

  // Later a refetch the donor did not ask for succeeds.
  feed.error = null;
  view.rerender(<DonorDashboardMainBody />);
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
  expect(
    latest().getByRole("heading", { name: "Wells completed in Kajiado" }),
  ).toBeTruthy();
  expect(document.activeElement).toBe(heading());
});

test("moves focus to the heading when updates recover on their own to an empty feed while the latest update's Try again has focus", async () => {
  const pending = Promise.withResolvers<unknown>();
  feed.refetch.mockReturnValue(pending.promise);
  // A refresh of a loaded, empty feed failed.
  feed.error = new Error("Offline fixture");
  const view = render(<DonorDashboardMainBody />, { wrapper: RouteLayer });
  const retry = latest().getByRole("button", { name: "Try again" });
  act(() => retry.focus());
  fireEvent.click(retry);
  view.rerender(<DonorDashboardMainBody />);
  await act(async () => pending.resolve({ isError: true, error: feed.error }));
  expect(document.activeElement).toBe(retry);

  feed.error = null;
  view.rerender(<DonorDashboardMainBody />);
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
  expect(latest().getByText("No ministry updates yet")).toBeTruthy();
  expect(document.activeElement).toBe(heading());
});

test("hands off focus when a failed refresh removes the focused updates list", () => {
  feed.data = [update, { ...update, id: "post-2", title: "Clinic opened" }];
  const view = render(<DonorDashboardMainBody />, { wrapper: RouteLayer });
  const allUpdates = more().getByRole("link", { name: "All updates" });
  act(() => allUpdates.focus());

  feed.error = new Error("Offline fixture");
  view.rerender(<DonorDashboardMainBody />);
  expect(screen.queryByText("Clinic opened")).toBeNull();
  expect(document.activeElement).toBe(heading());
  expect(latest().getByRole("link", { name: "Go to Updates" })).toBeTruthy();
});

test("keeps focus on Go to Updates when a refresh of an empty feed fails on its own", () => {
  // A loaded, empty feed: the latest update offers only Go to Updates.
  const view = render(<DonorDashboardMainBody />, { wrapper: RouteLayer });
  const goToUpdates = latest().getByRole("link", { name: "Go to Updates" });
  act(() => goToUpdates.focus());

  // A refetch the donor did not start fails; the failure view adds Try again
  // beside the same link, which keeps focus.
  feed.error = new Error("Offline fixture");
  view.rerender(<DonorDashboardMainBody />);
  expect(latest().getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(document.activeElement).toBe(goToUpdates);
});

test("the overview requests five updates and renders the returned title", async () => {
  const read = vi.fn(async (path: string, init?: RequestInit) => {
    if (
      path === "/api/posts?status=published&limit=5" &&
      (init?.method ?? "GET") === "GET"
    ) {
      return Response.json({ posts: [update] });
    }

    unexpected.push(path);
    throw new Error("Unexpected overview request");
  });

  vi.stubGlobal("fetch", read);
  render(
    <QueryClientProvider client={client}>
      <Dashboard />
    </QueryClientProvider>,
    { wrapper: RouteLayer },
  );
  await latest().findByRole("heading", { name: update.title });
  expect(read).toHaveBeenCalledOnce();
});

test("keeps an empty Overview feed through a failed refresh and retry, then withdraws it on refusal", async () => {
  const retry = Promise.withResolvers<Response>();

  const read = vi
    .fn<() => Promise<Response>>()
    .mockResolvedValueOnce(Response.json({ posts: [] }))
    .mockResolvedValueOnce(new Response("{}", { status: 500 }))
    .mockReturnValueOnce(retry.promise)
    .mockResolvedValueOnce(new Response("{}", { status: 403 }));

  vi.stubGlobal("fetch", read);
  render(
    <QueryClientProvider client={client}>
      <Dashboard />
    </QueryClientProvider>,
    { wrapper: RouteLayer },
  );
  const empty = await latest().findByText("No ministry updates yet");

  const refresh = () =>
    client.refetchQueries({ queryKey: ["donor-feed-posts"] });

  await act(refresh);

  const notice = await screen.findByText(
    "These are the last loaded updates. They may be out of date.",
  );

  expect(latest().getByText("No ministry updates yet")).toBe(empty);
  expect(more().getByRole("link", { name: "All updates" })).toBeTruthy();
  expect(latest().queryByRole("alert")).toBeNull();

  const button = screen.getByRole("button", { name: "Retry" });
  act(() => {
    button.focus();
    button.click();
    button.click();
  });
  await waitFor(() =>
    expect(button.getAttribute("aria-disabled")).toBe("true"),
  );
  fireEvent.click(button);
  expect(read).toHaveBeenCalledTimes(3);
  expect(latest().getByText("No ministry updates yet")).toBe(empty);
  await act(async () => retry.resolve(Response.json({ posts: [] })));
  await waitFor(() => expect(notice.isConnected).toBe(false));
  expect(latest().getByText("No ministry updates yet")).toBe(empty);
  expect(document.activeElement).toBe(heading());

  await act(refresh);
  await latest().findByRole("alert");
  expect(screen.queryByText("No ministry updates yet")).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(read).toHaveBeenCalledTimes(4);
});

test("keeps updates after a 500 and moves focus when a refusal removes Retry", () => {
  feed.data = [update];
  feed.error = Object.assign(new Error("Server error"), { status: 500 });
  const view = render(<DonorDashboardMainBody />, { wrapper: RouteLayer });

  expect(latest().getByRole("heading", { name: update.title })).toBeTruthy();

  const notice = screen.getByText(
    "These are the last loaded updates. They may be out of date.",
  );

  expect(notice.closest("[role=status]")).not.toBeNull();
  expect(
    screen.queryAllByText(/Updates couldn['’]t load right now/),
  ).toHaveLength(0);

  act(() => screen.getByRole("button", { name: "Retry" }).focus());
  feed.error = Object.assign(new Error("Forbidden"), { status: 403 });
  feed.data = undefined;
  view.rerender(<DonorDashboardMainBody />);
  expect(latest().getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(document.activeElement).toBe(heading());
});

test("clears the updates and shows the full error view on a 403 refusal", () => {
  feed.data = [update];
  feed.error = Object.assign(new Error("Forbidden"), { status: 403 });
  render(<DonorDashboardMainBody />, { wrapper: RouteLayer });

  expect(
    screen.getAllByText(/Updates couldn['’]t load right now/),
  ).toHaveLength(1);
  expect(
    screen.queryByText(
      "These are the last loaded updates. They may be out of date.",
    ),
  ).toBeNull();
});
