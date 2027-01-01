import { RouterAdapterContext } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import Link from "next/link";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { MenuPositions } from "../../../../apps/admin/src/cms-ui/web-studio/pages/document/MenuPositions";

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
  draftPlaces: [
    { id: "row 1", group: null, label: "Team" },
    { id: "row 2", group: "About us", label: "Team" },
  ],
} satisfies MenuPosition;

function renderCard(children: ReactNode) {
  return renderToStaticMarkup(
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
    </RouterAdapterContext>,
  );
}

test("opens the right menu for each link without putting the page title in the address", () => {
  const html = renderCard(
    <MenuPositions
      pageId="page"
      publication={publication}
      menus={[main, footer]}
    />,
  );

  expect(html).toContain("Main menu");
  expect(html).toContain("Live. No link found in the draft.");
  expect(html).toContain("Footer menu");
  expect(html).toContain(
    "In the draft. Visitors don’t see this link in the menu now.",
  );
  expect(html).toContain("/web-studio/collections/navigation/a?addPage=page");
  expect(html).toContain(
    "/web-studio/collections/navigation/b?showPage=page&amp;showLink=row+1",
  );
  expect(html).not.toContain("No link to this page was found in a menu.");
});

test("reports no match for a single menu only when the live check finished", () => {
  const checked = { ...main, live: false, livePlaces: [] };

  const show = (live: boolean | null) =>
    renderCard(
      <MenuPositions
        pageId="page"
        publication={publication}
        menus={[{ ...checked, live, livePlaces: live === null ? null : [] }]}
      />,
    );

  expect(show(false)).toContain("No link to this page was found in a menu.");
  expect(show(null)).not.toContain("No link to this page was found in a menu.");
  expect(show(null)).toContain("couldn’t check");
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
