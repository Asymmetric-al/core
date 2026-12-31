// @vitest-environment jsdom

import { RouterAdapterContext } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import Link from "next/link";
import type { ReactNode, SubmitEvent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  MenuPositions,
  PageMenus,
} from "../../../../apps/admin/src/cms-ui/web-studio/pages/document/MenuPositions";

const SITE = "6a1f3c2e-0d4b-4c8a-9e7f-1b2c3d4e5f60";
const PAGE = "7b2e4d3f-1e5c-4d9b-8f80-2c3d4e5f6071";
const MENU = "8c3f5e40-2f6d-4ea0-9a91-3d4e5f607182";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-1356: the card reads only the API address from Payload's configuration, whose provider needs the whole Studio.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js")
    >()),
    useConfig: () => ({ config: { routes: { api: "/web-studio/api" } } }),
  }),
);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

import type { PagePublication } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/list-workspace/page-publication";
import type { MenuPosition } from "../../../../apps/admin/src/cms-ui/web-studio/navigation/document/menu-placements";

const publication = {
  status: "ready",
  states: { page: "public" },
  visibility: { page: "shown" },
} satisfies PagePublication;

const main = {
  id: "a",
  label: "Header",
  purpose: "primary",
  live: true,
  draft: false,
  livePlaces: [{ group: "About us", label: "Our team" }],
  draftPlaces: [],
  updatedAt: "today",
} satisfies MenuPosition;

const footer = {
  ...main,
  id: "b",
  label: "Footer",
  purpose: "footer",
  live: false,
  draft: true,
  livePlaces: [],
  draftPlaces: [{ group: null, label: "Team" }],
} satisfies MenuPosition;

function inStudio(children: ReactNode) {
  return (
    <RouterAdapterContext
      value={{
        Link,
        pathname: "/web-studio/collections/pages/page",
        params: {},
        searchParams: new URLSearchParams(),
        router: {
          push: vi.fn<() => void>(),
          replace: vi.fn<() => void>(),
          refresh: vi.fn<() => void>(),
          back: vi.fn<() => void>(),
        },
      }}
    >
      {children}
    </RouterAdapterContext>
  );
}

const renderCard = (children: ReactNode) =>
  renderToStaticMarkup(inStudio(children));

test("offers the same menu document for an unpublished addition or removal without putting the title in a URL", () => {
  const html = renderCard(
    <MenuPositions
      pageId="page"
      publication={publication}
      menus={[main, footer]}
    />,
  );

  expect(html).toContain("Main menu");
  expect(html).toContain("Live, removed from the draft");
  expect(html).toContain("Footer menu");
  expect(html).toContain("In the draft, not published yet");
  expect(html).toContain("/web-studio/collections/navigation/a?addPage=page");
  expect(html).toContain("/web-studio/collections/navigation/b?showPage=page");
  expect(html).not.toContain("Not in a menu");
});

test("shows absence only when every placement was checked", () => {
  const checked = { ...main, live: false, livePlaces: [] };

  const show = (live: boolean | null) =>
    renderCard(
      <MenuPositions
        pageId="page"
        publication={publication}
        menus={[{ ...checked, live, livePlaces: live === null ? null : [] }]}
      />,
    );

  expect(show(false)).toContain("Not in a menu");
  expect(show(null)).not.toContain("Not in a menu");
  expect(show(null)).toContain("couldn’t check");
});

function openCard() {
  const answers: PromiseWithResolvers<Response>[] = [];

  const save = vi.fn<(event: SubmitEvent) => void>((event) =>
    event.preventDefault(),
  );

  vi.stubGlobal("fetch", () => {
    const answer: PromiseWithResolvers<Response> = Promise.withResolvers();
    answers.push(answer);

    return answer.promise;
  });

  render(
    inStudio(
      <form onSubmit={save}>
        <QueryClientProvider client={new QueryClient()}>
          <PageMenus siteId={SITE} pageId={PAGE} />
        </QueryClientProvider>
      </form>,
    ),
  );

  const card = screen.getByRole("region", {
    name: "Where visitors find this page",
  });

  return { answers, save, card };
}

function returnToTab() {
  act(() => {
    window.dispatchEvent(new Event("visibilitychange"));
  });
}

const unavailable = () => new Response(null, { status: 503 });

const mainMenu = (live: boolean | null) =>
  Response.json({
    page: { id: PAGE, title: "Camp" },
    menus: [{ ...main, id: MENU, live }],
  });

test("checks the menus again without loading or saving the page, and hands the keyboard to the card", async () => {
  const { answers, save, card } = openCard();
  answers[0]?.resolve(unavailable());

  const again = await within(card).findByRole("button", {
    name: "Check again",
  });

  const firstAlert = within(card).getByRole("alert");
  expect(firstAlert.textContent).toBe("We couldn’t check the menus.");
  again.focus();
  fireEvent.click(again);
  await within(card).findByRole("button", { name: "Checking…" });
  expect(document.activeElement).toBe(again);

  answers[1]?.resolve(unavailable());
  await within(card).findByRole("button", { name: "Check again" });
  expect(document.activeElement).toBe(again);
  expect(within(card).getByRole("alert")).not.toBe(firstAlert);

  fireEvent.click(again);
  answers[2]?.resolve(mainMenu(true));
  await within(card).findByText("Main menu");
  expect(within(card).queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(card);
  expect(answers).toHaveLength(3);
  expect(save).not.toHaveBeenCalled();
});

test("hands the keyboard to the card when the menus come back without a press", async () => {
  const { answers, card } = openCard();
  answers[0]?.resolve(unavailable());
  (await within(card).findByRole("button", { name: "Check again" })).focus();

  returnToTab();
  await vi.waitFor(() => expect(answers).toHaveLength(2));
  answers[1]?.resolve(mainMenu(true));
  await within(card).findByText("Main menu");
  expect(document.activeElement).toBe(card);
});

test("keeps the links and the keyboard in place while it checks again in the background", async () => {
  const { answers, card } = openCard();
  answers[0]?.resolve(mainMenu(true));

  const link = await within(card).findByRole("link", { name: /Main menu/ });
  link.focus();
  returnToTab();
  await vi.waitFor(() => expect(answers).toHaveLength(2));
  expect(document.activeElement).toBe(link);

  answers[1]?.resolve(mainMenu(false));
  await within(card).findByText("Not in a menu");
  expect(document.activeElement).toBe(link);
});

test("hands the keyboard to the card when a later check fails and hides the links", async () => {
  const { answers, card } = openCard();
  answers[0]?.resolve(mainMenu(true));
  (await within(card).findByRole("link", { name: /Main menu/ })).focus();
  returnToTab();
  await vi.waitFor(() => expect(answers).toHaveLength(2));

  answers[1]?.resolve(unavailable());
  await within(card).findByText("We couldn’t check the menus.");
  expect(within(card).queryByRole("link")).toBeNull();
  expect(document.activeElement).toBe(card);
});

test("keeps what the drafts say and offers another try while a live menu is unknown", async () => {
  const { answers, card } = openCard();
  answers[0]?.resolve(mainMenu(null));

  const again = await within(card).findByRole("button", {
    name: "Check again",
  });

  const firstAlert = within(card).getByRole("alert");
  expect(firstAlert.textContent).toBe("We couldn’t check every live menu.");
  expect(within(card).getByText(/Outside the draft/)).toBeTruthy();

  fireEvent.click(again);
  await within(card).findByRole("button", { name: "Checking…" });
  expect(within(card).getByText(/Outside the draft/)).toBeTruthy();
  answers[1]?.resolve(mainMenu(null));
  await within(card).findByRole("button", { name: "Check again" });
  expect(within(card).getByRole("alert")).not.toBe(firstAlert);

  fireEvent.click(again);
  answers[2]?.resolve(mainMenu(true));
  await within(card).findByText(/Live, removed from the draft/);
  expect(within(card).queryByRole("alert")).toBeNull();
});

test("offers to create the menu that the website doesn’t have yet", () => {
  const show = (menus: MenuPosition[]) =>
    renderCard(
      <MenuPositions pageId="page" publication={publication} menus={menus} />,
    );

  expect(show([main])).toContain("This website has no footer menu yet.");
  expect(show([footer])).toContain("This website has no main menu yet.");
  expect(show([main])).toContain("/web-studio/collections/navigation/create");
  expect(show([main, footer])).not.toContain("yet.");
  expect(show([main, footer])).not.toContain("/navigation/create");
});
