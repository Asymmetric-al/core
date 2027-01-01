// @vitest-environment jsdom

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
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));

    const controls = createRef<GridControls>();

    await act(async () => {
      render(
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
            <SelectionProvider docs={[{ id: 101 }, { id: 102 }]} totalDocs={2}>
              <SelectedActions
                controls={controls}
                bulk={bulk}
                onDeleted={onDeleted}
              />
            </SelectionProvider>
          </ListQueryProvider>
        </RootProviders>,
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
