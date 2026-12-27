// @vitest-environment jsdom

import { ShortcutHelp } from "@asym/ui/components/primitives/shortcut-help";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { SidebarProvider } from "@asym/ui/components/shadcn/sidebar";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { SidebarAccountMenu } from "../../../../apps/missionary/components/sidebar-account-menu";

const session = vi.hoisted(() => ({ signOut: vi.fn<() => Promise<void>>() }));

const unexpected: string[] = [];

function AccountMenu() {
  return (
    <SidebarProvider>
      <SidebarAccountMenu roleLabel="Missionary" />
    </SidebarProvider>
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    if (path === "/api/auth/session?profile=1" && init.method === "GET") {
      return Response.json({
        user: { id: "user-1", email: "jordan@example.test" },
        profile: {
          id: "missionary-1",
          user_id: "user-1",
          first_name: "Jordan",
          last_name: "Hale",
          display_name: "Jordan Hale",
          email: "old@example.test",
          avatar_url: null,
        },
      });
    }

    if (
      path === "/api/auth/signout" &&
      init.method === "POST" &&
      session.signOut.getMockImplementation() &&
      session.signOut.mock.calls.length === 0
    ) {
      await session.signOut();

      return new Response(null, { status: 204 });
    }

    unexpected.push(`${init.method} ${path}`);
    throw new Error(`Unexpected request ${path}`);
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
  session.signOut.mockReset();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

// Sign-out lives in the account menu (the workspace bar has none). It stays
// pending until the session operation finishes.
test("keeps sign-out pending until the session operation finishes", async () => {
  let finish = () => {};

  session.signOut.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  render(<AccountMenu />);

  const trigger = await screen.findByRole("button", {
    name: "Account menu for JH Jordan Hale jordan@example.test",
  });

  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Sign out" }));
  expect(session.signOut).toHaveBeenCalledOnce();

  fireEvent.click(trigger);
  const pending = await screen.findByRole("menuitem", { name: "Signing out…" });
  expect(pending.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(pending);
  expect(session.signOut).toHaveBeenCalledOnce();

  await act(async () => finish());
  await waitFor(() => {
    const ready = screen.getByRole("menuitem", { name: "Sign out" });
    expect(ready.getAttribute("aria-disabled")).not.toBe("true");
  });
});

test("shows the current sign-in email beside the missionary's profile name", async () => {
  render(<AccountMenu />);

  const trigger = await screen.findByRole("button", {
    name: "Account menu for JH Jordan Hale jordan@example.test",
  });

  expect(trigger.textContent).toContain("jordan@example.test");
  expect(trigger.textContent).not.toContain("old@example.test");
});

test("offers settings and help from the account menu", async () => {
  render(<AccountMenu />);
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Account menu for JH Jordan Hale jordan@example.test",
    }),
  );
  expect(
    (await screen.findByRole("menuitem", { name: "Settings" })).getAttribute(
      "href",
    ),
  ).toBe("/settings");
  expect(
    screen
      .getByRole("menuitem", { name: "About this app" })
      .getAttribute("href"),
  ).toBe("/help/about");
});

test("opens the keyboard shortcuts from the account menu, showing their Shift+? key", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  render(
    <>
      <AccountMenu />
      <ShortcutHelp />
    </>,
  );

  const trigger = await screen.findByRole("button", {
    name: "Account menu for JH Jordan Hale jordan@example.test",
  });

  trigger.focus();
  fireEvent.click(trigger);

  const item = await screen.findByRole("menuitem", {
    name: "Keyboard shortcuts",
  });

  expect(item.getAttribute("aria-keyshortcuts")).toBe("Shift+?");
  expect(item.querySelector("kbd")?.textContent).toContain("Shift+?");

  fireEvent.click(item);

  const help = await screen.findByRole("dialog", {
    name: "Keyboard shortcuts",
  });

  expect(help.textContent).toContain("Show keyboard shortcuts");
  fireEvent.keyDown(help, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});
