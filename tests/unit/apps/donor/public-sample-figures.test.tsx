// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import path from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { siteConfigShared } from "../../../../packages/config/site-shared";
import { pageMetadata } from "../../../../packages/lib/seo/metadata";
import * as homeSections from "../../../../packages/ui/components/public/home-sections";

vi.mock("next/image", () => ({
  default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} />,
}));

afterEach(cleanup);

const SAMPLE = "Sample figures for this demo organization, not live totals.";
const repoRoot = path.resolve(__dirname, "../../../..");

describe("donor public site figures", () => {
  it("labels illustrative totals and links each featured missionary to their own public profile", () => {
    render(<homeSections.HomeStats />);
    expect(screen.getByText(SAMPLE)).toBeTruthy();
    cleanup();
    render(
      <homeSections.HomeFeatured
        workers={[
          {
            id: "missionary-one",
            title: "First missionary",
            location: "Bangkok, Thailand",
            image: "/sample.jpg",
            category: "Education",
          },
          {
            id: "missionary-two",
            title: "Second missionary",
            location: "Nairobi, Kenya",
            image: "/sample.jpg",
            category: "Health",
          },
        ]}
      />,
    );
    expect(screen.getByText(/sample missionary profiles/i)).toBeTruthy();
    for (const [name, id] of [
      ["First missionary", "missionary-one"],
      ["Second missionary", "missionary-two"],
    ]) {
      expect(screen.getByRole("link", { name }).getAttribute("href")).toBe(
        `/workers/${id}`,
      );
    }
    expect(
      screen
        .getByRole("link", { name: "View all missionaries" })
        .getAttribute("href"),
    ).toBe("/workers");
  });

  it("has no invented live activity", () => {
    expect("LiveTicker" in homeSections).toBe(false);
    const home = readFileSync(
      path.join(repoRoot, "apps/donor/app/(public)/(hero)/page.tsx"),
      "utf8",
    );
    expect(home).not.toMatch(/LiveTicker/);

    render(<homeSections.HomeMission />);
    expect(screen.queryByText(/Live Deployment/i)).toBeNull();
    expect(screen.queryByText(/Real-Time Data/i)).toBeNull();
    expect(screen.queryByText(/under 4 hours/i)).toBeNull();
  });
});

describe("public giving page previews", () => {
  it("describes the available card gift and preserves checkout privacy", () => {
    const ways = pageMetadata.waysToGive;
    expect(ways.description).toMatch(/one-time gift by card/i);
    expect(ways.openGraph?.description).toBe(ways.description);
    expect(JSON.stringify([ways.title, ways.description])).not.toMatch(
      /crypto|legacy giving/i,
    );
    const checkout = pageMetadata.checkout;
    expect(checkout.description).toMatch(/recipient and amount/i);
    expect(checkout.robots).toEqual({ index: false, follow: false });
    expect(JSON.stringify([checkout, siteConfigShared.keywords])).not.toMatch(
      /100%|tax.deductible|501c3/i,
    );
  });
});

describe("donor financials page", () => {
  it("labels its figures as samples and offers no documents it doesn't have", async () => {
    const { FinancialsPageClient } =
      await import("../../../../apps/donor/app/(public)/(hero)/financials/financials-client");
    render(<FinancialsPageClient />);
    expect(
      screen.getByText(
        "Sample figures and statements for this demo organization, not its real accounts.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /annual report/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /form 990/i })).toBeNull();
    expect(
      screen.getByText(
        "Annual reports and IRS filings aren’t published on this site yet.",
      ),
    ).toBeTruthy();
  });
});
