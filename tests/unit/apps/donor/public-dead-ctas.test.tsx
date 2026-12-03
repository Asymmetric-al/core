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
  it("links only to pages that exist, once each", () => {
    render(<Footer />);
    const hrefs = screen
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));
    expect(hrefs).toEqual([
      "/where-we-work",
      "/donor-dashboard",
      "https://asymmetric.al/",
      "/privacy",
      "/terms",
      "/cookies",
      "/help/about",
    ]);
  });
});

describe("the donor not-found pages", () => {
  it.each([
    ["the app's not-found page", GlobalNotFound],
    ["the public not-found page", PublicPageNotFound],
  ] as const)(
    "%s offers the donor portal, not a deleted page",
    (_name, Page) => {
      expect(hrefsOf(renderToStaticMarkup(<Page />))).toEqual([
        "/donor-dashboard",
      ]);
    },
  );
});
