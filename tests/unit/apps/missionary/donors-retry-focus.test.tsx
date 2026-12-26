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
import { QueryClientProvider } from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";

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
  type: "Individual",
  status: "Active",
  total_given: 100,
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

test("keeps focus on Retry over loaded partners while it asks once, and frees it when that fails too", async () => {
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
  const button = await screen.findByRole("button", { name: "Retry" });
  button.focus();
  fireEvent.click(button);
  await waitFor(() => expect(button.textContent).toContain("Trying again"));
  fireEvent.click(button);
  expect(fixture.reload).toHaveBeenCalledOnce();
  expect(screen.getByText("Avery Stone")).toBeTruthy();

  await act(async () =>
    pending.resolve(Response.json({ error: "Unavailable" }, { status: 500 })),
  );
  await waitFor(() => expect(button.textContent).toBe("Retry"));
  expect(document.activeElement).toBe(button);
  expect(screen.getByText("Avery Stone")).toBeTruthy();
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
