// @vitest-environment jsdom

import { SidebarProvider } from "@asym/ui/components/shadcn/sidebar";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { SidebarAccountMenu } from "../../../../apps/missionary/components/sidebar-account-menu";

const email = "field-worker.long-address@partner-mission.example.test";
const staleProfileEmail = "stale-profile@partner-mission.example.test";

const identity = vi.hoisted(() => ({
  named: true,
  userEmail: "field-worker.long-address@partner-mission.example.test" as
    | string
    | null,
}));

function AccountMenu() {
  return (
    <SidebarProvider>
      <SidebarAccountMenu roleLabel="Missionary" />
    </SidebarProvider>
  );
}

beforeEach(() => {
  identity.named = true;
  identity.userEmail = email;
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    if (path === "/api/auth/session?profile=1" && init.method === "GET") {
      return Response.json({
        user: { id: "user-1", email: identity.userEmail },
        profile: {
          id: "missionary-1",
          user_id: "user-1",
          first_name: identity.named ? "Jordan" : null,
          last_name: identity.named ? "Hale" : null,
          display_name: identity.named ? "Jordan Hale" : null,
          email: staleProfileEmail,
          avatar_url: null,
        },
      });
    }

    throw new Error(`Unexpected request ${init.method} ${path}`);
  });
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openMenu(initials: string, name: string, secondary = email) {
  fireEvent.click(
    await screen.findByRole("button", {
      name: `Account menu for ${initials} ${name} ${secondary}`,
    }),
  );

  return await screen.findByRole("menu");
}

test("names the full sign-in email and the role in the open account menu", async () => {
  render(<AccountMenu />);

  const menu = await openMenu("JH", "Jordan Hale");
  const shown = within(menu).getByText(email);

  expect(within(menu).getByText("Jordan Hale")).toBeTruthy();
  expect(within(menu).getByText("Missionary")).toBeTruthy();
  expect(within(menu).queryByText(staleProfileEmail)).toBeNull();
  expect(shown.className).not.toMatch(/\btruncate\b/);
  expect(shown.className).toMatch(/\bwrap-anywhere\b/);
});

test("shows the email once in the menu when it stands in for the name", async () => {
  identity.named = false;
  render(<AccountMenu />);

  const menu = await openMenu("FW", email);

  expect(within(menu).getAllByText(email)).toHaveLength(1);
  expect(within(menu).getByText("Missionary")).toBeTruthy();
  expect(within(menu).queryByText(staleProfileEmail)).toBeNull();
  expect(within(menu).getByText(email).className).not.toMatch(/\btruncate\b/);
});

test("falls back to the role without leaking profile email when sign-in email is missing", async () => {
  identity.userEmail = null;
  render(<AccountMenu />);

  const menu = await openMenu("JH", "Jordan Hale", "Missionary");

  expect(within(menu).getByText("Jordan Hale")).toBeTruthy();
  expect(within(menu).getByText("Missionary")).toBeTruthy();
  expect(within(menu).queryByText(staleProfileEmail)).toBeNull();
});
