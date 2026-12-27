// @vitest-environment jsdom
import type { DonorPortalRecurringGift } from "@asym/database/hooks";
import { getQueryClient } from "@asym/database/providers";
import { QueryClientProvider } from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";

import type { ComponentType } from "react";
import type { Mock } from "vitest";
import { assert, afterEach, beforeAll, expect, test, vi } from "vitest";

const gift: DonorPortalRecurringGift = {
  id: "pledge-1",
  amountCents: 4000,
  amount: 40,
  currency: "usd",
  frequency: "monthly",
  status: "active",
  startedAt: null,
  endsAt: null,
  nextChargeAt: "2027-01-10",
  stripeSubscriptionId: null,
  paymentMethodLabel: "Card",
  totalPaidCents: 0,
  totalExpectedCents: 0,
  paymentsCompleted: 0,
  paymentsRemaining: null,
  designation: {
    id: "m-jordan",
    name: "Jordan Hale",
    type: "missionary",
    avatarUrl: null,
  },
  missionary: { id: "m-jordan", name: "Jordan Hale", avatarUrl: null },
  fund: null,
};

const loaded = { recurringGifts: [gift], recurringGiftsComplete: true };

const state = vi.hoisted<{
  isLoading: boolean;
  isPaused: boolean;
  error: Error | null;
  data: typeof loaded | undefined;
  refetch: Mock<() => Promise<Response>>;
}>(() => ({
  isLoading: false,
  // Offline, a load waits for the connection without fetching.
  isPaused: false,
  error: null,
  data: undefined,
  refetch: vi.fn<() => Promise<Response>>(),
}));

const queryKey = ["donor", "portal"];
const unexpected: string[] = [];

function page() {
  return (
    <QueryClientProvider client={getQueryClient()}>
      <RecurringGiftsPage />
    </QueryClientProvider>
  );
}

function renderPage() {
  const client = getQueryClient();
  client.setQueryDefaults(queryKey, {
    retry: false,
    retryOnMount: false,
    refetchOnMount: false,
  });
  client.setQueryData(["donor", "wallet"], {
    status: "not_linked",
    methods: [],
  });

  const query = client
    .getQueryCache()
    .build(client, client.defaultQueryOptions({ queryKey }));

  if (state.isPaused || state.isLoading) {
    client.setQueryDefaults(queryKey, { enabled: false });
    query.setState({
      status: "pending",
      fetchStatus: state.isPaused ? "paused" : "fetching",
    });
  } else {
    const data = state.data;

    if (data !== undefined) {
      client.setQueryData(queryKey, data);
    }

    if (state.error) {
      query.setState({ status: "error", error: state.error });
    }
  }

  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    try {
      if (path === "/api/donor/portal" && init.method === "GET") {
        const response = await state.refetch();

        if (response instanceof Response) {
          return response;
        }
      }
    } catch (error) {
      unexpected.push(String(error));
      throw error;
    }

    unexpected.push(`${init.method} ${path}`);
    throw new Error(`Unexpected request ${path}`);
  });

  return render(page());
}

let RecurringGiftsPage: ComponentType;

beforeAll(async () => {
  const module =
    await import("../../../../apps/donor/app/(dashboard)/donor-dashboard/pledges/page-client");

  RecurringGiftsPage = module.default;
}, 20_000);

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  getQueryClient().setQueryDefaults(queryKey, {});
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }

  state.isLoading = false;
  state.isPaused = false;
  state.error = null;
  state.data = undefined;
  state.refetch.mockReset();
});

function failToLoad({ cached = false } = {}) {
  state.error = new Error("Offline fixture");
  state.data = cached ? loaded : undefined;
  const view = renderPage();
  const retry = screen.getByRole("button", { name: "Try again" });
  act(() => retry.focus());

  return { view, retry };
}

const heading = () =>
  screen.getByRole("heading", { level: 1, name: "Recurring gifts" });

test("exposes the loading recurring gifts as a named status", () => {
  state.isLoading = true;
  renderPage();
  expect(
    screen.getByRole("status", { name: "Loading recurring gifts" }),
  ).toBeTruthy();
});

test("shows the gifts loading, not an empty list, while a first load waits offline for the connection", () => {
  // Nothing has loaded or failed, and nothing is fetching.
  state.isPaused = true;
  renderPage();
  expect(
    screen.getByRole("status", { name: "Loading recurring gifts" }),
  ).toBeTruthy();
  expect(screen.queryByText("No recurring gifts yet")).toBeNull();
  expect(screen.queryByRole("link", { name: "Find a missionary" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
});

test("keeps focus on Try again while it retries, then moves it to the heading once the gifts load", async () => {
  const pending = Promise.withResolvers<Response>();
  state.refetch.mockReturnValue(pending.promise);
  const { view, retry } = failToLoad();
  fireEvent.click(retry);
  expect(state.refetch).toHaveBeenCalledOnce();

  // With nothing cached, TanStack Query clears the error and loads again; the
  // button stays put instead of giving way to the skeleton.
  state.error = null;
  state.isLoading = true;
  view.rerender(page());
  const busy = screen.getByRole("button", { name: "Trying again…" });
  expect(busy).toBe(retry);
  expect(busy.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(retry);

  state.isLoading = false;
  state.data = loaded;
  await act(async () => pending.resolve(Response.json({ portal: loaded })));
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
  expect(document.activeElement).toBe(heading());
});

test("shows Try again as busy while it retries over cached gifts, and refetches once", async () => {
  const pending = Promise.withResolvers<Response>();
  state.refetch.mockReturnValue(pending.promise);
  const { view, retry } = failToLoad({ cached: true });
  fireEvent.click(retry);

  // With gifts cached, the error stays set and nothing loads while the
  // retry runs.
  view.rerender(page());
  const busy = screen.getByRole("button", { name: "Trying again…" });
  expect(busy).toBe(retry);
  expect(busy.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(busy);
  fireEvent.click(busy);
  expect(state.refetch).toHaveBeenCalledOnce();

  state.error = null;
  await act(async () => pending.resolve(Response.json({ portal: loaded })));
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
  expect(document.activeElement).toBe(heading());
});

test("returns to Try again and says so again when the retry fails", async () => {
  const pending = Promise.withResolvers<Response>();
  state.refetch.mockReturnValue(pending.promise);
  const { retry } = failToLoad({ cached: true });
  const firstAlert = screen.getByRole("alert");
  fireEvent.click(retry);

  state.error = new Error("Refused");
  await act(async () =>
    pending.resolve(
      Response.json({ error: state.error?.message }, { status: 422 }),
    ),
  );
  const again = screen.getByRole("button", { name: "Try again" });
  expect(again).toBe(retry);
  expect(again.getAttribute("aria-disabled")).not.toBe("true");
  expect(document.activeElement).toBe(again);
  // A new alert, so the failure is announced again.
  const secondAlert = screen.getByRole("alert");
  expect(secondAlert).not.toBe(firstAlert);
  expect(secondAlert.textContent).toBe(
    "We couldn’t load your recurring gifts.",
  );

  state.refetch.mockResolvedValue(Response.json({ portal: loaded }));
  fireEvent.click(again);
  expect(state.refetch).toHaveBeenCalledTimes(2);
  state.error = null;
  state.data = loaded;
  await act(async () => {});
  expect(document.activeElement).toBe(heading());
});

test("leaves focus alone when the gifts recover on their own after a retry that failed again", async () => {
  const pending = Promise.withResolvers<Response>();
  state.refetch.mockReturnValue(pending.promise);
  const { view } = failToLoad({ cached: true });
  // A tap on Safari does not focus the button; nothing holds focus.
  const focused = document.activeElement;
  assert.instanceOf(focused, HTMLElement);
  act(() => focused.blur());
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(document.activeElement).toBe(document.body);

  state.error = new Error("Refused");
  await act(async () =>
    pending.resolve(
      Response.json({ error: state.error?.message }, { status: 422 }),
    ),
  );
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();

  // Later the connection returns and the query refetches by itself.
  state.error = null;
  getQueryClient().setQueryData(queryKey, loaded);
  view.rerender(page());
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
  expect(document.activeElement).toBe(document.body);
  expect(heading().hasAttribute("tabindex")).toBe(false);
});

test("keeps a previously empty gift list distinct from a first load failure", () => {
  state.data = { ...loaded, recurringGifts: [] };
  state.error = Object.assign(new Error("Server error"), { status: 500 });
  renderPage();
  expect(screen.getByText("No recurring gifts yet")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
});

test("offers a snapshot retry alongside a monthly gift when there are no earlier gifts", async () => {
  const snapshot = { ...loaded, donor: { id: "donor-1" }, recurringGifts: [] };

  const monthly = {
    group_id: "7c2b9e14-5d3a-4f6b-8a1c-2e9d0f4b6a35",
    status: "active",
    revision: 1,
    ctrl_state: "managed",
    unverified: true,
    can_request_stop: true,
    stop_failed: false,
  };

  getQueryClient().setQueryData(["donor", "recurring", snapshot.donor.id], {
    pages: [{ gifts: [monthly], nextCursor: null }],
    pageParams: [null],
  });
  state.data = snapshot;
  state.error = Object.assign(new Error("Server error"), { status: 500 });
  state.refetch.mockResolvedValueOnce(Response.json({}, { status: 403 }));
  renderPage();

  const giftHeading = screen.getByRole("heading", {
    name: "Unverified monthly gift",
  });

  expect(screen.queryByText("No recurring gifts yet")).toBeNull();
  expect(screen.getByText(/These are your last loaded gifts/)).toBeTruthy();
  const retry = screen.getByRole("button", { name: "Retry" });
  act(() => retry.focus());
  fireEvent.click(retry);
  expect(state.refetch).toHaveBeenCalledOnce();
  await screen.findByRole("button", { name: "Try again" });
  expect(giftHeading.isConnected).toBe(false);
  expect(document.activeElement).toBe(heading());
});

test("keeps the loaded gifts and shows a retained notice on a transient 500 refresh failure", () => {
  state.data = loaded;
  state.error = Object.assign(new Error("Server error"), { status: 500 });
  renderPage();

  expect(heading()).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Try again/ })).toBeNull();

  const notice = screen.getByText(
    "These are your last loaded gifts. They may be out of date.",
  );

  expect(screen.getByText("Jordan Hale")).toBeTruthy();
  expect(notice.closest("[role=status]")).not.toBeNull();
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
});

test("the retained Retry button triggers a refetch and clears the notice on success", async () => {
  const pending = Promise.withResolvers<Response>();
  state.refetch.mockReturnValue(pending.promise);
  state.data = loaded;
  state.error = Object.assign(new Error("Server error"), { status: 500 });
  const view = renderPage();

  expect(screen.getByText("Jordan Hale")).toBeTruthy();
  const retainedRetry = screen.getByRole("button", { name: "Retry" });
  act(() => retainedRetry.focus());
  fireEvent.click(retainedRetry);
  expect(state.refetch).toHaveBeenCalledOnce();

  state.error = null;
  await act(async () => pending.resolve(Response.json({ portal: loaded })));
  view.rerender(page());
  expect(screen.getByText("Jordan Hale")).toBeTruthy();
  expect(
    screen.queryByText(
      "These are your last loaded gifts. They may be out of date.",
    ),
  ).toBeNull();
  expect(document.activeElement).toBe(heading());
});

test("honors a pending 403 when Retry is pressed twice over retained gifts", async () => {
  const pending = Promise.withResolvers<Response>();
  state.data = loaded;
  state.error = Object.assign(new Error("Server error"), { status: 500 });
  state.refetch
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(Response.json({}, { status: 500 }));
  renderPage();

  expect(screen.getByText("Jordan Hale")).toBeTruthy();
  const retry = screen.getByRole("button", { name: "Retry" });
  act(() => retry.focus());
  fireEvent.click(retry);
  fireEvent.click(retry);
  pending.resolve(Response.json({}, { status: 403 }));

  expect.soft(state.refetch).toHaveBeenCalledOnce();
  await expect(
    screen.findByRole("button", { name: "Try again" }),
  ).resolves.toBeTruthy();
  expect(screen.queryByText("Jordan Hale")).toBeNull();
  expect(document.activeElement).toBe(heading());
});

test("clears the gifts and shows the Try again view on a 403 refusal", () => {
  state.data = loaded;
  state.error = Object.assign(new Error("Refused"), { status: 403 });
  renderPage();
  expect(screen.queryByText("Jordan Hale")).toBeNull();

  expect(
    screen.queryByText(
      "These are your last loaded gifts. They may be out of date.",
    ),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
});

test("moves focus to the heading when the gifts recover on their own while Try again has focus", async () => {
  const pending = Promise.withResolvers<Response>();
  state.refetch.mockReturnValue(pending.promise);
  const { view, retry } = failToLoad({ cached: true });
  fireEvent.click(retry);
  state.error = new Error("Refused");
  await act(async () =>
    pending.resolve(
      Response.json({ error: state.error?.message }, { status: 422 }),
    ),
  );
  expect(document.activeElement).toBe(retry);

  // Later the connection returns and the query refetches by itself, removing
  // the button the keyboard is on.
  state.error = null;
  getQueryClient().setQueryData(queryKey, loaded);
  view.rerender(page());
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
  expect(document.activeElement).toBe(heading());
});
