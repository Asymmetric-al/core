// @vitest-environment jsdom

import {
  act,
  configure,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import NextLink from "next/link";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  test,
  vi,
} from "vitest";

import { RouterAdapterContext } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import { createPayloadRequest } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { isPlainObject } from "../../../../apps/admin/lib/value-guards";
import { EDITING_PATH } from "../../../../apps/admin/src/cms/editor-calls";
import { createMenuPlacementsEndpoint } from "../../../../apps/admin/src/cms/menu-placements-endpoint";
import {
  createLink,
  fieldsWithRows,
} from "../../../../apps/admin/src/cms-ui/web-studio/navigation/document/menu-editor";
import { NavigationItemsField } from "../../../../apps/admin/src/cms-ui/web-studio/navigation/document/NavigationItemsField";
import { fakePayload } from "./web-studio-dashboard-payload";
import { startEditingServer } from "./web-studio-editing-server";
import {
  closeStudio,
  connectStudio,
  DOC,
  failed,
  formStateServer,
  openStudioEditor,
  OPENED,
  pass,
  payloadForm,
  PERSON,
  router,
  TENANT,
} from "./web-studio-payload-editor";

import type { MenuRow } from "../../../../apps/admin/src/cms-ui/web-studio/navigation/document/menu-editor";

configure({ defaultIgnore: "script, style, [data-ui-sdk-announcer]" });

const SITE = "33333333-3333-4333-8333-333333333333";
const PAGE = "55555555-5555-4555-8555-555555555555";
const COLLEAGUE = "00000000-0000-4000-8000-0000000000c2";
const TYPED = "https://hope.example/about/team";

const editorUser = {
  id: PERSON,
  collection: "principal-links",
  tenantId: TENANT,
  siteId: SITE,
  assignmentId: "assignment",
  staffRole: "development",
};

const page = {
  id: PAGE,
  tenant: TENANT,
  site: SITE,
  title: "Team",
  slug: "team",
  parentPage: null,
  family: "standard",
  updatedAt: OPENED,
};

const guide = {
  ...page,
  id: "66666666-6666-4666-8666-666666666666",
  title: "Guide",
  slug: "guide",
};

type Server = {
  pages: (typeof page)[];
  listed: Promise<undefined> | null;
  listStatus: number;
  lists: number;
  withdrawn: boolean;
  home: boolean;
  liveHome: boolean;
  status: number;
  updatedAt: string;
  rows: MenuRow[];
  addresses: ReadonlySet<string> | null;
};

const working: Server = {
  pages: [page],
  listed: null,
  listStatus: 200,
  lists: 0,
  withdrawn: false,
  home: false,
  liveHome: false,
  status: 200,
  updatedAt: OPENED,
  rows: [],
  addresses: new Set(),
};

const server = { ...working };
const { payload } = await fakePayload();

const placements = createMenuPlacementsEndpoint({
  hosts: async () => new Set<string>(),
  head: async () =>
    server.withdrawn
      ? {
          status: "withdrawn",
          path: null,
          withdrawal_cause: "worker_restriction",
        }
      : {
          status: "live",
          path: server.home ? "/" : "/team",
          withdrawal_cause: null,
        },
  live: async () =>
    server.liveHome
      ? [
          {
            menuId: DOC,
            places: [{ group: null, label: "Welcome", home: true }],
          },
        ]
      : [],
  typed: async () => server.addresses,
  find: async (_req, { collection }) =>
    collection === "pages"
      ? [page]
      : [
          {
            id: DOC,
            tenant: TENANT,
            site: SITE,
            label: "Header",
            purpose: "primary",
            updatedAt: server.updatedAt,
            items: server.rows,
          },
        ],
});

let network: ReturnType<typeof connectStudio>;

beforeEach(() => {
  Object.assign(server, working);
  network = connectStudio();
  const studio = window.fetch;

  window.fetch = async (input, init) => {
    const url = new URL(
      input instanceof Request ? input.url : input,
      window.location.href,
    );

    const { pathname } = url;

    if (pathname.endsWith("/web-studio/menu-placements")) {
      return server.status === 200
        ? await placements.handler(
            await createPayloadRequest({
              payload,
              user: editorUser,
              req: new Request(url),
            }),
          )
        : new Response(null, { status: server.status });
    }

    if (pathname.endsWith("/web-studio/page-publication")) {
      return Response.json({
        states: {
          [PAGE]: server.withdrawn ? "withdrawn_automatically" : "public",
        },
        paths: { [PAGE]: server.home ? "/" : "/team" },
        visibility: { [PAGE]: "shown" },
      });
    }

    if (pathname.endsWith("/api/pages")) {
      server.lists += 1;
      const { pages: docs, listStatus: status } = server;
      await server.listed;

      return Response.json({ docs, hasNextPage: false }, { status });
    }

    return await studio(input, init);
  };
});

afterEach(closeStudio);

const link = (
  id: string,
  label: string,
  target: Partial<ReturnType<typeof createLink>> = {},
) => ({
  ...createLink(id),
  label,
  sitePath: "/privacy",
  ...target,
});

async function openMenu(search: string, rows: MenuRow[]) {
  server.rows = rows;

  const value = (text: string) => ({
    initialValue: text,
    passesCondition: true,
    valid: true,
    value: text,
  });

  const fields = {
    site: value(SITE),
    purpose: value("primary"),
    label: {
      ...value("Header"),
      customComponents: {
        Field: (
          <SearchParamsContext value={new URLSearchParams(search)}>
            <RouterAdapterContext
              value={{
                Link: NextLink,
                pathname: "/web-studio/collections/navigation",
                params: {},
                searchParams: new URLSearchParams(search),
                router,
              }}
            >
              <NavigationItemsField readOnly={false} />
            </RouterAdapterContext>
          </SearchParamsContext>
        ),
      },
    },
  };

  const editor = await openStudioEditor({
    collection: "navigation",
    fields: fieldsWithRows(fields, rows),
    search,
  });

  await pass(500);

  return editor;
}

const labels = () =>
  within(screen.getByRole("group", { name: "Menu items" }))
    .queryAllByRole<HTMLInputElement>("textbox", { name: "Label" })
    .map((input) => input.value);

const wayBack = () =>
  screen.queryByRole<HTMLAnchorElement>("link", { name: /^Back to/ });

test.each(["draft", "live"])(
  "explains the %s Home link on the page currently at /",
  async (where) => {
    server.home = true;
    server.liveHome = where === "live";
    server.rows = [
      where === "draft"
        ? link("a", "Welcome", { sitePath: "/" })
        : link("b", "Privacy"),
    ];
    await openStudioEditor({ id: PAGE });

    const card = screen.getByRole("region", {
      name: "Where visitors find this page",
    });

    expect(card.textContent).toContain(
      "The Home link in this menu opens this page.",
    );
    expect(card.textContent).not.toContain("No link to this page was found");
    expect(
      within(card).getByText(
        where === "draft" ? "Show in the menu" : "Add to a menu",
      ),
    ).toBeTruthy();
    expect(within(card).getByText("Welcome")).toBeTruthy();
  },
);

test("reports an incomplete draft check for a typed link after an automatic withdrawal", async () => {
  server.withdrawn = true;
  server.rows = [link("a", "Team visit", { href: TYPED, sitePath: null })];
  await openStudioEditor({ id: PAGE });

  const card = screen.getByRole("region", {
    name: "Where visitors find this page",
  });

  expect(card.textContent).toContain(
    "We couldn’t check every link in the draft.",
  );
  expect(card.textContent).not.toMatch(
    /No link to this page was found|Check again|Add to a menu/,
  );
});

test("shows the label for a typed link with a query on the page card", async () => {
  const href = `${TYPED}?from=River%20Sparrow`;
  server.addresses = new Set([href]);
  server.rows = [
    link("a", "Team visit", {
      href,
      sitePath: null,
    }),
  ];
  await openStudioEditor({ id: PAGE });

  const card = screen.getByRole("region", {
    name: "Where visitors find this page",
  });

  expect(within(card).getByText("Team visit")).toBeTruthy();
  expect(within(card).getByText("Show in the menu")).toBeTruthy();
  expect(card.textContent).not.toMatch(/River|Sparrow/);
});

describe("arriving in the menu editor from a page", () => {
  it("prepares the link with the page’s title, puts the cursor in its label and offers the way back", async () => {
    await openMenu(`addPage=${PAGE}`, [link("a", "Privacy")]);

    expect(labels()).toEqual(["Privacy", "Team"]);
    expect(document.activeElement).toBe(
      screen.getAllByRole("textbox", { name: "Label" }).at(-1),
    );
    expect(
      screen.getByText(
        "Page added to this draft. Save the menu to keep the link.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Team · /team")).toBeTruthy();
    expect(wayBack()?.textContent).toBe("Back to “Team”");
    expect(wayBack()?.getAttribute("href")).toBe(
      `/web-studio/collections/pages/${PAGE}?fromMenu=${DOC}`,
    );
    expect(network.saves).toEqual([]);
  });

  it("keeps the way back after the menu is saved, and no longer asks to save it", async () => {
    await openMenu(`addPage=${PAGE}`, [link("a", "Privacy")]);
    await act(async () => {
      await payloadForm().submit();
    });
    await pass(1000);
    expect(network.saves).toHaveLength(1);
    expect(wayBack()?.textContent).toBe("Back to “Team”");
    expect(screen.queryByText(/Save the menu to keep the link/)).toBeNull();
  });

  it("no longer asks to save the link once somebody removed it again", async () => {
    await openMenu(`addPage=${PAGE}`, [link("a", "Privacy")]);
    fireEvent.click(screen.getByRole("button", { name: "Remove Team" }));
    await pass(100);
    expect(labels()).toEqual(["Privacy"]);
    expect(screen.queryByText(/Save the menu to keep the link/)).toBeNull();
  });

  it("takes the request out of the address that Next remembers, so a refresh can’t bring it back", async () => {
    const replaceState = window.history.replaceState.bind(window.history);
    const nextRouter = { search: "" };

    const patched = vi
      .spyOn(window.history, "replaceState")
      .mockImplementation((state: unknown, unused, url) => {
        const own = isPlainObject(state) ? state : {};

        if (!("__NA" in own)) {
          nextRouter.search = new URL(
            url ?? window.location.href,
            window.location.href,
          ).search;
        }

        replaceState({ ...own, __NA: true }, unused, url);
      });

    onTestFinished(() => patched.mockRestore());
    await openMenu(`addPage=${PAGE}`, [link("a", "Privacy")]);
    expect(labels()).toEqual(["Privacy", "Team"]);
    expect(window.location.search).toBe("");
    expect(nextRouter.search).toBe("");
  });

  it("keeps the request in the address when the menu changed, so the reload that it asks for adds the page", async () => {
    server.updatedAt = "2026-12-29T10:00:00.000Z";
    await openMenu(`addPage=${PAGE}`, [link("a", "Privacy")]);
    expect(screen.getByText(/This menu changed/)).toBeTruthy();
    expect(window.location.search).toBe(`?addPage=${PAGE}`);
  });

  it("says why nothing was added while a colleague edits the menu, and adds the page once the menu is free", async () => {
    const editing = startEditingServer({
      id: PERSON,
      email: "editor@example.org",
    });

    const colleague = editing.somebody(
      { id: COLLEAGUE, email: "river@example.org" },
      "navigation",
      DOC,
    );

    formStateServer.editing = editing;
    editing.store("navigation", DOC, {}, OPENED);
    colleague.types();
    editing.meet("GET", EDITING_PATH, async (serve) => {
      await new Promise((resolve) => {
        setTimeout(resolve, 2000);
      });

      return serve();
    });
    await openMenu(`addPage=${PAGE}`, [link("a", "Privacy")]);
    await pass(2000);

    expect(labels()).toEqual(["Privacy"]);
    expect(
      screen.getByText(
        "Somebody else is editing this menu, so this page isn’t in it yet.",
      ),
    ).toBeTruthy();
    expect(window.location.search).toBe(`?addPage=${PAGE}`);

    colleague.leaves();
    await pass(31_000);
    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));
    await pass(500);
    expect(labels()).toEqual(["Privacy", "Team"]);
    expect(screen.queryByText(/Somebody else is editing/)).toBeNull();
  });

  it("puts focus on the label that took the page’s title", async () => {
    await openMenu("", [
      link("a", "Our people", { page: PAGE, sitePath: null }),
    ]);
    fireEvent.click(
      screen.getByRole("button", { name: "Use the page’s title" }),
    );
    await pass(100);
    expect(labels()).toEqual(["Team"]);
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Label" }),
    );
  });

  it("finds a link inside a group and adds nothing", async () => {
    await openMenu(`showPage=${PAGE}`, [
      link("a", "Privacy"),
      {
        kind: "group",
        id: "g",
        label: "About",
        links: [link("b", "Our people", { page: PAGE, sitePath: null })],
      },
    ]);
    expect(labels()).toEqual(["Privacy", "About", "Our people"]);
    expect(document.activeElement).toBe(
      screen.getAllByRole("textbox", { name: "Label" }).at(-1),
    );
    expect(wayBack()).toBeTruthy();
  });

  it.each([
    ["the link that was chosen on the page’s card", "showPage", "b", 2],
    ["another link once the chosen one is gone", "showPage", "gone", 0],
    ["the link that is there instead of adding one", "addPage", null, 0],
  ])(
    "finds %s, also when its web address was typed",
    async (_case, request, chosen, index) => {
      server.addresses = new Set([TYPED]);

      const rows = [
        link("a", "Meet us", { href: TYPED, sitePath: null }),
        link("b", "Our people", { href: TYPED, sitePath: null }),
      ] as const;

      await openMenu(
        `${request}=${PAGE}${chosen ? `&showLink=${chosen}` : ""}`,
        [rows[0], { kind: "group", id: "g", label: "About", links: [rows[1]] }],
      );
      expect(labels()).toEqual(["Meet us", "About", "Our people"]);
      expect(document.activeElement).toBe(
        screen.getAllByRole("textbox", { name: "Label" }).at(index),
      );
      expect(wayBack()).toBeTruthy();
      expect(window.location.search).toBe("");
      expect(payloadForm().modified).toBe(false);
    },
  );

  it.each([
    [
      "is full",
      `addPage=${PAGE}`,
      {},
      Array.from({ length: 6 }, (_, index) => link(`${index}`, `L${index}`)),
      "This menu is full. Make room for a link before adding this page.",
    ],
    [
      "was saved by somebody else",
      `addPage=${PAGE}`,
      { updatedAt: "2026-12-29T10:00:00.000Z" },
      [link("a", "Privacy")],
      "This menu changed. Reload before adding the page.",
    ],
    [
      "no longer holds the page",
      `showPage=${PAGE}&showLink=b`,
      {},
      [link("a", "Privacy")],
      "This page is no longer in the open draft. Check the menu before adding it.",
    ],
    [
      "has a new destination for that link",
      `showPage=${PAGE}&showLink=b`,
      {},
      [link("b", "Our people", { href: TYPED, sitePath: null })],
      "This page is no longer in the open draft. Check the menu before adding it.",
    ],
    [
      "may have the link behind an address that couldn’t be checked",
      `showPage=${PAGE}&showLink=b`,
      { addresses: null },
      [link("b", "Our people", { href: TYPED, sitePath: null })],
      "We couldn’t check this page and menu. Return to the page and try again.",
    ],
    [
      "may already have the page behind an address that couldn’t be checked",
      `addPage=${PAGE}`,
      { addresses: null },
      [link("b", "Our people", { href: TYPED, sitePath: null })],
      "We couldn’t check this page and menu. Return to the page and try again.",
    ],
    [
      "couldn’t be checked",
      `addPage=${PAGE}`,
      { status: 500 },
      [link("a", "Privacy")],
      "We couldn’t check this page and menu. Return to the page and try again.",
    ],
  ])(
    "adds nothing when the menu %s, says why and puts focus on the way back",
    async (_case, search, change, rows, reason) => {
      Object.assign(server, change);
      await openMenu(search, rows);

      expect(labels()).toEqual(rows.map(({ label }) => label));
      expect(payloadForm().modified).toBe(false);
      const back = wayBack();
      expect(back).toBeTruthy();
      expect(document.activeElement).toBe(back);
      expect(
        document.querySelector(
          `#${CSS.escape(back?.getAttribute("aria-describedby") ?? "none")}`,
        )?.textContent,
      ).toBe(reason);
      expect(back?.getAttribute("href")).toBe(
        `/web-studio/collections/pages/${PAGE}?fromMenu=${DOC}`,
      );
    },
  );

  it("leaves focus alone when somebody already started to edit before the check ended", async () => {
    server.updatedAt = "2026-12-29T10:00:00.000Z";
    const gate = Promise.withResolvers<null>();
    const answer = window.fetch;

    window.fetch = async (input, init) => {
      const response = await answer(input, init);
      await gate.promise;

      return response;
    };

    await openMenu(`addPage=${PAGE}`, [link("a", "Privacy")]);
    const [field] = screen.getAllByRole("textbox", { name: "Label" });
    field?.focus();
    gate.resolve(null);
    await pass(500);
    expect(screen.getByText(/This menu changed/)).toBeTruthy();
    expect(document.activeElement).toBe(field);
  });

  it("offers no way back in a menu opened on its own", async () => {
    await openMenu("", [link("a", "Privacy")]);
    expect(labels()).toEqual(["Privacy"]);
    expect(wayBack()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add link" }));
    await pass(100);
    expect(labels()).toEqual(["Privacy", ""]);
  });
});

const UNAVAILABLE = /This page is unavailable on this website/;

const UNCHECKED = /We couldn’t check whether this page is still there/;

const linksSaying = (words: RegExp) =>
  screen
    .getAllByRole("group", { name: /^Link/ })
    .filter((item) => within(item).queryByText(words))
    .map((item) => item.getAttribute("aria-label"));

const marked = () => linksSaying(UNAVAILABLE);

const row = (name: RegExp) => within(screen.getByRole("group", { name }));

const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

const target = (id: string) => ({ page: id, sitePath: null });

async function renameGuideAndSave(label: string) {
  fireEvent.change(row(/^Link 2/).getByRole("textbox", { name: "Label" }), {
    target: { value: label },
  });
  await pass(100);
  press("Save");
  await pass(500);
}

async function saveWithRefusal(path: string) {
  network.answers.push(
    failed(400, {
      errors: [
        {
          message: "The following field is invalid: Page",
          data: {
            errors: [{ path, message: "This reference is not allowed." }],
          },
        },
      ],
    }),
  );

  await renameGuideAndSave("Our guide");
}

test.each([
  ["a link", "items.0.page"],
  ["a link in a group", "items.2.links.0.page"],
])(
  "marks every link to the page that is gone once the server refuses %s",
  async (_, path) => {
    server.pages = [page, guide];
    await openMenu("", [
      link("a", "Team", target(PAGE)),
      link("b", "Guide", target(guide.id)),
      {
        kind: "group",
        id: "g",
        label: "About",
        links: [link("c", "Our team", target(PAGE))],
      },
    ]);

    expect(marked()).toEqual([]);
    server.pages = [guide];
    await saveWithRefusal(path);

    expect(marked()).toEqual(["Link 1 — Team", "Link 1 — Our team"]);
    expect(
      row(/— Team$/)
        .getByRole("button", { name: "Change page" })
        .getAttribute("aria-describedby"),
    ).toBe(row(/— Team$/).getByText(UNAVAILABLE).id);

    press("Move Team down");
    await pass(100);
    expect(marked()).toContain("Link 2 — Team");
    expect(marked()).not.toContain("Link 1 — Our guide");

    press("Remove Team");
    await pass(100);
    press("Undo removal");
    await pass(100);
    expect(marked()).toContain("Link 2 — Team");

    press("Save");
    await pass(500);
    expect(network.saves).toHaveLength(2);
    expect(marked()).toContain("Link 2 — Team");
  },
);

test("marks a page that went away while the first list of pages was on its way", async () => {
  const first = Promise.withResolvers<undefined>();
  server.pages = [page, guide];
  server.listed = first.promise;
  await openMenu("", [
    link("a", "Team", target(PAGE)),
    link("b", "Guide", target(guide.id)),
  ]);

  server.pages = [guide];
  await saveWithRefusal("items.0.page");
  expect(network.saves).toHaveLength(1);
  expect(marked()).toEqual([]);

  first.resolve(undefined);
  await pass(500);
  expect(marked()).toEqual(["Link 1 — Team"]);
});

test("says at each page link that it couldn’t be checked when the list after a refusal fails", async () => {
  server.pages = [page, guide];
  await openMenu("", [
    link("a", "Team", target(PAGE)),
    link("b", "Guide", target(guide.id)),
    link("c", "Home", { page: null, sitePath: "/" }),
  ]);

  server.pages = [guide];
  server.listStatus = 503;
  await saveWithRefusal("items.0.page");
  expect(server.lists).toBe(2);
  expect(marked()).toEqual([]);
  expect(linksSaying(UNCHECKED)).toEqual([
    "Link 1 — Team",
    "Link 2 — Our guide",
  ]);

  const team = row(/— Team$/);
  expect(team.getByText("Team · /team")).toBeTruthy();
  const change = team.getByRole("button", { name: "Change page" });
  expect(change.getAttribute("aria-describedby")).toBe(
    team.getByText(UNCHECKED).id,
  );

  const retry = Promise.withResolvers<undefined>();
  server.listed = retry.promise;
  server.listStatus = 200;
  fireEvent.click(change);
  await pass(500);
  expect(server.lists).toBe(3);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await pass(500);
  expect(linksSaying(UNCHECKED)).toEqual([
    "Link 1 — Team",
    "Link 2 — Our guide",
  ]);

  retry.resolve(undefined);
  await pass(500);
  expect(linksSaying(UNCHECKED)).toEqual([]);
  expect(marked()).toEqual(["Link 1 — Team"]);

  await saveWithRefusal("items.0.page");
  expect(network.saves).toHaveLength(2);
  expect(server.lists).toBe(4);
  server.listStatus = 503;
  fireEvent.click(
    row(/— Our guide$/).getByRole("button", { name: "Change page" }),
  );
  await pass(500);
  expect(server.lists).toBe(5);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await pass(500);
  expect(linksSaying(UNCHECKED)).toEqual([]);
  expect(marked()).toEqual(["Link 1 — Team"]);
});

test("stops asking for the check once a later save is accepted", async () => {
  server.pages = [page, guide];
  await openMenu("", [
    link("a", "Team", target(PAGE)),
    link("b", "Guide", target(guide.id)),
  ]);

  server.listStatus = 503;
  await saveWithRefusal("items.0.page");
  expect(linksSaying(UNCHECKED)).toEqual([
    "Link 1 — Team",
    "Link 2 — Our guide",
  ]);

  await renameGuideAndSave("The guide");
  expect(network.saves).toHaveLength(2);
  expect(linksSaying(UNCHECKED)).toEqual([]);
});

test("takes the mark away when the page is back and the next save is accepted", async () => {
  server.pages = [page, guide];
  await openMenu("", [
    link("a", "Team", target(PAGE)),
    link("b", "Guide", target(guide.id)),
  ]);

  server.pages = [guide];
  await saveWithRefusal("items.0.page");
  expect(marked()).toEqual(["Link 1 — Team"]);

  server.pages = [page, guide];
  press("Save");
  await pass(500);
  expect(network.saves).toHaveLength(2);
  expect(marked()).toEqual([]);
});

test("leaves a link unmarked when a list from before an accepted save arrives after it", async () => {
  const first = Promise.withResolvers<undefined>();
  const second = Promise.withResolvers<undefined>();
  server.pages = [page, guide];
  server.listed = first.promise;
  await openMenu("", [
    link("a", "Team", target(PAGE)),
    link("b", "Guide", target(guide.id)),
  ]);

  server.pages = [guide];
  await saveWithRefusal("items.0.page");

  server.listed = second.promise;
  first.resolve(undefined);
  await pass(500);
  expect(server.lists).toBe(2);
  expect(marked()).toEqual([]);

  server.pages = [page, guide];
  server.listed = null;
  press("Save");
  await pass(500);
  expect(network.saves).toHaveLength(2);

  second.resolve(undefined);
  await pass(500);
  expect(marked()).toEqual([]);
});

async function saveDuringFirstList(pages: Server["pages"], names: string[]) {
  const first = Promise.withResolvers<undefined>();
  server.pages = pages;
  server.listed = first.promise;
  await openMenu("", [
    link("a", "Team", target(PAGE)),
    link("b", "Guide", target(guide.id)),
  ]);

  for (const name of names) {
    await renameGuideAndSave(name);
  }

  expect(network.saves).toHaveLength(names.length);
  expect(server.lists).toBe(1);
  server.pages = [page, guide];
  server.listed = null;

  return first;
}

test("keeps loading instead of calling a page gone until a list from after the accepted save arrives", async () => {
  const first = await saveDuringFirstList([guide], ["Our guide"]);
  const second = Promise.withResolvers<undefined>();
  server.listed = second.promise;
  first.resolve(undefined);
  await pass(500);
  expect(server.lists).toBe(2);
  expect(marked()).toEqual([]);
  expect(row(/— Team$/).getByText(/^Loading the page/)).toBeTruthy();

  second.resolve(undefined);
  await pass(500);
  expect(row(/— Team$/).getByText("Team · /team")).toBeTruthy();
  expect(row(/— Team$/).queryByText(/^Loading the page/)).toBeNull();
});

test("says that a list failed instead of calling a page gone when none from after the accepted save arrives", async () => {
  const first = await saveDuringFirstList([guide], ["Our guide"]);
  server.listStatus = 503;
  first.resolve(undefined);
  await pass(500);
  expect(server.lists).toBe(2);
  expect(marked()).toEqual([]);
  expect(
    row(/— Team$/).getByText(/^We couldn’t load the page’s title and address/),
  ).toBeTruthy();

  server.listStatus = 200;
  await renameGuideAndSave("The guide");
  expect(server.lists).toBe(3);
  expect(row(/— Team$/).getByText("Team · /team")).toBeTruthy();
});

test.each([
  ["once more when it lacks a linked page", [guide], 2],
  ["only then when it has every linked page", [page, guide], 1],
])(
  "ten saves during the first list read the pages %s",
  async (_, pages, lists) => {
    const first = await saveDuringFirstList(
      pages,
      Array.from({ length: 10 }, (_item, index) => `Guide ${index + 1}`),
    );

    first.resolve(undefined);
    await pass(500);
    expect(server.lists).toBe(lists);
    expect(row(/— Team$/).getByText("Team · /team")).toBeTruthy();
  },
);

test("asks for no more pages once the editor is closed", async () => {
  const first = Promise.withResolvers<undefined>();
  server.pages = [page, guide];
  server.listed = first.promise;

  const editor = await openMenu("", [
    link("a", "Team", target(PAGE)),
    link("b", "Guide", target(guide.id)),
  ]);

  await saveWithRefusal("items.0.page");
  expect(server.lists).toBe(1);

  await editor.leaveForGood();
  first.resolve(undefined);
  await pass(500);
  expect(server.lists).toBe(1);
});
