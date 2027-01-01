// @vitest-environment jsdom

import { RouterAdapterContext } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import Link from "next/link";
import type { ReactNode } from "react";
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

test("checks the menus again without loading the page again, and hands the keyboard to the card", async () => {
  const answers: PromiseWithResolvers<Response>[] = [];

  const ask = vi.fn<() => Promise<Response>>(() => {
    const answer: PromiseWithResolvers<Response> = Promise.withResolvers();
    answers.push(answer);

    return answer.promise;
  });

  vi.stubGlobal("fetch", ask);

  render(
    inStudio(
      <QueryClientProvider client={new QueryClient()}>
        <PageMenus siteId={SITE} pageId={PAGE} />
      </QueryClientProvider>,
    ),
  );

  const card = screen.getByRole("region", {
    name: "Where visitors find this page",
  });

  answers[0]?.resolve(new Response(null, { status: 503 }));

  const again = await within(card).findByRole("button", { name: "Try again" });
  expect(within(card).getByRole("alert").textContent).toBe(
    "We couldn’t check the menus.",
  );
  again.focus();
  fireEvent.click(again);
  await within(card).findByRole("button", { name: "Trying again…" });
  expect(document.activeElement).toBe(again);

  answers[1]?.resolve(new Response(null, { status: 503 }));
  await within(card).findByRole("button", { name: "Try again" });
  expect(document.activeElement).toBe(again);

  fireEvent.click(again);
  answers[2]?.resolve(
    Response.json({
      page: { id: PAGE, title: "Camp" },
      menus: [{ ...main, id: MENU }],
    }),
  );
  await within(card).findByText("Main menu");
  expect(within(card).queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(card);
  expect(ask).toHaveBeenCalledTimes(3);
});
