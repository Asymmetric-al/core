// @vitest-environment jsdom

import { CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  PagePublicationBadge,
  PagePublicationContext,
  usePagePublication,
} from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/list-workspace/page-publication";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-3339: the hook reads only the API route and locale from Payload's config providers, which need a running admin to mount.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  () => ({
    useConfig: () => ({ config: { routes: { api: "/web-studio-api" } } }),
    useLocale: () => ({ code: "en" }),
  }),
);

const page = (n: number) =>
  `${n.toString(16).padStart(8, "0")}-1111-4111-8111-111111111111`;

function List({
  ids,
  updatedAt = "2026-12-16T10:00:00.000Z",
}: {
  ids: string[];
  updatedAt?: string;
}) {
  const publication = usePagePublication(ids.map((id) => ({ id, updatedAt })));

  return (
    <PagePublicationContext value={publication}>
      <p>{publication.status}</p>
      {ids.map((id) => (
        <PagePublicationBadge key={id} id={id} />
      ))}
    </PagePublicationContext>
  );
}

function renderList(ids: string[]) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <List ids={ids} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  vi.unstubAllGlobals();
});

describe("ISM-03: the Pages list asks Core for each shown page's publication state", () => {
  it("asks for the shown pages in batches of at most 100 and badges each from the answer", async () => {
    const ids = Array.from({ length: 101 }, (_, index) => page(index + 1));

    const fetch = vi.fn(async (input: string) => {
      const asked = new URL(input, "https://admin.test").searchParams;

      return Response.json({
        states: Object.fromEntries(
          (asked.get("ids") ?? "")
            .split(",")
            .map((id) => [id, id === page(1) ? "public" : "editors_only"]),
        ),
        visibility: { [page(1)]: "shown" },
      });
    });

    vi.stubGlobal("fetch", fetch);
    renderList([...ids, "not-a-page-id", page(1).toUpperCase()]);

    await screen.findByText("ready");
    expect(fetch).toHaveBeenCalledTimes(2);

    const asked = fetch.mock.calls.map(([input]) => {
      const url = new URL(input, "https://admin.test");

      expect(url.pathname).toBe("/web-studio-api/web-studio/page-publication");
      expect(url.searchParams.get("locale")).toBe("en");

      return (url.searchParams.get("ids") ?? "").split(",");
    });

    const byText = (first: string, second: string) =>
      first.localeCompare(second);

    expect(
      asked
        .map((batch) => batch.length)
        .toSorted((first, second) => first - second),
    ).toEqual([1, 100]);
    expect(asked.flat().toSorted(byText)).toEqual(ids.toSorted(byText));
    expect(screen.getAllByText("Public")).toHaveLength(2);
    expect(screen.getAllByText("Editors only")).toHaveLength(100);
  });

  it("asks for no more pages at once than the capacity profile says", async () => {
    const budget = CAPACITY_PROFILE.budgets["publish.standingRows"];
    const { limit } = budget;
    Object.assign(budget, { limit: 40 });
    onTestFinished(() => {
      Object.assign(budget, { limit });
    });

    const batches: number[] = [];
    vi.stubGlobal("fetch", async (input: string) => {
      const asked = new URL(input, "https://admin.test").searchParams;
      batches.push((asked.get("ids") ?? "").split(",").length);

      return Response.json({ states: {}, visibility: {} });
    });
    renderList(Array.from({ length: 101 }, (_, index) => page(index + 1)));

    await screen.findByText("ready");
    expect(batches).toEqual([40, 40, 21]);
  });

  it("says it couldn't check only for a visible page omitted from an otherwise successful read", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        states: { [page(1)]: "shared_by_link" },
        visibility: { [page(1)]: "shown" },
      }),
    );
    renderList([page(1), page(2)]);
    await screen.findByText("Shared by link");
    expect(screen.getByText("Couldn’t check")).toBeTruthy();
  });

  it("rechecks an in-place autosave and a withdrawal in another tab, even with focus refetch off by default", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { refetchOnWindowFocus: false } },
    });

    const id = page(1);
    let state = "shared_by_link";
    vi.stubGlobal("fetch", async () =>
      Response.json({
        states: { [id]: state },
        visibility: state === "withdrawn" ? {} : { [id]: "shown" },
      }),
    );

    const list = (updatedAt: string) => (
      <QueryClientProvider client={client}>
        <List ids={[id]} updatedAt={updatedAt} />
      </QueryClientProvider>
    );

    const view = render(list("2026-12-16T10:00:00.000Z"));
    await screen.findByText("Shared by link");
    state = "older_version_shared_by_link";
    view.rerender(list("2026-12-16T10:00:02.000Z"));
    await screen.findByText("Older version shared by link");
    expect(screen.queryByText("Shared by link")).toBeNull();

    state = "withdrawn";
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await screen.findByText("Withdrawn");
    expect(screen.queryByText("Older version shared by link")).toBeNull();
  });

  it("says it couldn't check, never a guess, when Core cannot answer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "down" }, { status: 503 })),
    );
    renderList([page(1), page(2)]);

    await waitFor(() =>
      expect(screen.getAllByText("Couldn’t check")).toHaveLength(2),
    );
  });

  it.each([
    ["public", "shown", "Public"],
    ["public", "giving_off", "Public · Giving is off"],
    [
      "older_version_public",
      "giving_off",
      "Older version public · Giving is off",
    ],
    ["shared_by_link", "giving_off", "Shared by link · Giving is off"],
    ["public", "not_shown", "Not showing to visitors"],
    ["shared_by_link", "not_shown", "Not showing to visitors"],
    ["older_version_public", "not_shown", "Not showing to visitors"],
    ["public", "unchecked", "Couldn’t check if visitors see it"],
    ["older_version_public", "unchecked", "Couldn’t check if visitors see it"],
    ["public", undefined, "Couldn’t check if visitors see it"],
    [
      "public",
      "a word this version does not know",
      "Couldn’t check if visitors see it",
    ],
    ["editors_only", undefined, "Editors only"],
    ["withdrawn", undefined, "Withdrawn"],
  ])(
    "AL-2671 FR-65: badges a page that is %s and, for visitors, %s as “%s”",
    async (state, visibility, label) => {
      vi.stubGlobal("fetch", async () =>
        Response.json({
          states: { [page(1)]: state },
          visibility: visibility ? { [page(1)]: visibility } : undefined,
        }),
      );
      const view = renderList([page(1)]);
      await screen.findByText("ready");

      expect(
        view.container.querySelector('[data-slot="badge"]')?.textContent,
      ).toBe(label);
    },
  );

  it("reads a refused answer to its end, because Chromium never finishes an unread no-store request", async () => {
    const refused = Response.json({ error: "down" }, { status: 503 });
    vi.stubGlobal("fetch", async () => refused);
    renderList([page(1)]);

    await screen.findByText("Couldn’t check");
    expect(refused.bodyUsed).toBe(true);
  });

  it("asks nothing when no shown page has a page ID", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    renderList([]);

    await screen.findByText("ready");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reads live paths and keeps known unchanged badges while newly expanded rows load", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const first = page(1);
    const second = page(2);
    const pendingExpand = Promise.withResolvers<Response>();

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          states: { [first]: "public" },
          visibility: { [first]: "shown" },
          paths: { [first]: "/about" },
        }),
      )
      .mockReturnValueOnce(pendingExpand.promise);

    vi.stubGlobal("fetch", fetchMock);

    function ListWithPaths({ ids }: { ids: string[] }) {
      const publication = usePagePublication(
        ids.map((id) => ({ id, updatedAt: "2026-12-16T10:00:00.000Z" })),
      );

      return (
        <PagePublicationContext value={publication}>
          <p>{publication.status}</p>
          <p data-testid="path-1">{publication.paths?.[first] ?? ""}</p>
          {ids.map((id) => (
            <PagePublicationBadge key={id} id={id} />
          ))}
        </PagePublicationContext>
      );
    }

    const view = render(
      <QueryClientProvider client={client}>
        <ListWithPaths ids={[first]} />
      </QueryClientProvider>,
    );

    await screen.findByText("ready");
    expect(screen.getByText("Public")).toBeTruthy();
    expect(screen.getByTestId("path-1").textContent).toBe("/about");

    view.rerender(
      <QueryClientProvider client={client}>
        <ListWithPaths ids={[first, second]} />
      </QueryClientProvider>,
    );

    await screen.findByText("loading");
    expect(screen.getByText("Public")).toBeTruthy();
    expect(screen.getByTestId("path-1").textContent).toBe("/about");
    expect(screen.queryByText("Couldn’t check")).toBeNull();

    pendingExpand.resolve(
      Response.json({
        states: { [first]: "public", [second]: "editors_only" },
        visibility: { [first]: "shown" },
        paths: { [first]: "/about" },
      }),
    );

    await screen.findByText("ready");
    expect(screen.getByText("Editors only")).toBeTruthy();
  });
});
