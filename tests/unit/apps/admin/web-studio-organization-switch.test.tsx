// @vitest-environment jsdom

import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { StudioTopBar } from "../../../../apps/admin/src/cms-ui/web-studio/shell/studio-top-bar";
import { WebStudioDocument } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document";

/**
 * Inside Web Studio a person sees the organization they work in, and one who
 * holds staff rows in more than one place can switch (plan 5.2; AL-2675,
 * WP2b slice C). Switching goes through the Web Studio chooser as a full
 * document load.
 */

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The organization menu needs an authenticated Payload account and admin routes without booting Payload's session provider or routing the full-document switch.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js")
    >()),
    useAuth: () => ({ user: { email: "editor@example.org" } }),
    Link: ({ href, children, ...props }: React.ComponentProps<"a">) => (
      <a href={href} {...props}>
        {children}
      </a>
    ),
    useConfig: () => ({
      config: {
        admin: { routes: { account: "/account", logout: "/logout" } },
        routes: { admin: "/web-studio" },
      },
    }),
  }),
);

afterEach(cleanup);

const SCOPE = {
  userId: "00000000-0000-4000-8000-0000000000c1",
  tenantId: "00000000-0000-0000-0000-000000000002",
  assignmentId: "00000000-0000-4000-8000-0000000000b1",
  addressPrefix: "",
};

function openAccountMenu() {
  fireEvent.click(screen.getByRole("button", { name: /account menu/ }));
}

test("names the organization and offers a switch to a person in more than one", async () => {
  render(
    <PathnameContext value="/web-studio/collections/pages">
      <WebStudioDocument
        scope={SCOPE}
        organization={{
          name: "Bravo Mission",
          canSwitch: true,
          missionControlHref: "/00000000-0000-0000-0000-000000000002",
        }}
      >
        <StudioTopBar sectionLabel="Pages" />
      </WebStudioDocument>
    </PathnameContext>,
  );
  openAccountMenu();

  // The account menu names it too; the bar always does (JC3).
  expect(
    within(await screen.findByRole("menu")).getByText("Bravo Mission"),
  ).toBeTruthy();

  const item = await screen.findByRole("menuitem", {
    name: /Switch organization/,
  });

  expect(item.getAttribute("href")).toBe(
    "/web-studio/organization?next=%2Fweb-studio%2Fcollections%2Fpages",
  );
});

test("offers no switch to a person with one place to work", async () => {
  render(
    <PathnameContext value="/web-studio/collections/pages">
      <WebStudioDocument
        scope={SCOPE}
        organization={{
          name: "Bravo Mission",
          canSwitch: false,
          missionControlHref: "/00000000-0000-0000-0000-000000000002",
        }}
      >
        <StudioTopBar sectionLabel="Pages" />
      </WebStudioDocument>
    </PathnameContext>,
  );
  openAccountMenu();

  // The account menu names it too; the bar always does (JC3).
  expect(
    within(await screen.findByRole("menu")).getByText("Bravo Mission"),
  ).toBeTruthy();
  expect(
    screen.queryByRole("menuitem", { name: /Switch organization/ }),
  ).toBeNull();
});
