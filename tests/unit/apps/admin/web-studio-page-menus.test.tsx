// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import NextLink from "next/link";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import type { SubmitEvent } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import {
  ConfigProvider,
  RouterAdapterContext,
} from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { createClientConfig } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { isPlainObject } from "../../../../apps/admin/lib/value-guards";
import { PageMenus } from "../../../../apps/admin/src/cms-ui/web-studio/pages/document/MenuPositions";
import { dashboardRequest } from "./web-studio-dashboard-payload";

const SITE = "33333333-3333-4333-8333-333333333333";
const PAGE = "11111111-1111-4111-8111-111111111111";
const MAIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FOOTER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ADDRESS = `/web-studio/collections/pages/${PAGE}`;

type Place = { group: string | null; label: string };

const menu = (
  id: string,
  livePlaces: Place[] | null,
  draftPlaces: Place[] = [],
  draft: boolean | null = draftPlaces.length > 0,
) => ({
  id,
  label: id === MAIN ? "Header" : "Below",
  purpose: id === MAIN ? "primary" : "footer",
  updatedAt: "2026-12-29T10:00:00.000Z",
  live: livePlaces && livePlaces.length > 0,
  draft,
  livePlaces,
  draftPlaces: draftPlaces.map((place, index) => ({
    id: `${index}`,
    ...place,
  })),
});

const { payload, i18n } = await dashboardRequest();

const config = createClientConfig({
  config: payload.config,
  i18n,
  importMap: {},
  user: true,
});

type Server = {
  menus: ReturnType<typeof menu>[];
  menusStatus: number;
  hold: Promise<null> | null;
  state: string;
  visibility: string;
};

const server: Server = {
  menus: [],
  menusStatus: 200,
  hold: null,
  state: "public",
  visibility: "shown",
};

const push = vi.fn<(url: string) => void>();

const save = vi.fn<(event: SubmitEvent) => void>((event) =>
  event.preventDefault(),
);

const ignore = () => undefined;

beforeEach(() => {
  Object.assign(server, {
    menus: [menu(MAIN, []), menu(FOOTER, [])],
    menusStatus: 200,
    hold: null,
    state: "public",
    visibility: "shown",
  });
  window.history.replaceState(null, "", ADDRESS);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : input,
      window.location.href,
    );

    if (pathname.endsWith("/web-studio/menu-placements")) {
      await server.hold;

      return Response.json(
        { page: { id: PAGE, title: "Team" }, menus: server.menus },
        { status: server.menusStatus },
      );
    }

    if (pathname.endsWith("/web-studio/page-publication")) {
      return Response.json({
        states: { [PAGE]: server.state },
        visibility: { [PAGE]: server.visibility },
        paths: {},
      });
    }

    throw new Error(`Unexpected request: ${pathname}`);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockReset();
  save.mockClear();
});

function openPage(before?: () => void) {
  before?.();

  return render(
    <SearchParamsContext value={new URLSearchParams(window.location.search)}>
      <RouterAdapterContext
        value={{
          Link: NextLink,
          pathname: ADDRESS,
          params: {},
          searchParams: new URLSearchParams(window.location.search),
          router: { push, replace: push, back: ignore, refresh: ignore },
        }}
      >
        <ConfigProvider config={{ ...config, serverURL: "" }}>
          <QueryClientProvider
            client={
              new QueryClient({ defaultOptions: { queries: { retry: false } } })
            }
          >
            <form onSubmit={save}>
              <button type="button">Page title</button>
              <PageMenus siteId={SITE} pageId={PAGE} />
            </form>
          </QueryClientProvider>
        </ConfigProvider>
      </RouterAdapterContext>
    </SearchParamsContext>,
  );
}

const card = () =>
  screen.getByRole("region", { name: "Where visitors find this page" });

const trails = (name: string) =>
  within(card())
    .queryAllByRole("list", { name })
    .map((list) =>
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    );

const noMatch = "No link to this page was found in a menu.";

const team = { group: "About us", label: "Our team" };

describe("where visitors find a page", () => {
  it("shows one trail when the live menu and the draft hold the page in the same place", async () => {
    server.menus = [menu(MAIN, [team], [team]), menu(FOOTER, [])];
    openPage();

    await screen.findByText("Live");
    expect(trails("Main menu, live and draft")).toEqual([
      ["Main menu", "About us", "Our team"],
    ]);
    expect(trails("Main menu, live")).toEqual([]);
    expect(trails("Main menu, draft")).toEqual([]);
    expect(
      within(card()).getByText("No link found in this menu."),
    ).toBeTruthy();
  });

  it("shows both trails when the draft moved or renamed the link", async () => {
    server.menus = [
      menu(
        MAIN,
        [{ group: "Who we are", label: "Team" }],
        [team, { group: null, label: "Meet us" }],
      ),
    ];
    openPage();

    await screen.findByText("The live and draft links differ.");
    expect(trails("Main menu, live")).toEqual([
      ["Main menu", "Who we are", "Team"],
    ]);
    expect(trails("Main menu, draft")).toEqual([
      ["Main menu", "About us", "Our team"],
      ["Main menu", "Meet us"],
    ]);
  });

  it.each([
    ["group", { group: "Who we are", label: "Our team" }],
    ["label", { group: "About us", label: "Team" }],
    ["level", { group: null, label: "Our team" }],
  ])(
    "shows both trails when only the %s of the link differs",
    async (_part, place) => {
      server.menus = [menu(MAIN, [place], [team])];
      openPage();

      await screen.findByText("The live and draft links differ.");
      expect(trails("Main menu, live")).toHaveLength(1);
      expect(trails("Main menu, draft")).toHaveLength(1);
    },
  );

  it("tells a link that is only live from one that is only in the draft", async () => {
    server.menus = [menu(MAIN, [team]), menu(FOOTER, [], [team])];
    server.state = "editors_only";
    openPage();

    await screen.findByText("Live. No link found in the draft.");
    expect(
      screen.getByText(
        "In the draft. Visitors don’t see this link in the menu now.",
      ),
    ).toBeTruthy();
    expect(trails("Main menu, live")).toEqual([
      ["Main menu", "About us", "Our team"],
    ]);
    expect(trails("Main menu, draft")).toEqual([]);
    expect(trails("Footer menu, live")).toEqual([]);
    expect(trails("Footer menu, draft")).toEqual([
      ["Footer menu", "About us", "Our team"],
    ]);
  });

  it("shows a published link in the draft while its fund is closed and in both places when it reopens", async () => {
    const camp = { group: null, label: "Camp" };
    server.menus = [menu(MAIN, [], [camp])];
    openPage();

    await screen.findByText(
      "In the draft. Visitors don’t see this link in the menu now.",
    );
    expect(trails("Main menu, draft")).toEqual([["Main menu", "Camp"]]);
    expect(trails("Main menu, live")).toEqual([]);
    expect(screen.queryByText(/not published yet/)).toBeNull();

    server.menus = [menu(MAIN, [camp], [camp])];
    act(() => {
      window.dispatchEvent(new Event("visibilitychange"));
    });

    await screen.findByText("Live");
    expect(trails("Main menu, live and draft")).toEqual([
      ["Main menu", "Camp"],
    ]);
  });

  it("reports no matches only when both menus were checked", async () => {
    openPage();
    await screen.findByText(noMatch);

    cleanup();
    server.menus = [menu(MAIN, null), menu(FOOTER, [])];
    openPage();
    await screen.findByText(
      "No link found in the draft. We couldn’t check the live menu.",
    );
    expect(screen.queryByText(noMatch)).toBeNull();

    cleanup();
    server.menus = [menu(MAIN, null), menu(FOOTER, null, [team])];
    openPage();
    await screen.findByText(
      "No link found in the draft. We couldn’t check the live menu.",
    );
    expect(screen.getByText(/In the draft. We couldn’t check/)).toBeTruthy();
    expect(trails("Footer menu, draft")).toHaveLength(1);
    expect(trails("Footer menu, live")).toEqual([]);
    expect(screen.queryByText(noMatch)).toBeNull();

    cleanup();
    server.menusStatus = 500;
    openPage();
    await screen.findByText(/We couldn’t check the menus/);
    expect(screen.queryByText(noMatch)).toBeNull();
  });

  it.each<[string, Place[] | null, Place[], string, string]>([
    [
      "is live",
      [team],
      [],
      "Live. We couldn’t check every link in the draft.",
      "Add to a menu",
    ],
    [
      "is live and stands elsewhere in the draft too",
      [team],
      [{ group: null, label: "Meet us" }],
      "Live. We couldn’t check every link in the draft.",
      "Show in the menu",
    ],
    [
      "isn’t live",
      [],
      [],
      "Outside the live menu. We couldn’t check every link in the draft.",
      "Add to a menu",
    ],
    [
      "may be live",
      null,
      [],
      "We couldn’t check the live menu or every link in the draft.",
      "Add to a menu",
    ],
  ])(
    "never says that a link is missing from a draft that couldn’t be checked when it %s",
    async (_case, live, draft, text, action) => {
      server.menus = [menu(MAIN, live, draft, null)];
      openPage();

      await screen.findByText(text);
      expect(trails("Main menu, live")).toHaveLength(live?.length ?? 0);
      expect(trails("Main menu, draft")).toHaveLength(draft.length);
      expect(
        screen.getByRole("link", { name: `${action} — Main menu` }),
      ).toBeTruthy();
      expect(
        within(card()).queryByText(
          /No link|links differ|removed|changed|Outside the draft/,
        ),
      ).toBeNull();
    },
  );

  it.each([
    ["withdrawn", "shown", /taken offline/],
    ["withdrawn_automatically", "shown", /may no longer be published/],
    ["shared_by_link", "shown", /shared by link/],
    ["public", "not_shown", /can’t see this page right now/],
  ])(
    "explains why visitors don’t get a draft link to a page that is %s and %s",
    async (state, visibility, reason) => {
      Object.assign(server, {
        menus: [menu(MAIN, [], [team])],
        state,
        visibility,
      });
      openPage();

      await screen.findByText(/In the draft, hidden from visitors/);
      expect(screen.getByText(reason)).toBeTruthy();
      expect(screen.queryByText(/not published yet/)).toBeNull();
    },
  );

  it("doesn’t warn about a page that visitors reach, or about one outside the menus", async () => {
    server.menus = [menu(MAIN, [team], [team])];
    openPage();
    await screen.findByText("Live");
    expect(screen.queryByText(/visitors don’t see/i)).toBeNull();

    cleanup();
    Object.assign(server, { menus: [menu(MAIN, [])], state: "editors_only" });
    openPage();
    await screen.findByText(noMatch);
    expect(screen.queryByText(/isn’t live/)).toBeNull();
  });

  it("names an empty group or label instead of leaving a gap", async () => {
    server.menus = [menu(MAIN, [], [{ group: "", label: "" }])];
    openPage();
    await screen.findByText(/In the draft/);
    expect(trails("Main menu, draft")).toEqual([
      ["Main menu", "Untitled group", "Untitled link"],
    ]);
  });
});

describe("keyboard focus between the page and its menus", () => {
  it("keeps focus on the action while the menus are checked again", async () => {
    openPage();

    const action = await screen.findByRole("link", {
      name: "Add to a menu — Footer menu",
    });

    action.focus();
    const gate = Promise.withResolvers<null>();
    server.hold = gate.promise;
    act(() => {
      window.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(card().getAttribute("aria-busy")).toBe("true"));
    expect(document.activeElement).toBe(action);
    server.menus = [menu(MAIN, []), menu(FOOTER, [], [team])];
    server.state = "editors_only";
    gate.resolve(null);
    await screen.findByText(
      "In the draft. Visitors don’t see this link in the menu now.",
    );
    expect(document.activeElement).toBe(
      screen.getByRole("link", { name: "Show in the menu — Footer menu" }),
    );
  });

  it("checks the menus again without loading or saving the page, and hands the keyboard to the card", async () => {
    server.menusStatus = 503;
    openPage();

    const again = await screen.findByRole("button", { name: "Check again" });
    const firstAlert = within(card()).getByRole("alert");
    expect(firstAlert.textContent).toBe("We couldn’t check the menus.");
    again.focus();
    const gate = Promise.withResolvers<null>();
    server.hold = gate.promise;
    fireEvent.click(again);
    await screen.findByRole("button", { name: "Checking…" });
    expect(document.activeElement).toBe(again);
    gate.resolve(null);
    await screen.findByRole("button", { name: "Check again" });
    expect(document.activeElement).toBe(again);
    expect(within(card()).getByRole("alert")).not.toBe(firstAlert);

    server.menusStatus = 200;
    fireEvent.click(again);
    await screen.findByText(noMatch);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(card());
    expect(save).not.toHaveBeenCalled();
  });

  it("hands the keyboard to the card when the menus come back without a press", async () => {
    server.menusStatus = 503;
    openPage();
    (await screen.findByRole("button", { name: "Check again" })).focus();

    server.menusStatus = 200;
    act(() => {
      window.dispatchEvent(new Event("visibilitychange"));
    });
    await screen.findByText(noMatch);
    expect(document.activeElement).toBe(card());
  });

  it("hands the keyboard to the card when a later check fails and hides the links", async () => {
    openPage();
    (
      await screen.findByRole("link", { name: "Add to a menu — Footer menu" })
    ).focus();

    server.menusStatus = 503;
    act(() => {
      window.dispatchEvent(new Event("visibilitychange"));
    });
    await screen.findByText("We couldn’t check the menus.");
    expect(within(card()).queryByRole("link")).toBeNull();
    expect(document.activeElement).toBe(card());
  });

  it("keeps what the drafts say and offers another try while a live menu is unknown", async () => {
    server.menus = [menu(MAIN, null, [team]), menu(FOOTER, [])];
    openPage();

    const again = await screen.findByRole("button", { name: "Check again" });
    await screen.findByText(/In the draft. We couldn’t check/);
    expect(within(card()).getByRole("alert").textContent).toBe(
      "We couldn’t check every live menu.",
    );

    const gate = Promise.withResolvers<null>();
    server.hold = gate.promise;
    fireEvent.click(again);
    await screen.findByRole("button", { name: "Checking…" });
    expect(screen.getByText(/In the draft. We couldn’t check/)).toBeTruthy();
    server.menus = [menu(MAIN, [team], [team]), menu(FOOTER, [])];
    gate.resolve(null);
    await screen.findByText("Live");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offers another try while a draft couldn’t be checked", async () => {
    server.menus = [menu(MAIN, [team], [], null), menu(FOOTER, [])];
    openPage();

    const again = await screen.findByRole("button", { name: "Check again" });
    expect(within(card()).getByRole("alert").textContent).toBe(
      "We couldn’t check every draft.",
    );

    server.menus = [menu(MAIN, [team], [team]), menu(FOOTER, [])];
    fireEvent.click(again);
    await screen.findByText("Live");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("remembers the chosen menu in this page’s history entry, but not for a new tab", async () => {
    openPage();

    const action = await screen.findByRole("link", {
      name: "Add to a menu — Footer menu",
    });

    action.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(action, { ctrlKey: true });
    expect(window.location.search).toBe("");
    fireEvent.click(action);
    expect(window.location.search).toBe(`?fromMenu=${FOOTER}`);
    expect(action.getAttribute("href")).toBe(
      `/web-studio/collections/navigation/${FOOTER}?addPage=${PAGE}`,
    );
  });

  it.each([
    ["the exact menu’s action", FOOTER, 200, "Add to a menu — Footer menu"],
    [
      "the card when that menu is gone",
      "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      200,
      null,
    ],
    ["the card when the menus can’t be checked", FOOTER, 500, null],
  ])("returns focus to %s", async (_case, menuId, status, name) => {
    server.menusStatus = status;
    openPage(() =>
      window.history.replaceState(
        null,
        "",
        `${ADDRESS}?locale=en&fromMenu=${menuId}`,
      ),
    );

    await waitFor(() =>
      expect(document.activeElement).toBe(
        name ? screen.getByRole("link", { name }) : card(),
      ),
    );
    expect(window.location.search).toBe("?locale=en");
  });

  it("takes the menu out of the address that Next remembers, so a later update can’t bring it back", async () => {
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
    openPage(() =>
      window.history.replaceState(null, "", `${ADDRESS}?fromMenu=${FOOTER}`),
    );
    expect(nextRouter.search).toBe(`?fromMenu=${FOOTER}`);

    await waitFor(() => expect(window.location.search).toBe(""));
    expect(nextRouter.search).toBe("");
  });

  it("never takes focus from something the person already chose", async () => {
    openPage(() =>
      window.history.replaceState(null, "", `${ADDRESS}?fromMenu=${FOOTER}`),
    );
    const field = screen.getByRole("button", { name: "Page title" });
    field.focus();
    await screen.findByText(noMatch);
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(document.activeElement).toBe(field);
  });
});
