/** @vitest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import React from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, test, vi } from "vitest";

const portal = vi.hoisted(() => ({
  isLoading: false,
  // Offline, a load waits for the connection without fetching.
  isPaused: false,
  error: null as Error | null,
  data: undefined as unknown,
  refetch: vi.fn(),
}));

const wallet = vi.hoisted(() => ({ isPending: false, isFetched: true }));

const snapshot = {
  profile: { displayName: "Avery Lopez" },
  summary: { statementYears: [] },
  donations: [],
  recurringGifts: [],
};

vi.mock("@asym/database/hooks", () => ({
  // Like TanStack Query: pending while nothing has loaded and the latest
  // attempt has not failed.
  useDonorPortalSnapshot: () => ({
    ...portal,
    isPending: portal.data === undefined && !portal.error,
  }),
  useDonorWallet: () => ({
    ...wallet,
    data: wallet.isPending ? undefined : { status: "unavailable", methods: [] },
  }),
  useDonorFeedPosts: () => ({ data: [], isLoading: false, error: null }),
  mapToRecentUpdate: (post: unknown) => post,
  formatPostRelativeTime: () => "Today",
  postAuthorName: () => "Jordan Hale",
  postImages: () => [],
  postTitle: () => "",
}));

vi.mock("@asym/lib/view-transitions", () => ({
  useWithinViewTransitionRouteLayer: () => true,
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: React.PropsWithChildren<{ href: string }>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

import { DonorDashboardMainBody } from "../../../../apps/donor/features/donor/components/donor-dashboard-main-body";

function deferred<T>() {
  let resolve!: (value: T) => void;

  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

afterEach(() => {
  cleanup();
  portal.isLoading = false;
  portal.isPaused = false;
  portal.error = null;
  portal.data = undefined;
  portal.refetch.mockReset();
  wallet.isPending = false;
  wallet.isFetched = true;
});

function failToLoad() {
  portal.error = new Error("Offline fixture");
  portal.data = undefined;
  const view = render(<DonorDashboardMainBody />);
  const retry = screen.getByRole("button", { name: "Try again" });
  act(() => retry.focus());

  return { view, retry };
}

it("offers Try again instead of asking the donor to refresh the page", () => {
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
  const pending = deferred<unknown>();
  portal.data = { profile: snapshot.profile, ...data };
  portal.refetch.mockReturnValue(pending.promise);
  const view = render(<DonorDashboardMainBody />);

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
  expect(portal.refetch).toHaveBeenCalledExactlyOnceWith();
  expect(screen.getByRole("button", { name: "Trying again…" })).toBeTruthy();

  portal.data = snapshot;
  view.rerender(<DonorDashboardMainBody />);
  await act(async () => pending.resolve({ isError: false, data: snapshot }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("$0.00")).toBeTruthy();
  expect(screen.getByText("0 gifts")).toBeTruthy();
  expect(screen.getByText("None scheduled")).toBeTruthy();
});

it("keeps focus on Try again while it retries, then moves it to the heading once the summary loads", async () => {
  const pending = deferred<unknown>();
  portal.refetch.mockReturnValue(pending.promise);
  const { view, retry } = failToLoad();
  fireEvent.click(retry);
  expect(portal.refetch).toHaveBeenCalledOnce();

  // With nothing cached, TanStack Query clears the error and loads again; the
  // button stays put instead of giving way to the skeleton.
  portal.error = null;
  portal.isLoading = true;
  view.rerender(<DonorDashboardMainBody />);
  const busy = screen.getByRole("button", { name: "Trying again…" });
  expect(busy).toBe(retry);
  expect(busy.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(retry);
  fireEvent.click(busy);
  expect(portal.refetch).toHaveBeenCalledOnce();

  portal.isLoading = false;
  portal.data = snapshot;
  await act(async () => pending.resolve({ isError: false, data: snapshot }));
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
  expect(screen.getByRole("region", { name: "Next gift" })).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { level: 1, name: "Welcome back, Avery" }),
  );
});

it("returns to Try again and says so again when the retry fails", async () => {
  const pending = deferred<unknown>();
  portal.refetch.mockReturnValue(pending.promise);
  const { view, retry } = failToLoad();
  const firstAlert = screen.getByRole("alert");
  fireEvent.click(retry);

  portal.error = null;
  portal.isLoading = true;
  view.rerender(<DonorDashboardMainBody />);

  portal.isLoading = false;
  portal.error = new Error("Still offline");
  await act(async () =>
    pending.resolve({ isError: true, error: portal.error }),
  );
  const again = screen.getByRole("button", { name: "Try again" });
  expect(again).toBe(retry);
  expect(again.getAttribute("aria-disabled")).not.toBe("true");
  expect(document.activeElement).toBe(again);
  // A new alert, so the failure is announced again.
  const secondAlert = screen.getByRole("alert");
  expect(secondAlert).not.toBe(firstAlert);
  expect(secondAlert.textContent).toBe("We couldn’t load your giving summary.");

  portal.refetch.mockResolvedValue({ isError: false, data: snapshot });
  fireEvent.click(again);
  expect(portal.refetch).toHaveBeenCalledTimes(2);
  portal.error = null;
  portal.data = snapshot;
  await act(async () => {});
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { level: 1, name: "Welcome back, Avery" }),
  );
});

const heading = () => screen.getByRole("heading", { level: 1 });

it("hydrates without changing the first frame when the browser is in statement season", async () => {
  portal.isLoading = true;
  const container = document.createElement("div");
  const recoverable = vi.fn();
  let root: ReturnType<typeof hydrateRoot> | undefined;
  vi.useFakeTimers({ toFake: ["Date"] });

  try {
    vi.setSystemTime(new Date(2025, 11, 2));
    container.innerHTML = renderToString(<DonorDashboardMainBody />);
    document.body.append(container);

    vi.setSystemTime(new Date(2026, 1, 2));
    await act(async () => {
      root = hydrateRoot(container, <DonorDashboardMainBody />, {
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

it("replaces the loading cards with the settled Home sections", () => {
  portal.isLoading = true;
  const view = render(<DonorDashboardMainBody />);
  const nextGift = screen.getByRole("region", { name: "Next gift" });
  const supported = screen.getByRole("region", { name: "Who you support" });
  const latest = screen.getByRole("region", { name: "Latest update" });
  expect(screen.queryByRole("link", { name: "Find a missionary" })).toBeNull();
  expect(screen.queryByText("None scheduled")).toBeNull();

  portal.isLoading = false;
  portal.data = snapshot;
  view.rerender(<DonorDashboardMainBody />);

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

it("reveals content when the wallet is unavailable and keeps it revealed while retrying", () => {
  portal.data = snapshot;
  wallet.isPending = true;
  wallet.isFetched = false;
  const view = render(<DonorDashboardMainBody />);
  expect(screen.queryByRole("link", { name: "All updates" })).toBeNull();

  wallet.isPending = false;
  wallet.isFetched = true;
  view.rerender(<DonorDashboardMainBody />);
  expect(screen.queryByRole("region", { name: "Needs attention" })).toBeNull();
  const updates = screen.getByRole("link", { name: "All updates" });
  updates.focus();

  wallet.isPending = true;
  view.rerender(<DonorDashboardMainBody />);
  expect(screen.getByRole("link", { name: "All updates" })).toBe(updates);
  expect(document.activeElement).toBe(updates);
});

it("shows the giving summary loading, not a failure, while a first load waits offline for the connection", () => {
  // Nothing has loaded or failed, and nothing is fetching.
  portal.isPaused = true;
  render(<DonorDashboardMainBody />);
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

it("moves focus to the heading when the summary recovers on its own while Try again has focus", async () => {
  const pending = deferred<unknown>();
  portal.refetch.mockReturnValue(pending.promise);
  const { view, retry } = failToLoad();
  fireEvent.click(retry);
  portal.error = new Error("Still offline");
  await act(async () =>
    pending.resolve({ isError: true, error: portal.error }),
  );
  expect(document.activeElement).toBe(retry);

  // Later the connection returns and the query refetches by itself. With
  // nothing cached it loads afresh, removing the button the keyboard is on.
  portal.error = null;
  portal.isLoading = true;
  view.rerender(<DonorDashboardMainBody />);
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
  expect(document.activeElement).toBe(heading());

  portal.isLoading = false;
  portal.data = snapshot;
  view.rerender(<DonorDashboardMainBody />);
  expect(screen.getByRole("region", { name: "Next gift" })).toBeTruthy();
  expect(document.activeElement).toBe(heading());
});
