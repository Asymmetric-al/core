// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { WebStudioNotFoundView } from "../../../../apps/admin/src/cms-ui/web-studio/flows/WebStudioNotFoundView";

const fixture = vi.hoisted<{
  user: { id: number } | null;
  canAccessAdmin: boolean;
}>(() => ({
  user: { id: 1 },
  canAccessAdmin: true,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The recovery view chooses between Payload’s anonymous fallback and the Studio shell using Payload admin access and preference providers.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  () => ({
    useAuth: () => ({
      user: fixture.user,
      permissions: { canAccessAdmin: fixture.canAccessAdmin },
    }),
    usePreferences: () => ({
      getPreference: readPreference,
      setPreference: vi.fn(),
    }),
    useServerFunctions: () => ({ serverFunction: recentDocs }),
    useConfig: () => ({
      config: {
        admin: { routes: { account: "/account", logout: "/logout" } },
        routes: { admin: "/web-studio" },
      },
    }),
    Link: ({ children, ...props }: React.ComponentProps<"a">) => (
      <a {...props}>{children}</a>
    ),
    NotFoundClient: () => <p>Payload unavailable page</p>,
  }),
);

const readPreference = vi.fn(async () => undefined);
const recentDocs = vi.fn(async () => ({ items: [], page: 1, totalDocs: 0 }));

afterEach(() => {
  cleanup();
  fixture.user = { id: 1 };
  fixture.canAccessAdmin = true;
});

test("renders one native Studio shell with both recovery exits", () => {
  render(<WebStudioNotFoundView />);
  expect(screen.getAllByTestId("web-studio-native-shell")).toHaveLength(1);
  expect(
    screen.getByRole("heading", { level: 1, name: "This page isn’t here" }),
  ).toBeTruthy();
  expect(
    screen
      .getByRole("link", { name: "Back to Web Studio" })
      .getAttribute("href"),
  ).toBe("/web-studio");
  expect(
    screen
      .getByRole("link", { name: "Back to Mission Control" })
      .getAttribute("href"),
  ).toBe("/");

  const route = readFileSync(
    "apps/admin/app/(payload)/web-studio/[[...segments]]/not-found.tsx",
    "utf-8",
  );

  expect(route).toContain("<WebStudioNotFoundView />");
  expect(route).not.toContain("generatePageMetadata");
  expect(route).not.toContain("NotFoundPage(");
});

test.each(["anonymous", "denied"])(
  "preserves Payload's no-shell fallback for %s access",
  (state) => {
    if (state === "anonymous") {
      fixture.user = null;
    } else {
      fixture.canAccessAdmin = false;
    }

    render(<WebStudioNotFoundView />);
    expect(screen.getByText("Payload unavailable page")).toBeTruthy();
    expect(screen.queryByTestId("web-studio-native-shell")).toBeNull();
  },
);

test("gives a missing preview the Studio recovery view in its own segment", async () => {
  const { default: PreviewNotFound } =
    await import("../../../../apps/admin/app/(payload)/web-studio/preview/[collection]/[id]/not-found");

  render(<PreviewNotFound />);
  expect(
    screen.getByRole("heading", { level: 1, name: "This page isn’t here" }),
  ).toBeTruthy();
  expect(
    screen
      .getByRole("link", { name: "Back to Web Studio" })
      .getAttribute("href"),
  ).toBe("/web-studio");
});
