// @vitest-environment jsdom
import { toast } from "../../../../packages/ui/node_modules/sonner";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { PartnerLink } from "../../../../apps/missionary/app/donors/open-partner-from-link";

import { serveWorkspace } from "./layout-shell";
import { partner } from "./partner-rows";
import { getQueryClient } from "@asym/database/providers";
import { QueryClientProvider } from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  DonorsPageViewProvider,
  useDonorsPageViewFields,
} from "../../../../apps/missionary/app/donors/use-donors-page-view";

const client = getQueryClient();

const mocks = {
  search: "",
  replace: vi.fn(),
  selectById: vi.fn(),
  loadMore: vi.fn(),
};

const avery = { ...partner, id: "avery" };
const grace = { ...partner, id: "grace", name: "Grace" };
const nextPage = () => Promise.withResolvers<Response>();

function observePartners(
  rows: (typeof partner)[],
  hasMore = false,
  waiting = false,
) {
  const next = nextPage();
  client.setQueryDefaults(["donors"], { retry: false });
  serveWorkspace("links", (path, init) => {
    if ((init.method ?? "GET") === "GET") {
      if (path === "/api/missionary/donors?limit=50&offset=0") {
        return waiting
          ? next.promise
          : Response.json({
              donors: rows,
              hasMore,
              nextOffset: hasMore ? 50 : null,
            });
      }

      if (hasMore && path === "/api/missionary/donors?limit=50&offset=50") {
        return next.promise;
      }
    }

    throw new Error(`Unexpected partner read ${path}`);
  });

  return next;
}

function Selection() {
  const view = useDonorsPageViewFields();
  const { donors, status, profile } = view;

  const actions = {
    ...donors,
    selectById(id: string) {
      mocks.selectById(id);
      donors.selectById(id);
    },
    async loadMore() {
      mocks.loadMore();
      await donors.loadMore();
    },
  };

  return (
    <>
      <PartnerLink view={{ ...view, donors: actions }} />
      <output>{profile && !status.isLoading ? "Ready" : "Loading"}</output>
      <output aria-label="Selected partner">{donors.selected?.id}</output>
      <button type="button" onClick={() => donors.selectById("avery")}>
        Pick Avery
      </button>
      <button
        type="button"
        onClick={() => view.noteComposer.setNoteInput("Called Tuesday")}
      >
        Type a note
      </button>
      <output aria-label="Note draft">{view.noteComposer.noteInput}</output>
      <button
        type="button"
        onClick={() => {
          donors.loadMore().catch(globalThis.reportError);
        }}
      >
        Retry page
      </button>
    </>
  );
}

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
          <QueryClientProvider client={client}>
            <DonorsPageViewProvider>
              <Selection />
            </DonorsPageViewProvider>
          </QueryClientProvider>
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

beforeEach(() => {
  toastStart = toast.getHistory().length;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.search = "";
  client.clear();
  client.setQueryDefaults(["donors"], {});
});

describe("Partners page partner link", () => {
  it("opens the partner a link names, then clears the request", async () => {
    mocks.search = "partner=grace&view=monthly";
    observePartners([avery, grace]);
    render(page());
    await waitFor(() => expect(mocks.selectById).toHaveBeenCalledWith("grace"));
    expect(mocks.replace).toHaveBeenCalledWith("/donors?view=monthly", {
      scroll: false,
    });
    expect(screen.getByLabelText("Selected partner").textContent).toBe("grace");
    expect(errorToasts()).toEqual([]);
  });

  it("loads more partners when the named partner isn't loaded yet", async () => {
    mocks.search = "partner=grace";
    const next = observePartners([avery], true);
    const { rerender } = render(page());
    await waitFor(() => expect(mocks.loadMore).toHaveBeenCalledOnce());
    // A re-render before the page arrives must not ask for it twice.
    rerender(page());
    expect(mocks.loadMore).toHaveBeenCalledOnce();
    expect(mocks.selectById).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
    await act(async () =>
      next.resolve(
        Response.json({ donors: [grace], hasMore: false, nextOffset: null }),
      ),
    );
    await waitFor(() =>
      expect(mocks.selectById).toHaveBeenCalledExactlyOnceWith("grace"),
    );
    expect(mocks.loadMore).toHaveBeenCalledOnce();
  });

  it.each([
    ["arrives during a", false, false],
    ["is interrupted by a", true, false],
    ["is interrupted by a fast", true, true],
  ] as const)(
    "finds a partner on the next page when the link %s refresh",
    async (_timing, interrupted, fast) => {
      const key = ["donors", "missionary", "links", "redacted"];
      const first = { donors: [avery], hasMore: true, nextOffset: 50 };
      const refresh = nextPage();
      const superseded = nextPage();
      const cancelled = vi.fn<() => void>();
      const link = "partner=grace&view=monthly";
      const prior = interrupted ? [0, 50] : [0];
      const offsets: number[] = [];
      serveWorkspace("links", (path, init) => {
        if (path === "/api/missionary/donors?limit=50&offset=0") {
          offsets.push(0);

          return offsets.length === 1 ? Response.json(first) : refresh.promise;
        }

        if (path === "/api/missionary/donors?limit=50&offset=50") {
          offsets.push(50);

          if (interrupted && offsets.length === 2) {
            init.signal?.addEventListener("abort", cancelled);

            return superseded.promise;
          }

          return Response.json({
            donors: [grace],
            hasMore: false,
            nextOffset: null,
          });
        }

        throw new Error(`Unexpected partner read ${path}`);
      });
      mocks.search = interrupted ? link : "";
      const { rerender } = render(page());
      await screen.findByText("Ready");
      await waitFor(() => expect(offsets).toEqual(prior));
      const pending = client.refetchQueries({ queryKey: key });
      mocks.search = link;

      if (!fast) {
        rerender(page());
      }

      expect(offsets).toEqual([...prior, 0]);
      expect(cancelled).toHaveBeenCalledTimes(interrupted ? 1 : 0);
      expect(mocks.replace).not.toHaveBeenCalled();
      await act(async () => {
        refresh.resolve(Response.json(first));
        await pending;
      });
      await waitFor(() => expect(offsets).toEqual([...prior, 0, 50]));

      if (interrupted) {
        await act(async () =>
          superseded.resolve(
            Response.json({ donors: [], hasMore: false, nextOffset: null }),
          ),
        );
      }

      await waitFor(() =>
        expect(mocks.selectById).toHaveBeenCalledExactlyOnceWith("grace"),
      );
      expect(mocks.loadMore).toHaveBeenCalledTimes(interrupted ? 2 : 1);
      expect(mocks.replace).toHaveBeenCalledExactlyOnceWith(
        "/donors?view=monthly",
        {
          scroll: false,
        },
      );
    },
  );

  it.each(["interrupted", "retried", "completed"])(
    "keeps a manual choice and note when the linked read is %s",
    async (outcome) => {
      const key = ["donors", "missionary", "links", "redacted"];
      const next = nextPage();
      const first = { donors: [avery], hasMore: true, nextOffset: 50 };
      const last = { donors: [grace], hasMore: false, nextOffset: null };
      const secondPage = vi.fn(async () => Response.json(last));
      secondPage.mockReturnValueOnce(next.promise);

      if (outcome === "retried") {
        for (let retry = 0; retry < 3; retry += 1) {
          secondPage.mockResolvedValueOnce(
            Response.json({ error: "Busy" }, { status: 503 }),
          );
        }
      }

      client.setQueryDefaults(["donors"], { retryDelay: 0 });
      serveWorkspace("links", (path) => {
        if (path === "/api/missionary/donors?limit=50&offset=0") {
          return Response.json(first);
        }

        if (path === "/api/missionary/donors?limit=50&offset=50") {
          return secondPage();
        }

        throw new Error(`Unexpected partner read ${path}`);
      });

      mocks.search = "partner=grace&view=monthly";
      const { rerender } = render(page());
      await waitFor(() => expect(secondPage).toHaveBeenCalledOnce());
      fireEvent.click(screen.getByRole("button", { name: "Pick Avery" }));
      fireEvent.click(screen.getByRole("button", { name: "Type a note" }));

      const chosen = screen.getByLabelText("Selected partner");
      const draft = screen.getByLabelText("Note draft");
      expect(chosen.textContent).toBe("avery");
      expect(draft.textContent).toBe("Called Tuesday");

      if (outcome === "interrupted") {
        await act(() => client.refetchQueries({ queryKey: key }));
      }

      await act(async () => {
        next.resolve(
          outcome === "retried"
            ? Response.json({ error: "Busy" }, { status: 503 })
            : Response.json(last),
        );
      });
      await waitFor(() => expect(client.isFetching({ queryKey: key })).toBe(0));

      const retry = outcome === "retried";
      expect(secondPage).toHaveBeenCalledTimes(retry ? 4 : 1);
      expect(client.getQueryState(key)?.status).toBe(
        retry ? "error" : "success",
      );

      if (retry) {
        fireEvent.click(screen.getByRole("button", { name: "Retry page" }));
      }

      await waitFor(() =>
        expect(secondPage).toHaveBeenCalledTimes(retry ? 5 : 1),
      );
      await waitFor(() => expect(client.isFetching({ queryKey: key })).toBe(0));
      rerender(page());
      expect(chosen.textContent).toBe("avery");
      expect(draft.textContent).toBe("Called Tuesday");
      expect(mocks.selectById).not.toHaveBeenCalled();
      expect(mocks.replace).toHaveBeenCalledExactlyOnceWith(
        "/donors?view=monthly",
        { scroll: false },
      );
      expect(errorToasts()).toEqual([]);

      mocks.search = "view=monthly";
      rerender(page());
      mocks.search = "partner=grace&view=monthly";
      rerender(page());
      await waitFor(() => expect(chosen.textContent).toBe("grace"));
    },
  );

  it("pages on after a failed next page is tried again", async () => {
    mocks.search = "partner=grace";
    client.setQueryDefaults(["donors"], { retry: false });
    let secondPageReads = 0;
    serveWorkspace("links", (path) => {
      if (path === "/api/missionary/donors?limit=50&offset=0") {
        return Response.json({
          donors: [avery],
          hasMore: true,
          nextOffset: 50,
        });
      }

      if (path === "/api/missionary/donors?limit=50&offset=50") {
        secondPageReads += 1;

        return secondPageReads === 1
          ? Response.json({ error: "Unavailable" }, { status: 503 })
          : Response.json({
              donors: [grace],
              hasMore: false,
              nextOffset: null,
            });
      }

      throw new Error(`Unexpected partner read ${path}`);
    });
    render(page());
    await waitFor(() => expect(secondPageReads).toBe(1));
    await waitFor(() =>
      expect(
        client.getQueryState(["donors", "missionary", "links", "redacted"])
          ?.status,
      ).toBe("error"),
    );
    await act(async () => {
      await client.refetchQueries({ queryKey: ["donors"] });
    });
    await waitFor(() =>
      expect(mocks.selectById).toHaveBeenCalledExactlyOnceWith("grace"),
    );
    expect(secondPageReads).toBe(2);
  });

  it("says so when the partner isn't in the list, and clears the request", async () => {
    mocks.search = "partner=gone";
    observePartners([avery]);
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
    observePartners([avery]);
    const { rerender } = render(page());
    await waitFor(() => expect(errorToasts()).toHaveLength(1));
    await act(async () => {
      client.setQueryData(["donors", "missionary", "links", "redacted"], {
        pages: [{ donors: [{ ...avery }], hasMore: false, nextOffset: null }],
        pageParams: [0],
      });
      rerender(page());
    });
    expect(errorToasts()).toHaveLength(1);
    expect(mocks.replace).toHaveBeenCalledOnce();
  });

  it("does nothing while the list loads, or on a plain visit", async () => {
    mocks.search = "partner=grace";
    const first = observePartners([grace], false, true);
    const { rerender } = await act(async () => render(page()));
    expect(screen.getByText("Loading")).toBeTruthy();
    expect(mocks.selectById).not.toHaveBeenCalled();
    expect(mocks.loadMore).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
    mocks.search = "";
    rerender(page());
    await act(async () =>
      first.resolve(
        Response.json({ donors: [grace], hasMore: false, nextOffset: null }),
      ),
    );
    await screen.findByText("Ready");
    expect(mocks.selectById).not.toHaveBeenCalled();
    expect(mocks.loadMore).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
  });
});
