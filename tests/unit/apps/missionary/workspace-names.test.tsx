// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { Metadata } from "next";

const PRODUCT = "Missionary Workspace";
const RETIRED = /missionary (dashboard|portal)/i;

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The missionary root imports shared font variables whose local font calls require a Next build transform absent in Vitest.
vi.mock("next/font/local", () => ({ default: () => ({ variable: "" }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

function describes(metadata: Metadata): string {
  return JSON.stringify([metadata.title, metadata.description]);
}

const sidebarPages = {
  "/": () => import("../../../../apps/missionary/app/page"),
  "/donors": () => import("../../../../apps/missionary/app/donors/page"),
  "/tasks": () => import("../../../../apps/missionary/app/tasks/page"),
  "/feed": () => import("../../../../apps/missionary/app/feed/page"),
  "/analytics": () => import("../../../../apps/missionary/app/analytics/page"),
  "/profile": () => import("../../../../apps/missionary/app/profile/page"),
} satisfies Record<string, () => Promise<{ metadata: Metadata }>>;

const rootPageTitle = z.object({ absolute: z.string() });

function tabTitle(href: string, metadata: Metadata): string {
  if (href === "/") {
    return rootPageTitle.parse(metadata.title).absolute;
  }

  return `${z.string().parse(metadata.title)} | ${PRODUCT}`;
}

function isSidebarHref(href: string): href is keyof typeof sidebarPages {
  return Object.hasOwn(sidebarPages, href);
}

describe("the missionary app names its product once (AL-3338 UI-074)", () => {
  it("titles every browser tab and the installed app Missionary Workspace", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");

    const { metadata } = await import("../../../../apps/missionary/app/layout");

    const { default: manifest } =
      await import("../../../../apps/missionary/app/manifest");

    expect(metadata.title).toMatchObject({
      template: `%s | ${PRODUCT}`,
    });
    expect(describes(metadata)).not.toMatch(RETIRED);
    expect(manifest().name).toContain(PRODUCT);
    expect(JSON.stringify(manifest())).not.toMatch(RETIRED);
  });

  it("calls it Missionary Workspace on sign-in, recovery and invitation", async () => {
    const [login, ...others] = await Promise.all([
      import("../../../../apps/missionary/app/(auth)/login/page"),
      import("../../../../apps/missionary/app/forgot-password/page"),
      import("../../../../apps/missionary/app/forgot-password/reset/page"),
      import("../../../../apps/missionary/app/invite/[selector]/page"),
    ]);

    expect(login.metadata.description).toBe(`Sign in to the ${PRODUCT}.`);

    for (const page of others) {
      expect(describes(page.metadata)).not.toMatch(RETIRED);
    }
  });

  it("names it on the not-found and error pages", async () => {
    const notFoundModule =
      await import("../../../../apps/missionary/app/global-not-found");

    const { default: GlobalError } =
      await import("../../../../apps/missionary/app/global-error");

    expect(notFoundModule.metadata.title).toBe(`Not Found | ${PRODUCT}`);
    expect(describes(notFoundModule.metadata)).not.toMatch(RETIRED);

    const notFound = render(<notFoundModule.default />, {
      container: document.createElement("div"),
    });

    expect(notFound.container.textContent).not.toMatch(RETIRED);
    notFound.unmount();

    const failed = render(
      <GlobalError error={new Error("boom")} retry={vi.fn<() => void>()} />,
      { container: document.createElement("div") },
    );

    expect(failed.container.textContent).toContain(PRODUCT);
    expect(failed.container.textContent).not.toMatch(RETIRED);
  });
});

describe("each sidebar destination keeps its name in the browser tab", () => {
  it("titles each main page's tab as its sidebar link, with the product", async () => {
    const { getNavGroups } =
      await import("../../../../apps/missionary/components/navigation-items");

    const items = getNavGroups("missionary").flatMap((group) => group.items);

    expect(items.map((item) => item.href).toSorted()).toEqual(
      Object.keys(sidebarPages).toSorted(),
    );

    for (const item of items) {
      if (!isSidebarHref(item.href)) {
        throw new Error(`No page module listed for ${item.href}`);
      }

      const { metadata } = await sidebarPages[item.href]();

      expect(tabTitle(item.href, metadata), item.href).toBe(
        `${item.title} | ${PRODUCT}`,
      );
    }
  }, 60_000);

  it("describes Updates as the missionary uses it", async () => {
    const { metadata } =
      await import("../../../../apps/missionary/app/feed/page");

    expect(metadata.description).toBe(
      "Share news, stories and prayer requests with your partners.",
    );
  });

  it("announces the Updates loading state by the page's name", async () => {
    const { UpdatesLoadingState } =
      await import("../../../../apps/missionary/app/feed/feed-support-ui");

    render(<UpdatesLoadingState />);

    const status = screen.getByRole("status", { name: "Loading updates" });

    expect(status.textContent).toBe("Loading updates…");
  });
});
