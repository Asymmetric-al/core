/** @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import GlobalNotFound from "../../../../apps/donor/app/global-not-found";
import PublicPageNotFound from "../../../../apps/donor/app/(public)/(solid)/not-found";
import { Footer } from "../../../../packages/ui/components/public/footer";

afterEach(cleanup);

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
});

describe("the donor not-found pages", () => {
  it("the app's not-found page, which any name can show, links to the name's own root, never to a path an organization's name refuses", () => {
    expect(hrefsOf(renderToStaticMarkup(<GlobalNotFound />))).toEqual(["/"]);
  });

  it("the public not-found page carries no static link: its portal link streams in from the website's one helper", () => {
    expect(hrefsOf(renderToStaticMarkup(<PublicPageNotFound />))).toEqual([]);
  });
});
