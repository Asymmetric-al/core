// @vitest-environment jsdom

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { setPlatform } from "../../../../packages/ui/node_modules/@ui-sdk/core/dist/testing.js";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { assert, afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { DonorPortalBrand } from "../../../../apps/donor/features/donor/components/donor-portal-brand";
import { DonorPortalHeader } from "../../../../apps/donor/features/donor/components/donor-portal-header";

const scrollDescriptor = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "scrollIntoView",
);

const navigation = {
  pathname: "/donor-dashboard/history",
  bfcacheId: "donor",
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  replace: vi.fn(),
  signOut: vi.fn<() => Promise<void>>(),
};

const unexpected: string[] = [];

beforeEach(() => {
  setPlatform("other");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

function renderHeader(children?: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    if (path === "/api/auth/session?profile=1" && init.method === "GET") {
      return Response.json({
        user: { id: "user-1", email: null },
        profile: {
          id: "donor",
          user_id: "user-1",
          first_name: "Avery",
          last_name: "Lopez",
          display_name: null,
          email: "avery@example.test",
          avatar_url: null,
        },
      });
    }

    if (
      path === "/api/auth/signout" &&
      init.method === "POST" &&
      navigation.signOut.getMockImplementation() &&
      navigation.signOut.mock.calls.length === 0
    ) {
      await navigation.signOut();

      return new Response(null, { status: 204 });
    }

    if (path === "/api/donor/portal" && init.method === "GET") {
      return Response.json({ error: "Profile unavailable" }, { status: 503 });
    }

    unexpected.push(`${init.method} ${path}`);
    throw new Error(`Unexpected path ${path}`);
  });

  return render(
    <AppRouterContext value={navigation}>
      <PathnameContext value={navigation.pathname}>
        <QueryClientProvider client={client}>
          <DonorPortalHeader brand={<DonorPortalBrand organization={null} />} />
          {children}
        </QueryClientProvider>
      </PathnameContext>
    </AppRouterContext>,
  );
}

afterEach(() => {
  cleanup();
  navigation.signOut.mockReset();
  vi.clearAllMocks();
  vi.unstubAllGlobals();

  if (scrollDescriptor) {
    Object.defineProperty(
      HTMLElement.prototype,
      "scrollIntoView",
      scrollDescriptor,
    );
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }

  navigation.pathname = "/donor-dashboard/history";

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

test("names every portal section once and marks the current one", () => {
  renderHeader();

  // Desktop tabs and the phone tab bar share one name; only one shows per width.
  const [tabs, phone] = screen.getAllByRole("navigation", {
    name: "Donor workspace",
  });

  assert.isDefined(tabs);
  assert.isDefined(phone);
  // Below xl a tab shows its short name; its full name is the xl one.
  expect(
    within(tabs)
      .getAllByRole("link")
      .map(
        (link) =>
          link.querySelector(".xl\\:inline")?.textContent ?? link.textContent,
      ),
  ).toEqual([
    "Overview",
    "Updates",
    "Giving history",
    "Recurring gifts",
    "Payment methods",
  ]);
  expect(
    within(phone)
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Overview", "Updates", "Giving", "Recurring", "Payments"]);
  expect(
    within(tabs)
      .getByRole("link", { name: /Giving history/ })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect(
    within(tabs)
      .getByRole("link", { name: "Overview" })
      .getAttribute("aria-current"),
  ).toBeNull();
});

test("keeps the account menu in the header, with sign-out inside the menu and no link to a deleted page", async () => {
  let finish = () => {};

  navigation.signOut.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  renderHeader();
  expect(screen.queryByRole("link", { name: "Give" })).toBeNull();
  // Sign-out is not a top-level control any more.
  expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();

  fireEvent.click(
    await screen.findByRole("button", {
      name: "Account menu for AL Avery Lopez",
    }),
  );
  const menu = await screen.findByRole("menu");
  expect(within(menu).getByText("avery@example.test")).toBeTruthy();
  expect(within(menu).queryByRole("menuitem", { name: /^Visit / })).toBeNull();
  // Settings is a header link of its own, so it can show when it's current.
  expect(within(menu).queryByRole("menuitem", { name: "Settings" })).toBeNull();
  expect(
    within(screen.getByRole("banner"))
      .getByRole("link", { name: "Settings" })
      .getAttribute("href"),
  ).toBe("/donor-dashboard/settings");
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Sign out" }));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe("Signing out…"),
  );
  expect(navigation.signOut).toHaveBeenCalledOnce();
  await act(async () => finish());
});

test("searches owned donor routes and navigates through the app router", async () => {
  renderHeader();
  fireEvent.click(screen.getByRole("button", { name: "Search donor pages" }));

  const dialog = await screen.findByRole("dialog", {
    name: "Donor navigation",
  });

  expect(
    within(dialog)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual([
    "Overview",
    "Updates",
    "Giving history",
    "Recurring gifts",
    "Payment methods",
    "Settings",
  ]);

  const search = within(dialog).getByRole("combobox", {
    name: "Search donor navigation",
  });

  await waitFor(() => expect(document.activeElement).toBe(search));
  fireEvent.change(search, { target: { value: "settings" } });
  await waitFor(() =>
    expect(within(dialog).getAllByRole("option")).toHaveLength(1),
  );
  fireEvent.keyDown(search, { key: "Enter" });
  expect(navigation.push).toHaveBeenCalledExactlyOnceWith(
    "/donor-dashboard/settings",
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test.each([
  ["other", "ctrlKey", "metaKey"],
  ["apple", "metaKey", "ctrlKey"],
] as const)(
  "on an %s platform opens donor navigation with %s and restores focus after Escape",
  async (platform, modifier, otherPlatformModifier) => {
    setPlatform(platform);
    renderHeader();
    const trigger = screen.getByRole("button", { name: "Search donor pages" });
    trigger.focus();
    expect(
      fireEvent.keyDown(trigger, { key: "k", [otherPlatformModifier]: true }),
    ).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fireEvent.keyDown(trigger, { key: "k", [modifier]: true })).toBe(
      false,
    );

    const search = await screen.findByRole("combobox", {
      name: "Search donor navigation",
    });

    await waitFor(() => expect(document.activeElement).toBe(search));
    fireEvent.keyDown(search, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  },
);

test("leaves draft-editing and account-menu shortcuts with their current owner", async () => {
  renderHeader(
    <input aria-label="Profile draft" defaultValue="Unsaved profile" />,
  );
  const draft = screen.getByRole("textbox", { name: "Profile draft" });
  draft.focus();
  expect(fireEvent.keyDown(draft, { key: "k", ctrlKey: true })).toBe(true);
  expect(fireEvent.keyDown(draft, { key: "k", metaKey: true })).toBe(true);
  expect(document.activeElement).toBe(draft);
  expect(draft).toHaveProperty("value", "Unsaved profile");
  expect(screen.queryByRole("dialog", { name: "Donor navigation" })).toBeNull();

  fireEvent.click(
    await screen.findByRole("button", {
      name: "Account menu for AL Avery Lopez",
    }),
  );
  const menu = await screen.findByRole("menu");
  expect(fireEvent.keyDown(menu, { key: "k", ctrlKey: true })).toBe(true);
  expect(fireEvent.keyDown(menu, { key: "k", metaKey: true })).toBe(true);
  expect(screen.queryByRole("dialog", { name: "Donor navigation" })).toBeNull();
  expect(navigation.push).not.toHaveBeenCalled();
});
