import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import NextLink from "next/link";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { use, useSyncExternalStore } from "react";
import { onTestFinished, vi } from "vitest";
import { z } from "zod";

import {
  ListQueryProvider,
  RootProviders,
  RouterAdapterContext,
} from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { createClientConfig } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { PagesNativeListView } from "../../../../apps/admin/src/cms-ui/web-studio/pages/list/PagesNativeListView";
import { dashboardRequest } from "./web-studio-dashboard-payload";
import { createLibraryServer } from "./web-studio-library-server";

import type { ListQuery } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import type { PagePublicationAnswer } from "../../../../apps/admin/src/cms/page-publication";
import type { LibraryPage, LibraryServer } from "./web-studio-library-server";

export const HOME = "11111111-1111-4111-8111-111111111111";
export const YOUTH = "22222222-2222-4222-8222-222222222222";

export const idOf = (index: number) =>
  `bbbbbbbb-bbbb-4bbb-8bbb-${String(index).padStart(12, "0")}`;

export const folderId = (index: number) =>
  `aaaaaaaa-aaaa-4aaa-8aaa-${String(index).padStart(12, "0")}`;

export const pageRow = (
  index: number,
  title: string,
  folder: string | null = null,
  rest: Partial<LibraryPage> = {},
): LibraryPage => ({
  id: idOf(index),
  title,
  slug: title.toLowerCase().replaceAll(" ", "-"),
  family: "standard",
  site: HOME,
  folder,
  ...rest,
});

export const CAMPAIGN = folderId(1);
export const SPRING = folderId(2);
export const sites = [{ id: HOME, label: "Main" }];

export const campaignLibrary = () =>
  createLibraryServer({
    sites,
    folders: [
      { id: CAMPAIGN, name: "Campaign", parentId: null },
      { id: SPRING, name: "Spring", parentId: CAMPAIGN },
    ],
    pages: [
      pageRow(1, "Appeal letter", CAMPAIGN),
      pageRow(2, "Loose page"),
      pageRow(3, "Other page"),
    ],
  });

const PATH = "/web-studio/collections/pages";
const FAMILIES = { standard: "Standard page", article: "Article" };

const FIELDS = [
  { name: "title", type: "text" as const, label: "Title" },
  { name: "slug", type: "text" as const, label: "Slug" },
  {
    name: "family",
    type: "select" as const,
    label: "Kind",
    options: [
      { label: "Standard page", value: "standard" },
      { label: "Article", value: "article" },
      { label: "Missionary page", value: "missionary" },
    ],
  },
  { name: "updatedAt", type: "date" as const, label: "Updated at" },
];

const { payload, user, i18n } = await dashboardRequest();

const config = createClientConfig({
  config: payload.config,
  i18n,
  importMap: {},
  user: true,
});

const pagesConfig = config.collections.find(({ slug }) => slug === "pages");

if (!pagesConfig) {
  throw new Error("The Payload fixture has no pages.");
}

const clientConfig = {
  ...config,
  collections: [{ ...pagesConfig, fields: FIELDS }],
};

const preferenceBody = z.object({ value: z.json() });

export type LibraryScreenOptions = {
  address?: string;
  publication?: PagePublicationAnswer;
  hiddenColumns?: string[];
  preferences?: Map<string, unknown>;
  client?: QueryClient;
};

function listAt(
  server: LibraryServer,
  search: string,
  hiddenColumns: readonly string[],
) {
  const params = new URLSearchParams(search);
  const folder = params.get("folder");
  const text = params.get("search")?.toLowerCase() ?? "";
  const everywhere = params.get("searchScope") === "all" && text !== "";
  const known = server.folders.some(({ id }) => id === folder);
  const limit = Number(params.get("limit") ?? 10);
  const page = Number(params.get("page") ?? 1);
  const groupBy = params.get("groupBy") ?? "";
  const filtered = [...params.keys()].some((key) => key.startsWith("where"));

  const isShown = (candidate: LibraryPage) =>
    !filtered &&
    candidate.title.toLowerCase().includes(text) &&
    (everywhere ||
      (folder === "unfiled"
        ? candidate.folder === null
        : !known || candidate.folder === folder));

  const matching = server.pages.filter(isShown);

  const documentOf = ({ id, title, slug, family, parentPage }: LibraryPage) => {
    const doc = {
      id,
      title,
      slug,
      parentPage,
      updatedAt: "2026-12-01T10:00:00.000Z",
    };

    return hiddenColumns.includes("family") ? doc : { ...doc, family };
  };

  const listed = (
    docs: LibraryPage[],
    totalDocs: number,
    totalPages: number,
  ) => ({
    docs: docs.map(documentOf),
    totalDocs,
    totalPages,
    limit,
    page,
    pagingCounter: 1,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
    nextPage: null,
    prevPage: null,
  });

  const query: ListQuery = {
    limit,
    page,
    sort: params.get("sort") ?? "-updatedAt",
  };

  if (text) {
    query.search = params.get("search") ?? "";
  }

  if (filtered) {
    query.where = { or: [{ and: [{ title: { equals: "none" } }] }] };
  }

  if (groupBy) {
    query.groupBy = groupBy;
  }

  if (groupBy) {
    const groups = Object.entries(FAMILIES).flatMap(([value, heading]) => {
      const docs = matching.filter(({ family }) => family === value);

      return docs.length === 0
        ? []
        : [{ value, heading, data: listed(docs, docs.length, 1) }];
    });

    return {
      params,
      query,
      groupedData: groups,
      data: { ...listed([], matching.length, 1), docs: groups.map(() => ({})) },
    };
  }

  return {
    params,
    query,
    groupedData: undefined,
    data: listed(
      matching.slice((page - 1) * limit, page * limit),
      matching.length,
      Math.max(1, Math.ceil(matching.length / limit)),
    ),
  };
}

function PayloadRouter({ children }: React.PropsWithChildren) {
  const router = use(AppRouterContext);
  const searchParams = use(SearchParamsContext);

  if (!router || !searchParams) {
    throw new Error("The list needs its router.");
  }

  return (
    <RouterAdapterContext
      value={{
        Link: NextLink,
        pathname: PATH,
        searchParams,
        params: {},
        router: {
          back: () => router.back(),
          push: (path) => router.push(path),
          refresh: () => router.refresh(),
          replace: (path) => router.replace(path),
        },
      }}
    >
      {children}
    </RouterAdapterContext>
  );
}

export function openLibrary(
  server: LibraryServer,
  options: LibraryScreenOptions = {},
) {
  const hiddenColumns = options.hiddenColumns ?? [];
  const preferences = options.preferences ?? new Map<string, unknown>();

  const client =
    options.client ??
    new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
    });

  const listeners = new Set<() => void>();
  const visited = [options.address ?? ""];
  let view = listAt(server, options.address ?? "", hiddenColumns);
  let waiting: (() => void)[] | null = null;

  const show = (search: string) => {
    window.history.replaceState(null, "", `${PATH}${search}`);
    view = listAt(server, search, hiddenColumns);

    for (const listener of listeners) {
      listener();
    }
  };

  const arrive = (run: () => void) => {
    if (waiting) {
      waiting.push(run);
    } else {
      run();
    }
  };

  const searchOf = (href: string) =>
    new URL(href, `http://localhost${PATH}`).search;

  const router = {
    back: () => {
      visited.pop();
      show(visited.at(-1) ?? "");
    },
    forward: vi.fn(),
    prefetch: vi.fn(),
    refresh: () => arrive(() => show(window.location.search)),
    push: (href: string) =>
      arrive(() => {
        visited.splice(-1, 1, window.location.search, searchOf(href));
        show(searchOf(href));
      }),
    replace: (href: string) =>
      arrive(() => {
        visited.splice(-1, 1, searchOf(href));
        show(searchOf(href));
      }),
    bfcacheId: "library",
  };

  const answer = async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://localhost");
    const [, preference] = url.pathname.split("/payload-preferences/");

    if (url.pathname.endsWith("/web-studio/folders")) {
      return await server.respond(url, init);
    }

    if (url.pathname.endsWith("/web-studio/sites")) {
      return Response.json({ sites: server.sites });
    }

    if (url.pathname.endsWith("/pages")) {
      const site = url.searchParams.get("where[site][equals]");

      return Response.json({
        docs: server.pages
          .filter((page) => page.site === site)
          .map(({ id, title, slug, family, parentPage }) => ({
            id,
            parentPage,
            title,
            slug,
            family,
            site,
            updatedAt: "2026-12-01T10:00:00.000Z",
          })),
        hasNextPage: false,
      });
    }

    if (url.pathname.endsWith("/page-orders")) {
      return Response.json({ docs: [], hasNextPage: false, nextPage: null });
    }

    if (url.pathname.endsWith("/web-studio/page-publication")) {
      return Response.json(
        options.publication ?? { states: {}, visibility: {} },
      );
    }

    if (url.pathname.endsWith("/users/me")) {
      return Response.json({ user });
    }

    if (preference !== undefined && init?.method?.toLowerCase() === "post") {
      const sent = z.string().parse(init.body);
      preferences.set(preference, preferenceBody.parse(JSON.parse(sent)).value);

      return Response.json({ message: "Updated successfully." });
    }

    if (preference !== undefined) {
      return preferences.has(preference)
        ? Response.json({ value: preferences.get(preference) })
        : Response.json({ message: "Not found" }, { status: 404 });
    }

    throw new Error(`Unexpected request: ${url.pathname}`);
  };

  vi.stubGlobal("fetch", vi.fn(answer));
  window.history.replaceState(null, "", `${PATH}${options.address ?? ""}`);
  onTestFinished(() => {
    client.clear();
  });

  function Library() {
    const { params, query, data, groupedData } = useSyncExternalStore(
      (listener) => {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
      () => view,
      () => view,
    );

    return (
      <QueryClientProvider client={client}>
        <AppRouterContext value={router}>
          <PathnameContext value={PATH}>
            <SearchParamsContext value={params}>
              <RootProviders
                data={{
                  clientConfig,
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
                RouterAdapter={PayloadRouter}
                serverFunction={async () =>
                  await Promise.resolve({ items: [] })
                }
              >
                <ListQueryProvider
                  collectionSlug="pages"
                  data={data}
                  modifySearchParams
                  query={query}
                >
                  <PagesNativeListView
                    columnState={FIELDS.map((field) => ({
                      accessor: field.name,
                      active: !hiddenColumns.includes(field.name),
                      field,
                      Heading: field.label,
                      renderedCells: [],
                    }))}
                    enableRowSelections
                    groupedData={groupedData}
                    hasCreatePermission
                    hasDeletePermission
                    newDocumentURL={`${PATH}/create`}
                    viewType="list"
                  />
                </ListQueryProvider>
              </RootProviders>
            </SearchParamsContext>
          </PathnameContext>
        </AppRouterContext>
      </QueryClientProvider>
    );
  }

  render(<Library />);

  return {
    client,
    preferences,
    address: () => window.location.search,
    go: (search: string) => act(() => router.push(`${PATH}${search}`)),
    back: () => act(() => router.back()),
    holdNavigation: () => {
      waiting = [];

      return () =>
        act(() => {
          const runs = waiting ?? [];
          waiting = null;

          for (const run of runs) {
            run();
          }
        });
    },
  };
}

export function stubBrowser({ phone = false } = {}) {
  vi.stubGlobal("innerWidth", phone ? 390 : 1280);
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: phone && media.includes("max-width"),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn<() => void>(),
  });
}

export const rowOf = (title: string) => {
  const row = screen.getByRole("link", { name: title }).closest("tr");

  if (!row) {
    throw new Error(`${title} is not in the table.`);
  }

  return within(row);
};

export const folderColumn = () =>
  within(screen.getByRole("complementary", { name: "Folders" }));

export const folderButton = (name: string) =>
  folderColumn().getByRole("button", { name });

export const shownFolders = () =>
  folderColumn()
    .getAllByRole("button", { name: /^Folder actions for / })
    .map((button) =>
      button.getAttribute("aria-label")?.replace("Folder actions for ", ""),
    );

export const resultLine = () => {
  const line = document.querySelector<HTMLElement>(
    "[data-folder-status-region]",
  );

  if (!line) {
    throw new Error("The list has no result line.");
  }

  return line;
};

export async function chooseFromMenu(menu: string, entry: string) {
  const trigger = await screen.findByRole("button", { name: menu });
  trigger.focus();
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("menuitem", { name: entry }));
}

export const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
