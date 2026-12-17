// @vitest-environment jsdom

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { toast } from "sonner";
import { serveWorkspace } from "./layout-shell";
import { getQueryClient } from "@asym/database/providers";
import { QueryClientProvider } from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  DonorsPageViewProvider,
  useDonorsPageViewFields,
} from "../../../../apps/missionary/app/donors/use-donors-page-view";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { OpenPartnerFromLink } from "../../../../apps/missionary/app/donors/open-partner-from-link";

const fixture = {
  notSetUp: true,
  hasMore: false,
  replace: vi.fn(),
  loadMore: vi.fn(),
};

const router = {
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  replace: fixture.replace,
  bfcacheId: "partners",
};

const client = getQueryClient();
const key = ["donors", "missionary", "missionary-1", "redacted"];

function PartnerStatus() {
  const { status } = useDonorsPageViewFields();

  if (status.isLoading || status.error) {
    return null;
  }

  return (
    <button type="button" onClick={status.refusedNotSetUp}>
      {status.notSetUp ? "Not set up" : "Refuse partner write"}
    </button>
  );
}

function page(search = "partner=gone-partner") {
  return (
    <AppRouterContext value={router}>
      <PathnameContext value="/donors">
        <SearchParamsContext value={new URLSearchParams(search)}>
          <QueryClientProvider client={client}>
            <DonorsPageViewProvider>
              <PartnerStatus />
              <OpenPartnerFromLink />
            </DonorsPageViewProvider>
          </QueryClientProvider>
        </SearchParamsContext>
      </PathnameContext>
    </AppRouterContext>
  );
}

function ready() {
  client.setQueryData(key, {
    pages: [
      {
        donors: [],
        hasMore: fixture.hasMore,
        nextOffset: fixture.hasMore ? 50 : null,
      },
    ],
    pageParams: [0],
  });
}

function refuse() {
  const error = Object.assign(new Error("Not set up"), {
    status: 409,
    code: "WORKER_RECORD_NOT_SET_UP",
  });

  client
    .getQueryCache()
    .build(client, client.defaultQueryOptions({ queryKey: key }))
    .setState({ status: "error", error, fetchStatus: "idle" });
}

async function renderPage(search?: string) {
  client.setQueryDefaults(key, {
    retry: false,
    retryOnMount: false,
    refetchOnMount: false,
  });
  let first = true;

  serveWorkspace("missionary-1", (path, init) => {
    if (
      first &&
      path === "/api/missionary/donors?limit=50&offset=0" &&
      (init.method ?? "GET") === "GET"
    ) {
      first = false;

      return fixture.notSetUp
        ? Response.json(
            { code: "WORKER_RECORD_NOT_SET_UP", error: "Not set up" },
            { status: 409 },
          )
        : Response.json({
            donors: [],
            hasMore: fixture.hasMore,
            nextOffset: fixture.hasMore ? 50 : null,
          });
    }

    if (
      path === "/api/missionary/donors?limit=50&offset=50" &&
      (init.method ?? "GET") === "GET" &&
      fixture.hasMore
    ) {
      fixture.loadMore();

      return new Promise<Response>(() => {});
    }

    if (
      search === "" &&
      path === "/api/missionary/donors?limit=50&offset=0" &&
      (init.method ?? "GET") === "GET"
    ) {
      return new Promise<Response>(() => {});
    }

    throw new Error(`Unexpected partner request ${path}`);
  });

  return await act(async () => render(page(search)));
}

beforeEach(() => {
  fixture.notSetUp = true;
  fixture.hasMore = false;
  fixture.replace.mockReset();
  fixture.loadMore.mockReset();
});

afterEach(() => {
  cleanup();
  client.clear();
});

test("a refused initial Partners read does not consume a pending partner link", async () => {
  const initial = new Set(toast.getHistory());
  await renderPage();
  expect(client.getQueryState(key)?.error).toMatchObject({
    status: 409,
    code: "WORKER_RECORD_NOT_SET_UP",
  });
  expect(toast.getHistory().filter((item) => !initial.has(item))).toHaveLength(
    0,
  );
  expect(fixture.loadMore).not.toHaveBeenCalled();
  expect(fixture.replace).not.toHaveBeenCalled();
});

test("2884 F5: while the notice replaces Partners, a link to a partner raises no toast and starts nothing (red: “That partner isn’t in your list any more.” under the notice)", async () => {
  const initial = new Set(toast.getHistory());
  fixture.notSetUp = false;
  const { rerender } = await renderPage("");
  fireEvent.click(
    await screen.findByRole("button", { name: "Refuse partner write" }),
  );
  await screen.findByRole("button", { name: "Not set up" });
  rerender(page());
  expect(screen.getByRole("button", { name: "Not set up" })).toBeInstanceOf(
    HTMLButtonElement,
  );
  expect(
    toast
      .getHistory()
      .filter(
        (item) => !initial.has(item) && "type" in item && item.type === "error",
      ),
  ).toHaveLength(0);
  expect(fixture.loadMore).not.toHaveBeenCalled();
  expect(fixture.replace).not.toHaveBeenCalled();
});

test("2884 F5: once Partners is back, the same link is honoured", async () => {
  fixture.notSetUp = false;
  const initial = new Set(toast.getHistory());
  await renderPage();
  await new Promise((resolve) => {
    setTimeout(resolve, 10);
  });
  expect(
    toast.getHistory().filter((item) => !initial.has(item)),
  ).toContainEqual(
    expect.objectContaining({
      type: "error",
      title: "That partner isn’t in your list any more.",
    }),
  );
  expect(fixture.replace).toHaveBeenCalledWith("/donors", { scroll: false });
});

test("WP7 1e, issue 2835 point 5: a link whose page load the notice paused asks for that page again once Partners is back, with the same partners loaded", async () => {
  fixture.notSetUp = false;
  fixture.hasMore = true;
  const { rerender } = await renderPage();
  await new Promise((resolve) => {
    setTimeout(resolve, 10);
  });
  expect(fixture.loadMore).toHaveBeenCalledOnce();
  fixture.notSetUp = true;
  await client.cancelQueries({ queryKey: key });
  refuse();
  rerender(page());
  fixture.notSetUp = false;
  ready();
  rerender(page());
  await new Promise((resolve) => {
    setTimeout(resolve, 10);
  });
  expect(fixture.loadMore).toHaveBeenCalledTimes(2);
});
