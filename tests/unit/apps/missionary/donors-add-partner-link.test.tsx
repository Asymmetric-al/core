// @vitest-environment jsdom
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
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
  waitFor,
} from "@testing-library/react";

import { createRef, useImperativeHandle } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DonorsPageHeader } from "../../../../apps/missionary/app/donors/donors-page-header";

import { partner } from "./partner-rows";

import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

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

const filters =
  createRef<ReturnType<typeof useDonorsPageViewFields>["filters"]>();

function SearchProbe() {
  const view = useDonorsPageViewFields();
  useImperativeHandle(filters, () => view.filters, [view.filters]);

  return null;
}

const key = ["donors", "missionary", "missionary-1", "redacted"];

function page() {
  return (
    <AppRouterContext value={router}>
      <PathnameContext value="/donors">
        <SearchParamsContext value={new URLSearchParams(mocks.search)}>
          <QueryClientProvider client={client}>
            <DonorsPageViewProvider>
              <DonorsPageHeader />
              <SearchProbe />
            </DonorsPageViewProvider>
          </QueryClientProvider>
        </SearchParamsContext>
      </PathnameContext>
    </AppRouterContext>
  );
}

function ready(donors: Donor[] = [], hasMore = false) {
  client.setQueryData(key, {
    pages: [{ donors, hasMore, nextOffset: hasMore ? donors.length : null }],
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

async function renderPage(donors: Donor[] = [], hasMore = false) {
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
    ready(donors, hasMore);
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

describe("AL-3338 UI-001: the Partners export names the avatar URL CSV it writes", () => {
  const grace: Donor = {
    ...partner,
    id: "grace",
    name: "Grace Community",
    avatar_url: "https://cdn.example.test/grace.png",
  };

  const blair: Donor = {
    ...partner,
    id: "blair",
    name: "Blair Reed",
    avatar_url: "https://cdn.example.test/blair.png",
  };

  async function exported(button: HTMLElement) {
    const blobs: Blob[] = [];

    const create = vi
      .spyOn(URL, "createObjectURL")
      .mockImplementation((blob) => {
        if (blob instanceof Blob) {
          blobs.push(blob);
        }

        return "blob:partners";
      });

    const revoke = vi.spyOn(URL, "revokeObjectURL").mockReturnValue();

    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockReturnValue();

    try {
      fireEvent.click(button);
      expect(blobs).toHaveLength(1);

      return (await blobs[0]?.text())?.replace(/^\uFEFF/u, "");
    } finally {
      create.mockRestore();
      revoke.mockRestore();
      click.mockRestore();
    }
  }

  it("writes the avatar URLs of the partners shown, and only those a search leaves", async () => {
    await renderPage([grace, blair]);

    const button = screen.getByRole("button", { name: "Export avatar URLs" });
    expect(button).toHaveProperty("disabled", false);
    await expect(exported(button)).resolves.toBe(
      '"Avatar URL"\r\n"https://cdn.example.test/grace.png"\r\n"https://cdn.example.test/blair.png"\r\n',
    );

    act(() => filters.current?.setSearchTerm("blair"));
    await expect(
      exported(screen.getByRole("button", { name: "Export avatar URLs" })),
    ).resolves.toBe('"Avatar URL"\r\n"https://cdn.example.test/blair.png"\r\n');
  });

  it("says only the loaded partners are exported when more pages exist", async () => {
    await renderPage([grace, blair], true);

    const button = screen.getByRole("button", {
      name: "Export avatar URLs of the 2 loaded",
    });

    await expect(exported(button)).resolves.toBe(
      '"Avatar URL"\r\n"https://cdn.example.test/grace.png"\r\n"https://cdn.example.test/blair.png"\r\n',
    );
  });

  it("is unavailable when no partner shown has an avatar URL", async () => {
    await renderPage([{ ...grace, avatar_url: undefined }, blair]);

    act(() => filters.current?.setSearchTerm("grace"));
    expect(
      screen.getByRole("button", { name: "Export avatar URLs" }),
    ).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", { name: /Export CSV/u })).toBeNull();
  });
});
