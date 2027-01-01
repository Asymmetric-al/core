// @vitest-environment jsdom

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import NextLink from "next/link";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createRef, useImperativeHandle, useReducer } from "react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import {
  ListQueryProvider,
  RootProviders,
  RouterAdapterContext,
  SelectionProvider,
  toast,
  useSelection,
} from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import { createClientConfig } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { PagesFolderContext } from "../../../../apps/admin/src/cms-ui/web-studio/pages/folders/pages-folder-context";
import { usePagesFolderWorkspace } from "../../../../apps/admin/src/cms-ui/web-studio/pages/folders/PagesFolderWorkspace";
import { dashboardRequest } from "./web-studio-dashboard-payload";
import { GridBulkActions } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/list-workspace/grid-bulk-actions";

const { payload, user, i18n } = await dashboardRequest();

const config = createClientConfig({
  config: payload.config,
  i18n,
  importMap: {},
  user: true,
});

const unexpected = vi.fn((): never => {
  throw new Error("Unexpected grid operation");
});

function Router({ children }: React.PropsWithChildren) {
  return (
    <RouterAdapterContext
      value={{
        Link: NextLink,
        pathname: "/web-studio/collections/pages",
        searchParams: new URLSearchParams(),
        params: {},
        router: {
          back: unexpected,
          push: unexpected,
          refresh: unexpected,
          replace: unexpected,
        },
      }}
    >
      {children}
    </RouterAdapterContext>
  );
}

type GridControls = {
  selection: ReturnType<typeof useSelection>;
  refresh: () => void;
};

function SelectedActions({
  controls,
  ...props
}: React.ComponentProps<typeof GridBulkActions> & {
  controls: React.Ref<GridControls>;
}) {
  const selection = useSelection();
  const [, refresh] = useReducer((value: boolean) => !value, false);
  useImperativeHandle(controls, () => ({ selection, refresh }), [selection]);

  return <GridBulkActions {...props} />;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GridBulkActions bulk delete outcome handling (WP6 part 2a)", () => {
  const bulk: React.ComponentProps<typeof GridBulkActions>["bulk"] = {
    collection: {
      slug: "pages",
      _sanitized: true,
      admin: { useAsTitle: "title" },
      fields: [],
      labels: { singular: "Page", plural: "Pages" },
      timestamps: true,
      authorship: { createdBy: false, updatedBy: false },
      upload: {
        staticDir: undefined,
        uploadInstructions: { useInAdmin: false },
      },
    },
    hasDeletePermission: true,
  };

  beforeEach(() => {
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
  });

  const noFilters = {};
  const firstPage = [{ id: 101 }, { id: 102 }];

  function PageList({
    children,
    docs = firstPage,
    query = noFilters,
  }: React.PropsWithChildren<{
    docs?: { id: number }[];
    query?: React.ComponentProps<typeof ListQueryProvider>["query"];
  }>) {
    return (
      <RootProviders
        data={{
          clientConfig: { ...config, collections: [bulk.collection] },
          user,
          permissions: {},
          dateFNSKey: i18n.dateFNSKey,
          dir: "ltr",
          languageCode: i18n.language,
          translations: i18n.translations,
          languageOptions: [],
          fallbackLang: "en",
          highContrastMode: false,
          isEmbedded: false,
          isNavOpen: true,
          suppressHydrationWarning: false,
          theme: "light",
          themeSource: "default",
        }}
        RouterAdapter={Router}
        serverFunction={unexpected}
      >
        <ListQueryProvider
          query={query}
          modifySearchParams
          data={undefined}
          collectionSlug="pages"
        >
          <SelectionProvider docs={docs} totalDocs={docs.length}>
            {children}
          </SelectionProvider>
        </ListQueryProvider>
      </RootProviders>
    );
  }

  function FolderList({ controls }: { controls: React.Ref<GridControls> }) {
    const { folders, listSlots } = usePagesFolderWorkspace({
      hasCreatePermission: true,
      isTrash: false,
    });

    return (
      <PagesFolderContext value={folders}>
        {listSlots.leadingPane}
        {listSlots.aboveGrid}
        <SelectedActions
          controls={controls}
          bulk={bulk}
          onDeleted={unexpected}
        />
      </PagesFolderContext>
    );
  }

  it.each([
    ["folder", "folder=unfiled"],
    ["website", "site=11111111-1111-4111-8111-111111111111"],
    ["search scope", "searchScope=all"],
  ])(
    "clears ticks when the %s changes without replacing the folder controls",
    async (_, next) => {
      const controls = createRef<GridControls>();

      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      onTestFinished(() => client.clear());

      const router = {
        back: unexpected,
        forward: unexpected,
        push: unexpected,
        replace: unexpected,
        prefetch: unexpected,
        refresh: unexpected,
        bfcacheId: "folders",
      };

      vi.stubGlobal("fetch", async (url: string) => {
        if (url === "/api/users/me") {
          return Response.json({ user });
        }

        if (url === "/api/payload-preferences/nav") {
          return Response.json({ value: { open: true } });
        }

        if (url === "/api/payload-preferences/web-studio.pages.folderColumn") {
          return Response.json({ value: { open: true } });
        }

        if (url === "/api/web-studio/sites") {
          return Response.json({ sites: [] });
        }

        if (url.split("?")[0] === "/api/web-studio/folders") {
          return Response.json({
            siteId: "11111111-1111-4111-8111-111111111111",
            generation: crypto.randomUUID(),
            folders: [
              {
                id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
                name: "Campaign",
                parentId: null,
                revision: 1,
              },
            ],
            placements: {},
          });
        }

        return unexpected();
      });

      const view = (search: string, ids: number[]) => (
        <QueryClientProvider client={client}>
          <AppRouterContext value={router}>
            <PathnameContext value="/web-studio/collections/pages">
              <SearchParamsContext value={new URLSearchParams(search)}>
                <PageList docs={ids.map((id) => ({ id }))}>
                  <FolderList controls={controls} />
                </PageList>
              </SearchParamsContext>
            </PathnameContext>
          </AppRouterContext>
        </QueryClientProvider>
      );

      const { rerender } = render(view("", [101, 102]));
      assert.isNotNull(controls.current);

      const first = controls.current.selection;
      act(() => first.setSelection(101));

      const folders = await screen.findByRole("button", { name: "Unfiled" });
      folders.focus();
      rerender(view("", [101, 102]));
      expect(controls.current.selection.selectedIDs).toEqual([101]);
      rerender(view(next, [103, 104]));
      expect(controls.current.selection.selectedIDs).toEqual([]);
      expect(controls.current.selection.count).toBe(0);
      expect(document.activeElement).toBe(folders);

      const second = controls.current.selection;
      act(() => second.toggleAll(true));
      expect(controls.current.selection.count).toBe(2);
      rerender(view("", [101, 102]));
      expect(controls.current.selection.selectAll).toBe("none");
      expect(controls.current.selection.selectedIDs).toEqual([]);
      expect(controls.current.selection.count).toBe(0);

      rerender(view(next, [103, 104]));
      expect(controls.current.selection.selectedIDs).toEqual([]);
      const third = controls.current.selection;

      act(() => {
        third.setSelection(103);
        rerender(view("", [101, 102]));
      });
      expect(controls.current.selection.selectedIDs).toEqual([]);
      expect(controls.current.selection.count).toBe(0);

      const returned = controls.current.selection;

      act(() => returned.setSelection(102));
      expect(controls.current.selection.selectedIDs).toEqual([102]);
      expect(unexpected).not.toHaveBeenCalled();
    },
  );

  async function deleteSelected(
    onDeleted: () => void,
    result: {
      pages: {
        deletedCount: number;
        errors: { message: string }[];
        ids: (number | string)[];
        totalCount: number;
      };
    },
    filtered = false,
  ) {
    const { ids, errors, totalCount, deletedCount } = result.pages;

    const deleteURL = filtered
      ? "/api/pages?limit=0&where[and][0][id][in][0]=101&where[and][1][title][equals]=News&where[and][2][slug][equals]=today"
      : "/api/pages?limit=0&where[and][0][id][in][0]=101";

    const query = filtered
      ? {
          where: {
            and: [{ title: { equals: "News" } }],
            or: [{ slug: { equals: "today" } }],
          },
        }
      : {};

    const transport = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/users/me" && (init?.method ?? "GET") === "GET") {
        return Response.json({ user });
      }

      if (
        url === "/api/payload-preferences/nav" &&
        (init?.method ?? "GET") === "GET"
      ) {
        return Response.json({ value: { open: true } });
      }

      expect(init?.method, url).toBe("delete");
      expect(decodeURIComponent(url)).toBe(deleteURL);

      return Response.json(
        {
          docs: ids.map((id) => ({ id })),
          errors,
          totalDocs: totalCount,
        },
        { status: errors.length > 0 ? 400 : 200 },
      );
    });

    vi.stubGlobal("fetch", transport);

    const controls = createRef<GridControls>();

    await act(async () => {
      render(
        <PageList query={query}>
          <SelectedActions
            controls={controls}
            bulk={bulk}
            onDeleted={onDeleted}
          />
        </PageList>,
      );
    });

    assert.isNotNull(controls.current);

    const initial = controls.current.selection;

    act(() => initial.setSelection(101));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    const confirm = await screen.findByRole("button", { name: "Confirm" });
    const { selection, refresh } = controls.current;

    expect(selection.count).toBe(1);
    expect(selection.selectAll).toBe("some");
    expect(selection.selectedIDs).toEqual([101]);

    const toggleAll = vi.spyOn(selection, "toggleAll");

    act(refresh);
    await act(async () => {
      fireEvent.click(confirm);
    });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull(),
    );

    onTestFinished(() => {
      expect(unexpected).not.toHaveBeenCalled();
      expect(
        transport.mock.calls.map(([url]) => decodeURIComponent(url)),
      ).toEqual(
        expect.arrayContaining([
          "/api/users/me",
          "/api/payload-preferences/nav",
          deleteURL,
        ]),
      );
      expect(
        transport.mock.settledResults.map((outcome) => outcome.type),
      ).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
    });
    expect(controls.current.selection.selectedIDs).toEqual(
      deletedCount === 0 && errors.length > 0 ? [101] : [],
    );

    return toggleAll;
  }

  it("limits the deletion to selected IDs that still match both list groups", async () => {
    const onDeleted = vi.fn<() => void>();

    await deleteSelected(
      onDeleted,
      {
        pages: { deletedCount: 1, errors: [], ids: [101], totalCount: 1 },
      },
      true,
    );

    expect(onDeleted).toHaveBeenCalledOnce();
  });

  it("calls neither clearSelection nor onDeleted when bulk delete is refused with errors", async () => {
    const onDeleted = vi.fn<() => void>();

    const toggleAll = await deleteSelected(onDeleted, {
      pages: {
        deletedCount: 0,
        errors: [
          {
            message:
              "This page was opened for a different organization, so changes here can't be saved. Reload the page to continue. If you just published something, go back to that organization to check it.",
          },
        ],
        ids: [],
        totalCount: 0,
      },
    });

    expect(toggleAll).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it("clears the selection, reloads and explains when no selected record still matches", async () => {
    const onDeleted = vi.fn<() => void>();
    const start = toast.getHistory().length;

    const toggleAll = await deleteSelected(
      onDeleted,
      {
        pages: { deletedCount: 0, errors: [], ids: [], totalCount: 0 },
      },
      true,
    );

    expect(toggleAll).toHaveBeenCalledOnce();
    expect(onDeleted).toHaveBeenCalledOnce();
    expect(toast.getHistory().slice(start)).toContainEqual(
      expect.objectContaining({
        title:
          "Nothing was deleted. The selected records no longer match this list.",
      }),
    );
  });

  it("clears selection and notifies onDeleted when bulk delete deletes documents without errors", async () => {
    const onDeleted = vi.fn<() => void>();

    const toggleAll = await deleteSelected(onDeleted, {
      pages: {
        deletedCount: 1,
        errors: [],
        ids: [101],
        totalCount: 1,
      },
    });

    expect(toggleAll).toHaveBeenCalledOnce();
    expect(onDeleted).toHaveBeenCalledOnce();
  });

  it("clears selection and refreshes the list when bulk delete partly succeeds alongside errors", async () => {
    const onDeleted = vi.fn<() => void>();

    const toggleAll = await deleteSelected(onDeleted, {
      pages: {
        deletedCount: 2,
        errors: [{ message: "Document is locked" }],
        ids: [101, 102],
        totalCount: 3,
      },
    });

    expect(toggleAll).toHaveBeenCalledOnce();
    expect(onDeleted).toHaveBeenCalledOnce();
  });
});
