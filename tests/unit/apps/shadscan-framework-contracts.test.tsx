// @vitest-environment jsdom

import fs from "node:fs";
import path from "node:path";

import { act, cleanup, render, screen } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import AdminError from "../../../apps/admin/app/global-error";
import AdminNotFound from "../../../apps/admin/app/global-not-found";
import DonorError from "../../../apps/donor/app/global-error";
import DonorNotFound from "../../../apps/donor/app/global-not-found";
import MissionaryError from "../../../apps/missionary/app/global-error";
import MissionaryNotFound from "../../../apps/missionary/app/global-not-found";
import { Toaster } from "../../../packages/ui/components/shadcn/sonner";
import { ThemeProvider } from "../../../packages/ui/lib/theme-provider";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Next compiles local fonts at build time. Preserve the configured variables while rendering each real error and not-found page in jsdom.
vi.mock("next/font/local", () => ({
  default: ({ variable }: { variable: string }) => ({ variable }),
}));

afterEach(() => {
  cleanup();
  toast.dismiss();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("global 404 recovery without a workspace layout", () => {
  const tenant = "00000000-0000-0000-0000-000000000002";

  afterEach(() => {
    vi.unstubAllEnvs();
    window.history.replaceState(null, "", "/");
  });

  it.each([
    [
      `/${tenant}~finance/missing?tab=1`,
      `/${tenant}~finance`,
      "",
      AdminNotFound,
    ],
    [`/${tenant}/missing`, `/${tenant}`, "", MissionaryNotFound],
    ["/missing", "/", "", AdminNotFound],
    [`/${tenant}~unknown/missing`, "/", "", AdminNotFound],
    [`/${tenant}/%2Fother.example`, "/", "", MissionaryNotFound],
    ["/admin/~finance/missing", "/admin/~finance", "/admin", AdminNotFound],
    [`/admin/${tenant}/missing`, "/admin", "/admin", AdminNotFound],
    ["/admin/~finance/login", "/admin", "/admin", AdminNotFound],
    ["/missionary/missing", "/missionary", "/missionary", MissionaryNotFound],
    [
      "/missionary/~finance/missing",
      "/missionary",
      "/missionary",
      MissionaryNotFound,
    ],
  ] as const)(
    "hydrates %s with a home link to %s",
    async (address, expected, base, Boundary) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", base ? "1" : "0");
      vi.stubEnv("CORE_APP_BASE_PATH", base);
      window.history.replaceState(null, "", address);

      const page = new DOMParser().parseFromString(
        renderToString(<Boundary />),
        "text/html",
      );

      const home = page.querySelector("a");
      expect(home?.getAttribute("href")).toBe(base || "/");

      const onRecoverableError = vi.fn<() => void>();

      const root = await act(() =>
        hydrateRoot(page, <Boundary />, { onRecoverableError }),
      );

      try {
        expect(onRecoverableError).not.toHaveBeenCalled();
        expect(home?.getAttribute("href")).toBe(expected);
      } finally {
        act(() => root.unmount());
      }
    },
  );
});

describe("Shadscan shared runtime and framework conventions", () => {
  it("mounts the actual shared notification runtime with a live announcement channel", () => {
    const { baseElement } = render(<Toaster theme="light" />);
    expect(baseElement.querySelector('[aria-live="polite"]')).not.toBeNull();
  });

  it("keeps shared notifications light inside the application's forced-light provider", async () => {
    localStorage.setItem("donor-theme", "dark");
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    }));

    const { baseElement } = render(
      <ThemeProvider
        attribute="class"
        defaultTheme="light"
        forcedTheme="light"
        enableSystem={false}
        storageKey="donor-theme"
      >
        <Toaster />
      </ThemeProvider>,
    );

    act(() => {
      toast.success("Saved successfully");
    });
    await screen.findByText("Saved successfully");
    expect(
      baseElement
        .querySelector("[data-sonner-toaster]")
        ?.getAttribute("data-sonner-theme"),
    ).toBe("light");
  });

  it.each(["admin", "donor", "missionary"])(
    "%s uses the shared toaster and global not-found framework convention",
    (app) => {
      const layout = fs.readFileSync(
        path.join(process.cwd(), "apps", app, "app/layout.tsx"),
        "utf-8",
      );

      const config = fs.readFileSync(
        path.join(process.cwd(), "apps", app, "next.config.ts"),
        "utf-8",
      );

      expect(layout).toContain('from "@asym/ui/components/shadcn/sonner"');
      expect(layout).toContain("<Toaster />");
      expect(layout.indexOf("<Toaster />")).toBeLessThan(
        layout.lastIndexOf("</ThemeProvider>"),
      );
      expect(config).toMatch(/globalNotFound:\s*true/);
    },
  );

  it.each([
    ["admin", AdminError],
    ["donor", DonorError],
    ["missionary", MissionaryError],
  ] as const)(
    "%s global error renders a named recovery action",
    (_app, Boundary) => {
      const document = new DOMParser().parseFromString(
        renderToStaticMarkup(
          <Boundary
            error={new Error("Fixture failure")}
            reset={() => undefined}
          />,
        ),
        "text/html",
      );

      expect(document.querySelector("h1")?.textContent).toBeTruthy();
      expect(document.querySelector("button")?.textContent).toContain(
        "Try again",
      );
    },
  );

  it.each([
    ["admin", AdminNotFound],
    ["donor", DonorNotFound],
    ["missionary", MissionaryNotFound],
  ] as const)(
    "%s global not-found renders usable navigation recovery",
    (_app, Boundary) => {
      const document = new DOMParser().parseFromString(
        renderToStaticMarkup(<Boundary />),
        "text/html",
      );

      const recovery = document.querySelector("a[href]");
      expect(document.querySelector("h1")?.textContent).toContain("not found");
      expect(recovery?.getAttribute("href")).toMatch(/^\//);
      expect(recovery?.textContent?.trim()).toBeTruthy();
    },
  );
});
