// @vitest-environment jsdom
import { MotionProvider } from "@asym/lib/motion-provider";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeAll, expect, test, vi } from "vitest";

import { useMissionaryPortalSnapshot } from "../../../../packages/database/hooks/missionary-portal";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";
import { DashboardHome } from "../../../../packages/missionary/components/dashboard-home";
import {
  isTaskCountsRead,
  taskCountsAnswer,
} from "../../apps/missionary/task-server";
import { metricsPath } from "../../../fixtures/missionary-metrics";

const unexpected: string[] = [];

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    }),
  });

  class NoopResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  Object.defineProperty(window, "ResizeObserver", {
    configurable: true,
    value: NoopResizeObserver,
  });
});

function setOnline(online: boolean) {
  act(() => {
    const client = getQueryClient();
    client.mount();

    try {
      window.dispatchEvent(new Event(online ? "online" : "offline"));
    } finally {
      client.unmount();
    }
  });
}

afterEach(() => {
  cleanup();
  setOnline(true);
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }

  getQueryClient().clear();
});

const snapshot = {
  profile: { id: "m1", displayName: "Jordan Hale", avatarUrl: null },
  support: null,
  donorRelationships: [],
  recentGifts: [],
  ministryUpdates: [],
};

/** Answers the home page's requests; the portal fails while `failing`. */
function serve(state: { failing: boolean }) {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.startsWith("/api/missionary/portal")) {
      return state.failing
        ? Response.json(
            { error: "Fixture failure" },
            {
              status: 500,
            },
          )
        : Response.json({ portal: snapshot }, { status: 200 });
    }

    return Response.json({ requests: [] }, { status: 200 });
  });

  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const request = `${init?.method ?? "GET"} ${path}`;

    if (request === `GET ${metricsPath("explicit-fixture")}`) {
      return Response.json({ currency: "USD", donations: [] });
    }

    if (isTaskCountsRead(path, init?.method)) {
      return taskCountsAnswer(path, []);
    }

    if (
      request === "GET /api/missionary/portal" ||
      request === "GET /api/follower-requests?status=pending"
    ) {
      return await fetchMock(path);
    }

    unexpected.push(request);
    throw new Error(request);
  });

  return fetchMock;
}

const home = () => (
  <QueryProvider>
    <MotionProvider>
      <DashboardHome missionaryId="explicit-fixture" />
    </MotionProvider>
  </QueryProvider>
);

/** Long enough for a load that could run to answer. */
const settle = () =>
  act(
    () =>
      new Promise((resolve) => {
        setTimeout(resolve, 50);
      }),
  );

test("shows the loading view, not an empty home, while the first load waits offline", async () => {
  setOnline(false);
  const fetchMock = serve({ failing: false });
  render(home());
  await settle();

  // Waiting for the connection, not running and not failed.
  expect(fetchMock).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Loading your home page")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("region", { name: "Monthly support" })).toBeNull();
  expect(
    screen.queryByText("No partners have committed monthly support yet."),
  ).toBeNull();

  setOnline(true);
  await waitFor(() =>
    expect(
      screen.getByRole("heading", { level: 1, name: "Welcome back, Jordan" }),
    ).toBeTruthy(),
  );
  expect(screen.queryByLabelText("Loading your home page")).toBeNull();
});

test("keeps Try again busy while the retry waits offline, then lands on the page heading", async () => {
  getQueryClient().setQueryDefaults(["missionary", "portal"], { retry: false });
  const state = { failing: true };
  serve(state);
  render(home());
  const button = await screen.findByRole("button", { name: "Try again" });

  setOnline(false);
  state.failing = false;
  button.focus();
  fireEvent.click(button);
  await settle();

  // The retry has not answered, so the error view and its button stay.
  expect(button.isConnected).toBe(true);
  expect(document.activeElement).toBe(button);
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.textContent).toBe("Trying again…");
  expect(screen.queryByRole("region", { name: "Monthly support" })).toBeNull();

  setOnline(true);
  // The retry moves focus to the heading as it ends; the error view and its
  // Try again leave in the render after that. Wait for both.
  await waitFor(() => {
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 1, name: "Welcome back, Jordan" }),
    );
    expect(button.isConnected).toBe(false);
  });
});

test("hides loaded Home data when a refresh waits for a lost connection and keeps it hidden during reconnect until fresh data arrives (REQ28-Q08)", async () => {
  const reconnect = Promise.withResolvers<Response>();
  let holdPortal = false;
  let portalCalls = 0;

  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const request = `${init?.method ?? "GET"} ${path}`;

    if (request === `GET ${metricsPath("explicit-fixture")}`) {
      return Response.json({ currency: "USD", donations: [] });
    }

    if (isTaskCountsRead(path, init?.method)) {
      return taskCountsAnswer(path, []);
    }

    if (request === "GET /api/missionary/portal") {
      portalCalls += 1;

      if (holdPortal) {
        return await reconnect.promise;
      }

      return Response.json({ portal: snapshot }, { status: 200 });
    }

    if (request === "GET /api/follower-requests?status=pending") {
      return Response.json({ requests: [] }, { status: 200 });
    }

    unexpected.push(request);
    throw new Error(request);
  });

  render(home());
  await screen.findByRole("heading", {
    level: 1,
    name: "Welcome back, Jordan",
  });

  holdPortal = true;
  setOnline(false);
  act(() => {
    getQueryClient()
      .invalidateQueries({ queryKey: ["missionary", "portal"] })
      .catch(() => undefined);
  });
  await settle();

  expect(screen.getByText("We couldn’t load your home page.")).toBeTruthy();
  expect(screen.queryByText("Welcome back, Jordan")).toBeNull();
  expect(screen.queryByRole("region", { name: "Monthly support" })).toBeNull();

  const retry = screen.getByRole("button", { name: "Try again" });
  retry.focus();
  fireEvent.click(retry);
  await settle();
  expect(retry.getAttribute("aria-disabled")).toBe("true");

  const callsBeforeOnline = portalCalls;
  setOnline(true);
  await waitFor(() => expect(portalCalls).toBe(callsBeforeOnline + 1));
  expect(screen.queryByText("Welcome back, Jordan")).toBeNull();
  expect(screen.queryByRole("region", { name: "Monthly support" })).toBeNull();

  await act(async () => {
    reconnect.resolve(Response.json({ portal: snapshot }, { status: 200 }));
    await reconnect.promise;
  });

  await waitFor(() => {
    expect(
      screen.getByRole("heading", { level: 1, name: "Welcome back, Jordan" }),
    ).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 1, name: "Welcome back, Jordan" }),
    );
  });
});

test.each([
  { original: "stays mounted", unmount: false },
  { original: "unmounts", unmount: true },
])(
  "withholds Home from a new consumer during reconnect when the original $original, then accepts an identical snapshot (REQ28-Q08)",
  async ({ unmount }) => {
    const read = serve({ failing: false });

    const first = renderHook(useMissionaryPortalSnapshot, {
      wrapper: QueryProvider,
    });

    await waitFor(() => expect(first.result.current.data).toEqual(snapshot));

    const reconnect = Promise.withResolvers<typeof snapshot>();

    read.mockImplementation(async () =>
      Response.json({ portal: await reconnect.promise }),
    );
    setOnline(false);
    await act(() =>
      getQueryClient().invalidateQueries({
        queryKey: ["missionary", "portal"],
      }),
    );
    await waitFor(() =>
      expect(first.result.current.fetchStatus).toBe("paused"),
    );
    expect(first.result.current.data).toBeUndefined();
    expect(read).toHaveBeenCalledOnce();

    setOnline(true);
    await waitFor(() => {
      expect(read).toHaveBeenCalledTimes(2);
      expect(first.result.current.fetchStatus).toBe("fetching");
    });
    expect(first.result.current.data).toBeUndefined();

    if (unmount) {
      first.unmount();
    }

    const next = renderHook(useMissionaryPortalSnapshot, {
      wrapper: QueryProvider,
    });

    expect(next.result.current.fetchStatus).toBe("fetching");
    expect.soft(next.result.current.data).toBeUndefined();

    await act(async () => {
      reconnect.resolve(snapshot);
      await reconnect.promise;
    });
    await waitFor(() => {
      expect(next.result.current.fetchStatus).toBe("idle");
      expect(next.result.current.data).toEqual(snapshot);
    });
  },
);

test("withholds Home during an online retry after a failed refresh, including on remount (REQ28-Q08)", async ({
  onTestFinished,
}) => {
  const client = getQueryClient();
  const queryKey = ["missionary", "portal"];
  const defaults = client.getQueryDefaults(queryKey);
  onTestFinished(() => client.setQueryDefaults(queryKey, defaults));
  client.setQueryDefaults(queryKey, { retry: true, retryDelay: 0 });
  const read = serve({ failing: false });

  const mount = () =>
    renderHook(useMissionaryPortalSnapshot, { wrapper: QueryProvider });

  const first = mount();
  await waitFor(() => expect(first.result.current.data).toEqual(snapshot));

  const retry = Promise.withResolvers<typeof snapshot>();
  read
    .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    .mockImplementation(async () =>
      Response.json({ portal: await retry.promise }),
    );

  const refresh = client.invalidateQueries({ queryKey });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
  expect(first.result.current.fetchStatus).toBe("fetching");
  expect.soft(first.result.current.data).toBeUndefined();
  first.unmount();
  const next = mount();
  expect.soft(next.result.current.data).toBeUndefined();

  await act(async () => {
    retry.resolve(snapshot);
    await refresh;
  });
  await waitFor(() => expect(next.result.current.data).toEqual(snapshot));
});

test("keeps stale follow-request count hidden on Home across offline pause and pending reconnect (REQ28-Q08)", async () => {
  const reconnect = Promise.withResolvers<Response>();
  let holdRequests = false;
  let requestCalls = 0;

  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const request = `${init?.method ?? "GET"} ${path}`;

    if (request === `GET ${metricsPath("explicit-fixture")}`) {
      return Response.json({ currency: "USD", donations: [] });
    }

    if (isTaskCountsRead(path, init?.method)) {
      return taskCountsAnswer(path, []);
    }

    if (request === "GET /api/missionary/portal") {
      return Response.json({ portal: snapshot }, { status: 200 });
    }

    if (request === "GET /api/follower-requests?status=pending") {
      requestCalls += 1;

      if (holdRequests) {
        return await reconnect.promise;
      }

      return Response.json({
        requests: [{ id: "r1" }, { id: "r2" }],
      });
    }

    unexpected.push(request);
    throw new Error(request);
  });

  render(home());
  await screen.findByText("2 people want to follow your updates");

  holdRequests = true;
  setOnline(false);
  act(() => {
    getQueryClient()
      .invalidateQueries({
        queryKey: ["missionary", "follower-requests", "pending"],
      })
      .catch(() => undefined);
  });
  await settle();

  expect(screen.queryByText("2 people want to follow your updates")).toBeNull();
  expect(screen.getByText("Couldn’t check follow requests")).toBeTruthy();

  const callsBeforeOnline = requestCalls;
  setOnline(true);
  await waitFor(() => expect(requestCalls).toBe(callsBeforeOnline + 1));
  expect(screen.queryByText("2 people want to follow your updates")).toBeNull();

  await act(async () => {
    reconnect.resolve(Response.json({ requests: [{ id: "r1" }] }));
    await reconnect.promise;
  });

  await screen.findByText("1 person wants to follow your updates");
});
