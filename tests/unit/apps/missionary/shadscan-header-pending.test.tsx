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

const session = vi.hoisted(() => ({ signOut: vi.fn() }));

vi.mock("@asym/auth/client-session", () => ({
  signOutClientSession: session.signOut,
}));

vi.mock("@asym/lib/hooks", () => ({
  useAuth: () => ({
    loading: false,
    user: { email: "jordan@example.test" },
    profile: {
      first_name: "Jordan",
      last_name: "Hale",
      display_name: "Jordan Hale",
      email: "jordan@example.test",
      avatar_url: null,
    },
  }),
}));

function AccountMenu() {
  return (
    <SidebarProvider>
      <SidebarAccountMenu roleLabel="Missionary" />
    </SidebarProvider>
  );
}

beforeEach(() => {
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

  const trigger = screen.getByRole("button", {
    name: "Account menu for Jordan Hale",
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

test("offers settings and help from the account menu", async () => {
  render(<AccountMenu />);
  fireEvent.click(
    screen.getByRole("button", { name: "Account menu for Jordan Hale" }),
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

  const trigger = screen.getByRole("button", {
    name: "Account menu for Jordan Hale",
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
