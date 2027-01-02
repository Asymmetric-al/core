// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { ConfigProvider } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { createClientConfig } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { createLink } from "../../../../apps/admin/src/cms-ui/web-studio/navigation/document/menu-editor";
import { MenuDestination } from "../../../../apps/admin/src/cms-ui/web-studio/navigation/document/MenuDestination";
import { useMenuPages } from "../../../../apps/admin/src/cms-ui/web-studio/navigation/document/use-menu-pages";
import { fetchSitePages } from "../../../../apps/admin/src/cms-ui/web-studio/pages/shared/use-site-pages";
import { dashboardRequest } from "./web-studio-dashboard-payload";

import type { PagePublication } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/list-workspace/page-publication";
import type { MenuLink } from "../../../../apps/admin/src/cms-ui/web-studio/navigation/document/menu-editor";

const SITE = "33333333-3333-4333-8333-333333333333";
const OTHER_SITE = "44444444-4444-4444-8444-444444444444";

const key = (digit: number) => `${digit}0000000-0000-4000-8000-000000000000`;

const doc = (
  digit: number,
  title: string,
  slug: string,
  parentPage: string | null = null,
) => ({
  id: key(digit),
  site: SITE,
  title,
  slug,
  parentPage,
  family: "standard",
  updatedAt: "2026-12-29T10:00:00.000Z",
});

const PAGES = [
  doc(1, "Kenya", "kenya"),
  doc(2, "Brazil", "brazil"),
  doc(3, "Team", "team", key(1)),
  doc(4, "Team", "team", key(2)),
  doc(5, "Orphan", "orphan", key(9)),
];

type Server = { docs: unknown; status: number };

const server: Server = { docs: PAGES, status: 200 };
const { payload, i18n } = await dashboardRequest();

const config = createClientConfig({
  config: payload.config,
  i18n,
  importMap: {},
  user: true,
});

beforeEach(() => {
  server.docs = PAGES;
  server.status = 200;
  vi.stubGlobal("fetch", async () =>
    Response.json(
      { docs: server.docs, hasNextPage: false, nextPage: null },
      { status: server.status },
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const READY: PagePublication = {
  status: "ready",
  states: Object.fromEntries(PAGES.map(({ id }) => [id, "public"])),
  visibility: Object.fromEntries(PAGES.map(({ id }) => [id, "shown"])),
  paths: {},
};

function Destination({
  first,
  publication,
  disabled,
}: {
  first: MenuLink;
  publication: PagePublication;
  disabled: boolean;
}) {
  const [link, setLink] = useState(first);

  const pages = useMenuPages(SITE, link.page ? [link.page] : [], {
    savedAt: null,
    refusedPage: undefined,
  });

  return (
    <>
      <output aria-label="Label">{link.label}</output>
      <MenuDestination
        link={link}
        site={SITE}
        pages={pages}
        publication={publication}
        disabled={disabled}
        change={setLink}
      />
    </>
  );
}

function openLink(
  first: MenuLink,
  publication: PagePublication = READY,
  disabled = false,
) {
  return render(
    <ConfigProvider config={{ ...config, serverURL: "" }}>
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <Destination
          first={first}
          publication={publication}
          disabled={disabled}
        />
      </QueryClientProvider>
    </ConfigProvider>,
  );
}

const linkTo = (digit: number, label: string) => ({
  ...createLink("row"),
  label,
  page: key(digit),
});

const label = () => screen.getByRole("status", { name: "Label" }).textContent;

async function choose() {
  fireEvent.click(
    screen.getByRole("button", { name: /^(Choose a|Change) page$/ }),
  );

  return within(await screen.findByRole("dialog", { name: "Choose a page" }));
}

describe("choosing the page a menu link opens", () => {
  it("lists pages by title with their full nested address, so two pages with one title and one short name differ", async () => {
    openLink(createLink("row"));
    const dialog = await choose();
    await dialog.findByRole("button", { name: "Kenya /kenya" });
    expect(
      dialog
        .getAllByRole("button", { name: /\// })
        .map((option) => option.textContent),
    ).toEqual([
      "Brazil /brazil",
      "Kenya /kenya",
      "Team /brazil/team",
      "Team /kenya/team",
    ]);
    expect(
      dialog.getByRole("button", { name: "Orphan Address unavailable" }),
    ).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Team /kenya/team" }));
    await screen.findByText("Team · /kenya/team");
    expect(label()).toBe("Team");
  });

  it("finds a page by any part of its title or full address", async () => {
    openLink(createLink("row"));
    const dialog = await choose();

    const search = dialog.getByRole("textbox", {
      name: "Search by title or address",
    });

    await dialog.findByRole("button", { name: "Kenya /kenya" });

    fireEvent.change(search, { target: { value: "Brazil/T" } });
    expect(
      dialog
        .getAllByRole("button", { name: /\// })
        .map((item) => item.textContent),
    ).toEqual(["Team /brazil/team"]);
    expect(dialog.getByRole("status").textContent).toBe("1 page");

    fireEvent.change(search, { target: { value: "nowhere" } });
    expect(dialog.getByRole("status").textContent).toBe(
      "No pages match this search.",
    );
  });

  const longList = (length: number) =>
    Array.from({ length }, (_, index) => ({
      ...doc(1, `Page ${String(index).padStart(3, "0")}`, `page-${index}`),
      id: crypto.randomUUID(),
    }));

  it("shows a long list in parts", async () => {
    server.docs = longList(150);
    openLink(createLink("row"));
    const dialog = await choose();
    await dialog.findByRole("button", { name: "Page 099 /page-99" });
    expect(dialog.queryByRole("button", { name: /^Page 100/ })).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Show more pages" }));
    expect(dialog.getByRole("button", { name: /^Page 149/ })).toBeTruthy();
  });

  it.each([150, 250])(
    "puts the keyboard on the first new page each time a list of %i pages shows more",
    async (length) => {
      server.docs = longList(length);
      openLink(createLink("row"));
      const dialog = await choose();

      for (let first = 100; first < length; first += 100) {
        const more = await dialog.findByRole("button", {
          name: "Show more pages",
        });

        more.focus();
        fireEvent.click(more);
        expect(document.activeElement?.textContent).toBe(
          `Page ${first} /page-${first}`,
        );
      }

      expect(
        dialog.queryByRole("button", { name: "Show more pages" }),
      ).toBeNull();
    },
  );

  it.each([
    ["the label it first got from the page", "Team"],
    ["a label somebody wrote", "Meet our people"],
  ])(
    "keeps %s through a new title, a new parent and a newly chosen page until the page’s title is asked for",
    async (_case, first) => {
      openLink(linkTo(3, first));
      await screen.findByText("Team · /kenya/team");
      cleanup();

      server.docs = [
        ...PAGES.filter(({ id }) => id !== key(3)),
        doc(3, "Our people", "people", key(2)),
      ];
      openLink(linkTo(3, first));
      await screen.findByText("Our people · /brazil/people");
      expect(label()).toBe(first);

      const dialog = await choose();
      fireEvent.click(
        await dialog.findByRole("button", { name: "Kenya /kenya" }),
      );
      await screen.findByText("Kenya · /kenya");
      expect(label()).toBe(first);

      fireEvent.click(
        screen.getByRole("button", { name: "Use the page’s title" }),
      );
      expect(label()).toBe("Kenya");
    },
  );

  it("says which address visitors get while a move waits to be published", async () => {
    openLink(linkTo(3, "Team"), {
      ...READY,
      paths: { [key(3)]: "/about/team" },
    });
    await screen.findByText("Team · /kenya/team");
    expect(
      screen.getByText(
        "Visitors get /about/team until the new address is published.",
      ),
    ).toBeTruthy();

    cleanup();
    openLink(linkTo(3, "Team"), {
      ...READY,
      paths: { [key(3)]: "/kenya/team" },
    });
    await screen.findByText("Team · /kenya/team");
    expect(screen.queryByText(/until the new address/)).toBeNull();
  });

  it("doesn’t invent a title for a page without one", async () => {
    server.docs = [doc(1, "", "spring-update")];
    openLink(createLink("row"));
    const dialog = await choose();
    fireEvent.click(
      await dialog.findByRole("button", {
        name: "Untitled page /spring-update",
      }),
    );
    await screen.findByText("Untitled page · /spring-update");
    expect(label()).toBe("");
    expect(
      screen.queryByRole("button", { name: "Use the page’s title" }),
    ).toBeNull();
  });
});

describe("a destination that is unavailable", () => {
  it("tells a page outside this website from a list that didn’t load", async () => {
    openLink(linkTo(8, "Gone"));
    await screen.findByText(
      "This page is unavailable on this website. Choose another page or remove this link.",
    );

    for (const [docs, status] of [
      [PAGES, 503],
      ["broken", 200],
    ] as const) {
      cleanup();
      Object.assign(server, { docs, status });
      openLink(linkTo(8, "Gone"));
      await screen.findByText(
        "We couldn’t load the page’s title and address. Choose “Change page” to try again.",
      );
      expect(screen.queryByText(/unavailable on this website/)).toBeNull();
      const dialog = await choose();
      await waitFor(() =>
        expect(dialog.getByRole("alert").textContent).toContain(
          "We couldn’t load the pages.",
        ),
      );
    }
  });

  it.each(["server", "connection"])(
    "keeps the title and address it has when the %s fails later",
    async (cause) => {
      openLink(linkTo(1, "Kenya"));
      await screen.findByText("Kenya · /kenya");

      if (cause === "connection") {
        onTestFinished(() => onlineManager.setOnline(true));
        onlineManager.setOnline(false);
        vi.stubGlobal("fetch", () =>
          Promise.reject(new TypeError("Failed to fetch")),
        );
      } else {
        server.status = 503;
      }

      const dialog = await choose();
      await waitFor(() =>
        expect(dialog.getByRole("alert").textContent).toContain(
          "We couldn’t load the pages.",
        ),
      );
      expect(screen.getByText("Kenya · /kenya")).toBeTruthy();
      expect(screen.queryByText(/the page’s title and address/)).toBeNull();
      expect(screen.queryByText(/Reload/)).toBeNull();
    },
  );

  it("loads a missing title and address again through Change page", async () => {
    server.status = 503;
    openLink(linkTo(1, "Kenya"));
    await screen.findByText(/Choose “Change page” to try again/);
    server.status = 200;
    await choose();
    await screen.findByText("Kenya · /kenya");
    expect(screen.queryByText(/the page’s title and address/)).toBeNull();
  });

  it("asks for a reload only where the page can’t be changed", async () => {
    server.status = 503;
    openLink(linkTo(1, "Kenya"), READY, true);
    await expect(
      screen.findByText(
        "We couldn’t load the page’s title and address. Reload to try again.",
      ),
    ).resolves.toBeTruthy();
  });

  it("skips a version without a document and a page of another website, and reports a broken answer as a failure", async () => {
    server.docs = [
      { ...doc(1, "Kenya", "kenya"), id: null },
      { ...doc(2, "Brazil", "brazil"), site: OTHER_SITE },
      doc(3, "Team", "team"),
    ];
    const read = () => fetchSitePages({ apiRoute: "/api", siteId: SITE });
    await expect(read()).resolves.toMatchObject([{ id: key(3) }]);
    server.docs = "broken";
    await expect(read()).rejects.toThrow("Couldn’t load the website’s pages.");
  });
});

describe("why visitors don’t see a link", () => {
  it.each([
    ["editors_only", "shown", /This page isn’t live, so visitors don’t see it/],
    ["withdrawn", "shown", /it was taken offline, so visitors don’t see it/],
    [
      "withdrawn_automatically",
      "shown",
      /a person it names may no longer be published, so visitors don’t see it/,
    ],
    ["shared_by_link", "shown", /Visitors don’t see this page in the menu/],
    ["public", "not_shown", /Visitors can’t see this page right now/],
    ["public", "unchecked", /We couldn’t check whether visitors/],
  ] as const)(
    "keeps the draft link and explains a page that is %s and %s",
    async (state, visibility, reason) => {
      openLink(linkTo(3, "Team"), {
        ...READY,
        states: { [key(3)]: state },
        visibility: { [key(3)]: visibility },
      });
      await screen.findByText("Team · /kenya/team");
      expect(screen.getByText(reason)).toBeTruthy();
      expect(label()).toBe("Team");
    },
  );

  it("says nothing about a page that visitors see", async () => {
    openLink(linkTo(3, "Team"));
    await screen.findByText("Team · /kenya/team");
    expect(screen.queryByText(/visitors/i)).toBeNull();
  });
});
