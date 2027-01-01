// @vitest-environment jsdom

import { serveWorkspace } from "./layout-shell";
import { getQueryClient } from "@asym/database/providers";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { Mock } from "vitest";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { DonorsPageRoster } from "../../../../apps/missionary/app/donors/donors-page-roster";
import { DonorsPageViewProvider } from "../../../../apps/missionary/app/donors/use-donors-page-view";
import {
  onlineManager,
  QueryClientProvider,
} from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";

import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

const fixture = vi.hoisted<{
  error: Error | null;
  firstReadFails: boolean;
  reload: Mock<() => Promise<Response>>;
}>(() => ({
  error: null,
  firstReadFails: true,
  reload: vi.fn<() => Promise<Response>>(),
}));

const partner: Donor = {
  id: "retry-a",
  name: "Avery Stone",
  initials: "AS",
  type: "Person",
  status: "Active",
  total_given: null,
  last_gift_date: null,
  last_gift_amount: null,
  frequency: "One-time",
  email: "retry-a@example.test",
  phone: "555-0100",
  preferred_contact: "email",
  location: "Fixture City",
  address: {},
  joined_date: "2026-01-01T12:00:00Z",
  tags: [],
  score: 0,
  activities: [],
  recurring_donations: [],
  has_active_pledge: false,
  is_anonymous: false,
  own_partner: true,
  can_edit: true,
};

beforeEach(() => {
  fixture.error = new Error("Fixture load failure");
  fixture.reload.mockReset();
  fixture.firstReadFails = true;
  client.setQueryDefaults(key, {
    retry: false,
    retryOnMount: false,
    refetchOnMount: false,
  });
  serveWorkspace("retry-missionary", (path, init) => {
    if (
      path === "/api/missionary/donors?limit=50&offset=0" &&
      (init.method ?? "GET") === "GET"
    ) {
      if (fixture.firstReadFails) {
        fixture.firstReadFails = false;

        return Response.json(
          { error: fixture.error?.message },
          { status: 500 },
        );
      }

      return fixture.reload();
    }

    if (path === "/api/missionary/portal" && init.method === "GET") {
      return new Promise<Response>(() => {});
    }

    throw new Error(`Unexpected partner request ${path}`);
  });
  // Phone width: the roster lists partner cards without a measured scroll box.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width"),
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  }));
});

afterEach(() => {
  cleanup();
  client.clear();
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

const client = getQueryClient();
const key = ["donors", "missionary", "retry-missionary", "redacted"];
const loaded = { donors: [partner], hasMore: false, nextOffset: null };

function recover() {
  client.setQueryData(key, { pages: [loaded], pageParams: [0] });
}

const page = () => (
  <QueryClientProvider client={client}>
    <DonorsPageViewProvider>
      <DonorsPageRoster />
    </DonorsPageViewProvider>
  </QueryClientProvider>
);

async function renderFailedRoster() {
  const query = client
    .getQueryCache()
    .build(client, client.defaultQueryOptions({ queryKey: key }));

  query.setState({ status: "error", error: fixture.error });
  const view = await act(async () => render(page()));
  await screen.findByRole("button", { name: "Try again" });

  return view;
}

async function startRetry() {
  const pending = Promise.withResolvers<Response>();
  fixture.reload.mockReturnValue(pending.promise);
  const view = await renderFailedRoster();
  const button = screen.getByRole("button", { name: "Try again" });
  button.focus();
  fireEvent.click(button);
  expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  expect(fixture.reload).toHaveBeenCalledOnce();
  expect(client.getQueryState(key)?.fetchStatus).toBe("fetching");
  view.rerender(page());
  expect(button.isConnected).toBe(true);
  expect(document.activeElement).toBe(button);
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(screen.queryByLabelText("Loading partners")).toBeNull();

  return { view, button, pending };
}

test("announces which list failed to load along with the reason and uses the shared outline retry button", async () => {
  render(page());
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Couldn’t load partners");
  expect(alert.textContent).toContain("Fixture load failure");

  const retry = screen.getByRole("button", { name: "Try again" });
  expect(retry.className).not.toContain("uppercase");
  expect(retry.className).not.toContain("tracking-widest");
});

test("keeps focus on Try again while partners reload, then lands on the list heading", async () => {
  const { view, button, pending } = await startRetry();

  await act(async () => pending.resolve(Response.json(loaded)));
  view.rerender(page());
  expect(button.isConnected).toBe(false);
  expect(screen.getByText("Avery Stone")).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: /All partners/ }),
  );
});

// The error view is a motion element, whose ref passes the hand-off's cleanup on.
test("lands on the list heading when partners recover on their own while an unpressed Try again has focus", async () => {
  const view = await renderFailedRoster();
  const button = screen.getByRole("button", { name: "Try again" });
  act(() => button.focus());
  // A refetch on reconnect, not a press, loads the partners.
  fixture.error = null;
  recover();
  view.rerender(page());
  expect(button.isConnected).toBe(false);
  expect(screen.getByText("Avery Stone")).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: /All partners/ }),
  );
});

test("leaves focus on Try again when partners still can't load", async () => {
  const { view, button, pending } = await startRetry();

  await act(async () =>
    pending.resolve(Response.json({ error: "Still failing" }, { status: 500 })),
  );
  view.rerender(page());
  expect(document.activeElement).toBe(button);
  expect(button.getAttribute("aria-disabled")).not.toBe("true");
  expect(screen.getByRole("alert").textContent).toContain("Still failing");
});

test("frees Try again and announces again when the reload fails with the same message", async () => {
  const pending = Promise.withResolvers<Response>();
  fixture.reload.mockReturnValueOnce(pending.promise);
  fixture.error = new Error("Failed to load donors (500)");
  await renderFailedRoster();
  const firstAlert = screen.getByRole("alert");
  const button = screen.getByRole("button", { name: "Try again" });
  button.focus();
  fireEvent.click(button);
  expect(button.getAttribute("aria-disabled")).toBe("true");

  await act(async () => {
    pending.resolve(
      Response.json({ error: "Failed to load donors (500)" }, { status: 500 }),
    );
  });
  await waitFor(() =>
    expect(button.getAttribute("aria-disabled")).not.toBe("true"),
  );

  expect(document.activeElement).toBe(button);
  expect(button.textContent).toContain("Try again");
  const alert = screen.getByRole("alert");
  expect(alert).not.toBe(firstAlert);
  expect(alert.textContent).toContain("Failed to load donors (500)");

  fixture.reload.mockClear();
  fixture.reload.mockReturnValue(new Promise<Response>(() => {}));
  fireEvent.click(button);
  expect(fixture.reload).toHaveBeenCalledOnce();
});

test("keeps focus on Try again after a failed refresh while it asks once, and frees it when that fails too", async () => {
  const pending = Promise.withResolvers<Response>();
  fixture.reload.mockReturnValueOnce(pending.promise);
  fixture.firstReadFails = false;
  recover();
  client
    .getQueryCache()
    .build(client, client.defaultQueryOptions({ queryKey: key }))
    .setState({
      status: "error",
      error: Object.assign(new Error("Unavailable"), { status: 500 }),
    });
  await act(async () => render(page()));
  const button = await screen.findByRole("button", { name: "Try again" });
  expect(screen.getByRole("alert").textContent).toContain("Unavailable");
  expect(screen.queryByText("Avery Stone")).toBeNull();
  button.focus();
  fireEvent.click(button);
  await waitFor(() =>
    expect(button.getAttribute("aria-disabled")).toBe("true"),
  );
  fireEvent.click(button);
  expect(fixture.reload).toHaveBeenCalledOnce();
  expect(screen.queryByText("Avery Stone")).toBeNull();

  await act(async () =>
    pending.resolve(Response.json({ error: "Unavailable" }, { status: 500 })),
  );
  await waitFor(() =>
    expect(button.getAttribute("aria-disabled")).not.toBe("true"),
  );
  expect(document.activeElement).toBe(button);
  expect(screen.queryByText("Avery Stone")).toBeNull();
});

async function renderLoadedRoster(hasMore = false) {
  client.setQueryDefaults(key, { retryDelay: 0 });
  fixture.firstReadFails = false;
  fixture.reload.mockResolvedValueOnce(
    Response.json({ ...loaded, hasMore, nextOffset: hasMore ? 50 : null }),
  );
  render(page());
  await screen.findByText("Avery Stone");
}

async function loseConnection(): Promise<Response> {
  onlineManager.setOnline(false);
  throw new TypeError("Failed to fetch");
}

test.each(["before", "during"])(
  "hides loaded partners when going offline %s a refresh until one resumed read succeeds",
  async (when) => {
    await renderLoadedRoster();

    const resumed = Promise.withResolvers<Response>();
    const read = vi.fn<typeof fetch>().mockReturnValue(resumed.promise);
    vi.stubGlobal("fetch", read);

    if (when === "before") {
      onlineManager.setOnline(false);
    } else {
      read.mockImplementationOnce(loseConnection);
    }

    const refresh = client.refetchQueries({ queryKey: key });
    await waitFor(() =>
      expect(client.getQueryState(key)).toMatchObject({
        fetchStatus: "paused",
        fetchFailureCount: when === "during" ? 1 : 0,
        error: null,
      }),
    );
    const notice = await screen.findByRole("alert");
    expect(notice.textContent).toContain("Your connection was lost.");
    expect(screen.queryByText("Avery Stone")).toBeNull();
    const paused = client.getQueryCache().find({ queryKey: key })?.promise;
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(read).toHaveBeenCalledTimes(when === "during" ? 1 : 0);

    act(() => onlineManager.setOnline(true));
    await waitFor(() =>
      expect(read).toHaveBeenCalledTimes(when === "during" ? 2 : 1),
    );
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(retry);
    expect(screen.getByRole("alert")).toBe(notice);
    expect(screen.queryByText("Avery Stone")).toBeNull();
    fireEvent.click(retry);
    await act(async () => {
      resumed.resolve(
        Response.json({
          ...loaded,
          donors: [{ ...partner, name: "Avery Lee" }],
        }),
      );
      await refresh;
    });
    await screen.findByText("Avery Lee");
    await expect(paused).resolves.toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(read).toHaveBeenCalledTimes(when === "during" ? 2 : 1);

    for (const [, init] of read.mock.calls) {
      expect(init?.signal?.aborted).toBe(false);
    }

    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: /All partners/ }),
    );
  },
);

test("identifies an interrupted next page and resumes it without taking focus from search", async () => {
  await renderLoadedRoster(true);

  const read = vi
    .fn<typeof fetch>()
    .mockImplementationOnce(loseConnection)
    .mockResolvedValueOnce(
      Response.json({
        ...loaded,
        donors: [{ ...partner, id: "retry-b", name: "Blake Liu" }],
      }),
    );

  vi.stubGlobal("fetch", read);
  fireEvent.click(screen.getByRole("button", { name: "Load more partners" }));
  const notice = await screen.findByRole("alert");
  expect(notice.textContent).toContain("Couldn’t load more partners");
  expect(screen.getByText("Avery Stone")).toBeTruthy();

  const search = screen.getByLabelText("Search partners");
  search.focus();
  act(() => onlineManager.setOnline(true));
  await screen.findByText("Blake Liu");
  expect(screen.getByText("Avery Stone")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(search);
  expect(read.mock.calls.map(([path]) => path)).toEqual([
    "/api/missionary/donors?limit=50&offset=50",
    "/api/missionary/donors?limit=50&offset=50",
  ]);
});

test("still lands on the list heading when partners render after a failed reload settles", async () => {
  fixture.error = new Error("Failed to load donors (500)");
  fixture.reload.mockResolvedValueOnce(
    Response.json({ error: fixture.error.message }, { status: 500 }),
  );
  const view = await renderFailedRoster();
  const button = screen.getByRole("button", { name: "Try again" });
  button.focus();
  fireEvent.click(button);
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
  expect(document.activeElement).toBe(button);

  fixture.error = null;
  recover();
  view.rerender(page());
  expect(button.isConnected).toBe(false);
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: /All partners/ }),
  );
});
