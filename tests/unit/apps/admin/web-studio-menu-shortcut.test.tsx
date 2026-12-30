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
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { RouterAdapterContext } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import {
  createLink,
  fieldsWithRows,
} from "../../../../apps/admin/src/cms-ui/web-studio/navigation/document/menu-editor";
import { NavigationItemsField } from "../../../../apps/admin/src/cms-ui/web-studio/navigation/document/NavigationItemsField";
import {
  closeStudio,
  connectStudio,
  DOC,
  openStudioEditor,
  OPENED,
  pass,
  payloadForm,
  router,
} from "./web-studio-payload-editor";

import type { MenuRow } from "../../../../apps/admin/src/cms-ui/web-studio/navigation/document/menu-editor";

configure({ defaultIgnore: "script, style, [data-ui-sdk-announcer]" });

const SITE = "33333333-3333-4333-8333-333333333333";
const PAGE = "55555555-5555-4555-8555-555555555555";

const page = {
  id: PAGE,
  site: SITE,
  title: "Team",
  slug: "team",
  parentPage: null,
  family: "standard",
  updatedAt: OPENED,
};

const server = { status: 200, updatedAt: OPENED, draft: false };
let network: ReturnType<typeof connectStudio>;

beforeEach(() => {
  Object.assign(server, { status: 200, updatedAt: OPENED, draft: false });
  network = connectStudio();
  const studio = window.fetch;

  window.fetch = async (input, init) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : input,
      window.location.href,
    );

    if (pathname.endsWith("/web-studio/menu-placements")) {
      return Response.json(
        {
          page: { id: PAGE, title: page.title },
          menus: [
            {
              id: DOC,
              label: "Header",
              purpose: "primary",
              updatedAt: server.updatedAt,
              draft: server.draft,
              live: null,
              draftPlaces: [],
              livePlaces: null,
            },
          ],
        },
        { status: server.status },
      );
    }

    if (pathname.endsWith("/web-studio/page-publication")) {
      return Response.json({
        states: { [PAGE]: "public" },
        visibility: { [PAGE]: "shown" },
      });
    }

    if (pathname.endsWith("/api/pages")) {
      return Response.json({ docs: [page], hasNextPage: false });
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

  await openStudioEditor({
    collection: "navigation",
    fields: fieldsWithRows(fields, rows),
  });
  await pass(500);
}

const labels = () =>
  within(screen.getByRole("group", { name: "Menu items" }))
    .queryAllByRole<HTMLInputElement>("textbox", { name: "Label" })
    .map((input) => input.value);

const wayBack = () =>
  screen.queryByRole<HTMLAnchorElement>("link", { name: /^Back to/ });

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

  it("keeps the way back after the menu is saved", async () => {
    await openMenu(`addPage=${PAGE}`, [link("a", "Privacy")]);
    await act(async () => {
      await payloadForm().submit();
    });
    await pass(1000);
    expect(network.saves).toHaveLength(1);
    expect(wayBack()?.textContent).toBe("Back to “Team”");
  });

  it("finds a link inside a group and adds nothing", async () => {
    server.draft = true;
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
      `showPage=${PAGE}`,
      {},
      [link("a", "Privacy")],
      "This page is no longer in the open draft. Check the menu before adding it.",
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
