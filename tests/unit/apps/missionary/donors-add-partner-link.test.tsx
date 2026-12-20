// @vitest-environment jsdom
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { serveWorkspace } from "./layout-shell";
import { getQueryClient } from "@asym/database/providers";
import { QueryClientProvider } from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";
import { DonorsPageViewProvider } from "../../../../apps/missionary/app/donors/use-donors-page-view";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

import { afterEach, describe, expect, it, vi } from "vitest";
import { DonorsPageHeader } from "../../../../apps/missionary/app/donors/donors-page-header";

const mocks = {
  search: "",
  replace: vi.fn(),
  notSetUp: false,
  isLoading: false,
};

const router = {
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  replace: mocks.replace,
  bfcacheId: "partners",
};

const client = getQueryClient();
const key = ["donors", "missionary", "missionary-1", "redacted"];

function page() {
  return (
    <AppRouterContext value={router}>
      <PathnameContext value="/donors">
        <SearchParamsContext value={new URLSearchParams(mocks.search)}>
          <QueryClientProvider client={client}>
            <DonorsPageViewProvider>
              <DonorsPageHeader />
            </DonorsPageViewProvider>
          </QueryClientProvider>
        </SearchParamsContext>
      </PathnameContext>
    </AppRouterContext>
  );
}

function ready() {
  client.setQueryData(key, {
    pages: [{ donors: [], hasMore: false, nextOffset: null }],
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

async function renderPage() {
  client.setQueryDefaults(key, {
    retry: false,
    retryOnMount: false,
    refetchOnMount: false,
  });
  serveWorkspace("missionary-1", (path, init) => {
    if (
      path === "/api/missionary/donors?limit=50&offset=0" &&
      (init.method ?? "GET") === "GET" &&
      mocks.isLoading
    ) {
      return new Promise<Response>(() => {});
    }

    throw new Error(`Unexpected partner request ${path}`);
  });

  if (!mocks.isLoading) {
    ready();
  }

  if (mocks.notSetUp) {
    refuse();
  }

  return await act(async () => render(page()));
}

afterEach(() => {
  cleanup();
  client.clear();
  vi.clearAllMocks();
  mocks.search = "";
  mocks.notSetUp = false;
});

describe("Partners page add link", () => {
  it("opens the add-partner dialog when a link asks for it, then clears the request", async () => {
    mocks.search = "add=1&view=monthly";
    await renderPage();
    await expect(
      screen.findByRole("dialog", { name: "Add partner" }),
    ).resolves.toBeTruthy();
    await waitFor(() =>
      expect(mocks.replace).toHaveBeenCalledWith("/donors?view=monthly", {
        scroll: false,
      }),
    );
  });

  it("WP7 1e, issue 2835 point 1: while the notice replaces Partners, an add link opens nothing and leaves the address; once Partners is back it is honoured", async () => {
    mocks.search = "add=1";
    mocks.notSetUp = true;
    const { rerender } = await renderPage();
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
    expect(screen.queryByRole("dialog", { name: "Add partner" })).toBeNull();
    expect(mocks.replace).not.toHaveBeenCalled();
    mocks.notSetUp = false;
    ready();
    rerender(page());
    await expect(
      screen.findByRole("dialog", { name: "Add partner" }),
    ).resolves.toBeTruthy();
    await waitFor(() =>
      expect(mocks.replace).toHaveBeenCalledWith("/donors", { scroll: false }),
    );
  });

  it("keeps the dialog closed on a plain visit", async () => {
    await renderPage();
    expect(screen.queryByRole("dialog", { name: "Add partner" })).toBeNull();
    expect(screen.getByRole("button", { name: "Add partner" })).toBeTruthy();
    expect(mocks.replace).not.toHaveBeenCalled();
  });
});

describe("WP7 1e fix round F6: a cold add link waits for the first read", () => {
  it("opens nothing while Partners is still loading, so a first read that meets the notice blocks it", async () => {
    mocks.search = "add=1";
    mocks.isLoading = true;

    try {
      await renderPage();
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
      expect(screen.queryByRole("dialog", { name: "Add partner" })).toBeNull();
      expect(mocks.replace).not.toHaveBeenCalled();
    } finally {
      mocks.isLoading = false;
    }
  });
});
