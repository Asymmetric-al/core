// @vitest-environment jsdom
import { toast } from "../../../../packages/ui/node_modules/sonner";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { cleanup, render, waitFor } from "@testing-library/react";
import React from "react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { OpenPartnerFromLink } from "../../../../apps/missionary/app/donors/open-partner-from-link";

const mocks = vi.hoisted(() => ({
  search: "",
  replace: vi.fn(),
  selectById: vi.fn(),
  loadMore: vi.fn(),
  view: {
    status: { isLoading: false, error: null as string | null },
    donors: {
      all: [] as { id: string }[],
      hasMore: false,
      isLoadingMore: false,
    },
  },
}));

const router = {
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
  replace: mocks.replace,
  push: vi.fn(),
  refresh: vi.fn(),
  bfcacheId: "partners",
};

function page() {
  return (
    <AppRouterContext value={router}>
      <PathnameContext value="/donors">
        <SearchParamsContext value={new URLSearchParams(mocks.search)}>
          <OpenPartnerFromLink />
        </SearchParamsContext>
      </PathnameContext>
    </AppRouterContext>
  );
}

let toastStart = 0;

function errorToasts() {
  return toast
    .getHistory()
    .slice(toastStart)
    .filter((item) => "type" in item && item.type === "error");
}

vi.mock("../../../../apps/missionary/app/donors/use-donors-page-view", () => ({
  useDonorsPageViewFields: () => ({
    status: mocks.view.status,
    donors: {
      ...mocks.view.donors,
      selectById: mocks.selectById,
      loadMore: mocks.loadMore,
    },
  }),
}));

beforeEach(() => {
  toastStart = toast.getHistory().length;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.search = "";
  mocks.view.status = { isLoading: false, error: null };
  mocks.view.donors = { all: [], hasMore: false, isLoadingMore: false };
});

describe("Partners page partner link", () => {
  it("opens the partner a link names, then clears the request", async () => {
    mocks.search = "partner=grace&view=monthly";
    mocks.view.donors.all = [{ id: "avery" }, { id: "grace" }];
    render(page());
    await waitFor(() => expect(mocks.selectById).toHaveBeenCalledWith("grace"));
    expect(mocks.replace).toHaveBeenCalledWith("/donors?view=monthly", {
      scroll: false,
    });
    expect(errorToasts()).toEqual([]);
  });

  it("loads more partners when the named partner isn't loaded yet", async () => {
    mocks.search = "partner=grace";
    mocks.view.donors.all = [{ id: "avery" }];
    mocks.view.donors.hasMore = true;
    const { rerender } = render(page());
    await waitFor(() => expect(mocks.loadMore).toHaveBeenCalledOnce());
    // A re-render before the page arrives must not ask for it twice.
    rerender(page());
    expect(mocks.loadMore).toHaveBeenCalledOnce();
    expect(mocks.selectById).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("says so when the partner isn't in the list, and clears the request", async () => {
    mocks.search = "partner=gone";
    mocks.view.donors.all = [{ id: "avery" }];
    render(page());
    await waitFor(() =>
      expect(errorToasts()).toContainEqual(
        expect.objectContaining({
          title: "That partner isn’t in your list any more.",
        }),
      ),
    );
    expect(mocks.selectById).not.toHaveBeenCalled();
    expect(mocks.replace).toHaveBeenCalledWith("/donors", { scroll: false });
  });

  it("honours a link once, even if the page re-renders before the URL clears", async () => {
    mocks.search = "partner=gone";
    mocks.view.donors.all = [{ id: "avery" }];
    const { rerender } = render(page());
    await waitFor(() => expect(errorToasts()).toHaveLength(1));
    mocks.view.donors.all = [{ id: "avery" }];
    rerender(page());
    expect(errorToasts()).toHaveLength(1);
    expect(mocks.replace).toHaveBeenCalledOnce();
  });

  it("does nothing while the list loads, or on a plain visit", () => {
    mocks.search = "partner=grace";
    mocks.view.status.isLoading = true;
    const { unmount } = render(page());
    unmount();
    mocks.search = "";
    mocks.view.status.isLoading = false;
    render(page());
    expect(mocks.selectById).not.toHaveBeenCalled();
    expect(mocks.loadMore).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
  });
});
