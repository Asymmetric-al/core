/** @vitest-environment jsdom */

import {
  SiteChromeProvider,
  SiteFooterBrandSlot,
  SiteNavbar,
} from "@asym/ui/components/public/navbar";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import GlobalNotFound from "../../../../apps/donor/app/global-not-found";
import PublicPageNotFound from "../../../../apps/donor/app/(public)/(solid)/not-found";
import SiteNotFound from "../../../../apps/donor/app/(public)/(solid)/help/site-not-found/not-found";
import * as siteNotFoundRoute from "../../../../apps/donor/app/(public)/(solid)/help/site-not-found/page";
import {
  Footer,
  FooterBrand,
} from "../../../../packages/ui/components/public/footer";

vi.mock("../../../../apps/donor/app/(public)/website-portal-link", () => ({
  NotFoundPortalLink: () => null,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function hrefsOf(html: string) {
  const document = new DOMParser().parseFromString(html, "text/html");

  return Array.from(document.querySelectorAll("a[href]"), (link) =>
    link.getAttribute("href"),
  );
}

describe("public footer", () => {
  it("links only to pages that exist, once each, and the Donor Portal only through the slot the website fills", () => {
    render(<Footer giving={<a href="/slot">Slot</a>} />);

    const hrefs = screen
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));

    expect(hrefs).toEqual([
      "/slot",
      "https://asymmetric.al/",
      "/privacy",
      "/terms",
      "/cookies",
      "/help/about",
    ]);
  });

  it("names only the Site it is given, by its name and initials, with no year and no other name", () => {
    render(<Footer brand={<FooterBrand name="Harbor Light Mission" />} />);
    const footer = screen.getByRole("contentinfo");
    expect(footer.textContent).toContain("Harbor Light Mission");
    expect(footer.textContent).toContain("HL");
    expect(footer.textContent).not.toMatch(/give ?hope|©|\b20\d\d\b/i);
  });

  it("names nobody when it is given no brand", () => {
    render(<Footer />);
    expect(screen.getByRole("contentinfo").textContent).not.toMatch(
      /give ?hope|©|\b20\d\d\b/i,
    );
  });
});

describe("the donor not-found pages", () => {
  it("the app's not-found page, which any name can show, links to the name's own root, never to a path an organization's name refuses", () => {
    expect(hrefsOf(renderToStaticMarkup(<GlobalNotFound />))).toEqual(["/"]);
  });

  it("the public not-found page carries no static link: its portal link streams in from the website's one helper", () => {
    expect(hrefsOf(renderToStaticMarkup(<PublicPageNotFound />))).toEqual([]);
  });

  it("the public not-found page clears retained Site header, menu and footer chrome inside the mounted public layout", async () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));

    const retained = {
      name: "Harbor Light Mission",
      menu: [{ label: "Worker Restricted", href: "/worker-restricted" }],
    };

    render(
      <SiteChromeProvider>
        <SiteNavbar site={retained} />
        <main>
          <PublicPageNotFound />
        </main>
        <footer>
          <SiteFooterBrandSlot initialName={retained.name} />
        </footer>
      </SiteChromeProvider>,
    );
    await waitFor(() => {
      expect(screen.getByRole("banner").textContent).not.toContain(
        "Worker Restricted",
      );
      expect(screen.getByRole("banner").textContent).not.toContain(
        "Harbor Light Mission",
      );
      expect(screen.getByRole("contentinfo").textContent).not.toContain(
        "Harbor Light Mission",
      );
    });
  });

  it("the Site's own not-found page has one heading and leads to the Site's home and nowhere else", () => {
    const html = renderToStaticMarkup(<SiteNotFound />);
    expect(hrefsOf(html)).toEqual(["/"]);
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(html).toContain("Page not found");
    expect(html).not.toMatch(/give ?hope|<main[\s>]/i);
  });

  it("the Site's not-found route always answers 404, blocking, noindex, under a title that names nobody", () => {
    expect(() => siteNotFoundRoute.default()).toThrow(
      expect.objectContaining({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }),
    );
    expect(siteNotFoundRoute.instant).toBe(false);
    expect(siteNotFoundRoute.metadata).toEqual({
      title: { absolute: "Page not found" },
      robots: { index: false },
    });
  });
});
