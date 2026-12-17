// @vitest-environment jsdom

import { toast } from "sonner";
import { cleanup, render, screen, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";

import { Toaster } from "../../../../packages/ui/components/shadcn/sonner";
import { ThemeProvider } from "../../../../packages/ui/lib/theme-provider";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("preserves the forced theme while escaping the isolated application stacking context", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }));

  const { container } = render(
    <ThemeProvider forcedTheme="light" defaultTheme="dark" enableSystem={false}>
      <div className="app-root">
        <Toaster />
      </div>
    </ThemeProvider>,
  );

  toast.success("Saved");

  const notifications = await screen.findByRole("region", {
    name: /^Notifications/,
  });

  const list = await within(notifications).findByRole("list");

  expect(container.querySelector("[data-sonner-toaster]")).toBeNull();
  expect(container.contains(notifications)).toBe(false);
  expect(list.getAttribute("data-sonner-theme")).toBe("light");
});

test("does not access or emit a DOM portal during server rendering", () => {
  expect(renderToString(<Toaster />)).toBe("");
});
