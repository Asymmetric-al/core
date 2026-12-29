import { RouterAdapterContext } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import Link from "next/link";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { MenuPositions } from "../../../../apps/admin/src/cms-ui/web-studio/pages/document/MenuPositions";

const main = {
  id: "a",
  label: "Header",
  purpose: "primary",
  live: true,
  draft: false,
  updatedAt: "today",
} as const;

const footer = {
  ...main,
  id: "b",
  label: "Footer",
  purpose: "footer",
  live: false,
  draft: true,
} as const;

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

test("offers the same menu document for an unpublished addition or removal without putting the title in a URL", () => {
  const html = renderCard(
    <MenuPositions pageId="page" menus={[main, footer]} />,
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
  const checked = { ...main, live: false };

  const show = (live: boolean | null) =>
    renderCard(<MenuPositions pageId="page" menus={[{ ...checked, live }]} />);

  expect(show(false)).toContain("Not in a menu");
  expect(show(null)).not.toContain("Not in a menu");
  expect(show(null)).toContain("couldn’t check");
});
