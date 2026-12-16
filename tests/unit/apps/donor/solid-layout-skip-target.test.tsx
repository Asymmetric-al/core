// @vitest-environment jsdom
import { siteConfig } from "@asym/config/site-client";
import { renderToStaticMarkup } from "react-dom/server";
import { assert, expect, test, vi } from "vitest";

import PublicLayout from "../../../../apps/donor/app/(public)/layout";

const SITE_NAME = "Harbor Light Mission";

const header = vi.hoisted(() => ({ streamed: false }));

vi.mock("../../../../apps/donor/app/(public)/site-chrome", async () => {
  const { use } = await import("react");
  const { SiteNavbar } = await import("@asym/ui/components/public/navbar");
  const neverResolves = new Promise<never>(() => {});

  return {
    SiteHeader: function SiteHeader() {
      if (!header.streamed) {
        use(neverResolves);
      }

      return (
        <SiteNavbar
          site={{
            name: SITE_NAME,
            menu: [{ label: "Where we serve", href: "/about-us" }],
          }}
        />
      );
    },
    SiteFooterBrand: () => null,
    SiteFooterCredit: () => null,
  };
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Hold the footer portal request pending in both static skip-link renders without a Next request store.
vi.mock("next/headers", () => ({
  headers: () => new Promise<Headers>(() => {}),
}));

function renderLayout() {
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(
    <PublicLayout>
      <p data-testid="route-child">Route content</p>
    </PublicLayout>,
  );

  return container;
}

function renderAndCheckMain(streamed: boolean) {
  header.streamed = streamed;
  const container = renderLayout();

  const mains = container.querySelectorAll("main");
  expect(mains).toHaveLength(1);
  const main = mains[0];
  assert.isDefined(main);
  expect(main.id).toBe("main-content");
  expect(main.getAttribute("tabindex")).toBe("-1");
  expect(main.querySelector('[data-testid="route-child"]')).not.toBeNull();

  const skipLinks = [...container.querySelectorAll("a")].filter(
    (link) => link.textContent === "Skip to main content",
  );

  expect(skipLinks).toHaveLength(1);
  const [skip] = skipLinks;
  assert.isDefined(skip);
  const href = skip.getAttribute("href") ?? "";
  expect(href.startsWith("#")).toBe(true);
  expect(container.querySelectorAll(`[id="${href.slice(1)}"]`)).toHaveLength(1);
  expect(container.querySelector(`[id="${href.slice(1)}"]`)).toBe(main);

  return container.querySelector("header")?.textContent ?? "";
}

test("the public layout, which holds the page's main since the (solid) layout left (AL-2680 4e part 2b), renders one focusable main around its page, and the skip link names that main in the same render, in its static shell", () => {
  const headerText = renderAndCheckMain(false);
  expect(headerText).not.toContain(SITE_NAME);
  expect(headerText).not.toContain(siteConfig.name);
});

test("the public layout, which holds the page's main since the (solid) layout left (AL-2680 4e part 2b), renders one focusable main around its page, and the skip link names that main in the same render, once the Site's header streams in", () => {
  const headerText = renderAndCheckMain(true);
  expect(headerText).toContain(SITE_NAME);
});
