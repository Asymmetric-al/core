import { signSiteChromeProof } from "@asym/auth/release-admission";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Metadata } from "next";
import type { ReactNode } from "react";

const R1 = "00000000-0000-4000-8000-0000000000a1";
const S1 = "00000000-0000-4000-8000-0000000000b1";
const GEN = 1;
const HOST = "site-a.localhost:3168";

const state = vi.hoisted(() => ({
  headers: new Headers(),
  site: null as unknown,
}));

const readPublicSite = vi.hoisted(() =>
  vi.fn(async (_host: string) => state.site),
);

vi.mock("next/headers", () => ({
  headers: async () => state.headers,
}));

vi.mock("@asym/auth/tenant-navigation", () => ({
  TenantLink: ({ children, ...props }: React.ComponentProps<"a">) => (
    <a data-policy-aware="" {...props}>
      {children}
    </a>
  ),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    ...rest
  }: {
    href: string;
    children: ReactNode;
    prefetch?: unknown;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@asym/api/cms/public", () => ({
  readPublicSite,
}));

const SITE = {
  name: "Harbor Light Mission",
  menu: [{ label: "About us", href: "/about-us" }],
  footerCredit: false,
  siteId: S1,
  generation: GEN,
};

async function liveHeaders(extra: Record<string, string> = {}) {
  const host = extra.host ?? HOST;
  const pathname = extra["x-asym-pathname"] ?? "/about-us";

  const stamp =
    extra["x-asym-site-chrome"] ??
    (await signSiteChromeProof(host, pathname)) ??
    "";

  return new Headers({
    host,
    "x-asym-release-id": R1,
    "x-asym-site-id": S1,
    "x-asym-name-generation": String(GEN),
    "x-asym-pathname": pathname,
    "x-asym-site-chrome": stamp,
    ...extra,
  });
}

async function composeWithPublicLayout(
  generateLeafMetadata: () => Promise<Metadata>,
): Promise<Metadata> {
  const layout = await import("../../../apps/donor/app/(public)/layout");
  const layoutMeta = await layout.generateMetadata();
  const leafMeta = await generateLeafMetadata();

  return { ...layoutMeta, ...leafMeta };
}

beforeEach(async () => {
  vi.stubEnv("PUBLIC_RELEASES_ENABLED", "true");
  vi.stubEnv("FRONT_STAMP_KEY", "test-site-chrome-signing-key-32b");
  state.headers = await liveHeaders();
  state.site = SITE;
  readPublicSite.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("public layout metadata separates Core's identity from organization hosts", () => {
  it("omits Core defaults and sets applicationName to the Site name on an organization host", async () => {
    const { generateMetadata } =
      await import("../../../apps/donor/app/(public)/layout");

    const metadata = await generateMetadata();
    expect(metadata.applicationName).toBe(SITE.name);

    for (const forbidden of [
      "keywords",
      "authors",
      "creator",
      "publisher",
      "twitter",
      "verification",
      "other",
      "category",
      "metadataBase",
      "manifest",
    ]) {
      expect(metadata).not.toHaveProperty(forbidden);
    }

    expect(metadata.openGraph).toEqual({
      type: "website",
      siteName: SITE.name,
    });
    expect(metadata.openGraph).not.toHaveProperty("images");
  });

  it("keeps Core's full metadata defaults on Core's own host without calling readPublicSite", async () => {
    const { siteConfig } = await import("@asym/config/site");

    const { generateMetadata } =
      await import("../../../apps/donor/app/(public)/layout");

    state.headers = new Headers({
      host: "localhost:3168",
      "x-asym-pathname": "/privacy",
    });
    const metadata = await generateMetadata();
    expect(readPublicSite).not.toHaveBeenCalled();
    expect(metadata.applicationName).toBe(siteConfig.name);
    expect(metadata.keywords).toEqual([...siteConfig.keywords]);
    expect(metadata.authors).toEqual([
      { name: siteConfig.name, url: siteConfig.url },
    ]);
    expect(metadata.creator).toBe(siteConfig.name);
    expect(metadata.publisher).toBe(siteConfig.name);
    expect(metadata.openGraph).toMatchObject({
      siteName: siteConfig.name,
      images: [expect.objectContaining({ url: siteConfig.ogImage })],
    });
    expect(metadata.twitter).toMatchObject({
      creator: siteConfig.social.twitter,
      images: [siteConfig.ogImage],
    });
    expect(metadata).toHaveProperty("verification");
    expect(metadata).toHaveProperty("other");
  });
});

describe("Y3: organization names stay neutral when PUBLIC_RELEASES_ENABLED is off", () => {
  it("gives an organization host neutral metadata and no footer credit while public releases are off", async () => {
    vi.stubEnv("PUBLIC_RELEASES_ENABLED", "false");
    state.headers = new Headers({
      host: HOST,
      "x-asym-pathname": "/privacy",
    });
    const chrome = await import("../../../apps/donor/app/(public)/site-chrome");
    const layout = await import("../../../apps/donor/app/(public)/layout");
    const { Footer } = await import("@asym/ui/components/public/footer");

    const metadata = await layout.generateMetadata();
    const headerHtml = renderToStaticMarkup(await chrome.SiteHeader());
    const brandHtml = renderToStaticMarkup(await chrome.SiteFooterBrand());

    const footerHtml = renderToStaticMarkup(
      <Footer credit={await chrome.SiteFooterCredit()} />,
    );

    expect(readPublicSite).not.toHaveBeenCalled();

    for (const forbidden of [
      "keywords",
      "authors",
      "creator",
      "publisher",
      "twitter",
      "verification",
      "other",
      "category",
      "metadataBase",
      "applicationName",
    ]) {
      expect(metadata).not.toHaveProperty(forbidden);
    }

    expect(metadata.openGraph).not.toHaveProperty("images");
    expect(headerHtml).not.toMatch(/give ?hope/i);
    expect(brandHtml).not.toMatch(/give ?hope/i);
    expect(footerHtml).not.toContain("https://asymmetric.al/");
  });

  it("keeps Core defaults and footer credit on Core's host while public releases are off", async () => {
    vi.stubEnv("PUBLIC_RELEASES_ENABLED", "false");
    state.headers = new Headers({
      host: "localhost:3168",
      "x-asym-pathname": "/privacy",
    });
    const { siteConfig } = await import("@asym/config/site");
    const chrome = await import("../../../apps/donor/app/(public)/site-chrome");
    const layout = await import("../../../apps/donor/app/(public)/layout");
    const { Footer } = await import("@asym/ui/components/public/footer");

    const metadata = await layout.generateMetadata();

    const footerHtml = renderToStaticMarkup(
      <Footer credit={await chrome.SiteFooterCredit()} />,
    );

    expect(readPublicSite).not.toHaveBeenCalled();
    expect(metadata.applicationName).toBe(siteConfig.name);
    expect(metadata.keywords).toEqual([...siteConfig.keywords]);
    expect(footerHtml).toContain("https://asymmetric.al/");
  });
});

describe("Y4: legal and checkout leaves carry no Core social image on organization hosts", () => {
  it("strips Core social card images and identity from privacy and checkout on an organization host", async () => {
    const privacy =
      await import("../../../apps/donor/app/(public)/(solid)/privacy/page");

    const checkout =
      await import("../../../apps/donor/app/(public)/(solid)/checkout/page");

    const privacyMeta = await composeWithPublicLayout(privacy.generateMetadata);
    expect(privacyMeta.title).toEqual({ absolute: "Privacy Policy" });
    expect(privacyMeta.applicationName).toBe(SITE.name);
    expect(privacyMeta.openGraph).not.toHaveProperty("images");
    expect(privacyMeta.twitter).not.toHaveProperty("images");
    expect(privacyMeta.twitter).not.toHaveProperty("creator");
    expect(JSON.stringify(privacyMeta)).not.toMatch(/og-image.png|give ?hope/i);

    const checkoutMeta = await composeWithPublicLayout(
      checkout.generateMetadata,
    );

    expect(checkoutMeta.title).toEqual({ absolute: "Complete Your Donation" });
    expect(checkoutMeta.applicationName).toBe(SITE.name);
    expect(checkoutMeta.referrer).toBe("no-referrer");
    expect(checkoutMeta.robots).toEqual({ index: false, follow: false });
    expect(checkoutMeta.openGraph).not.toHaveProperty("images");
    expect(checkoutMeta.twitter).not.toHaveProperty("images");
    expect(checkoutMeta.twitter).not.toHaveProperty("creator");
    expect(JSON.stringify(checkoutMeta)).not.toMatch(
      /og-image.png|give ?hope/i,
    );
  });

  it("keeps Core social preview image and Twitter creator on Core's host for privacy and checkout", async () => {
    const { siteConfig } = await import("@asym/config/site");
    state.headers = new Headers({
      host: "localhost:3168",
      "x-asym-pathname": "/privacy",
    });

    const privacy =
      await import("../../../apps/donor/app/(public)/(solid)/privacy/page");

    const checkout =
      await import("../../../apps/donor/app/(public)/(solid)/checkout/page");

    const privacyMeta = await composeWithPublicLayout(privacy.generateMetadata);
    expect(privacyMeta.openGraph).toMatchObject({
      images: [expect.objectContaining({ url: siteConfig.ogImage })],
    });
    expect(privacyMeta.twitter).toMatchObject({
      images: [siteConfig.ogImage],
      creator: siteConfig.social.twitter,
    });

    const checkoutMeta = await composeWithPublicLayout(
      checkout.generateMetadata,
    );

    expect(checkoutMeta.referrer).toBe("no-referrer");
    expect(checkoutMeta.openGraph).toMatchObject({
      images: [expect.objectContaining({ url: siteConfig.ogImage })],
    });
    expect(checkoutMeta.twitter).toMatchObject({
      images: [siteConfig.ogImage],
      creator: siteConfig.social.twitter,
    });
  });
});

describe("Y5: Core routes outside the public group keep Core defaults on Core's host and stay neutral on org hosts", () => {
  it("composes Core metadata defaults on login and the dashboard layout on Core's host", async () => {
    const { siteConfig } = await import("@asym/config/site");
    state.headers = new Headers({
      host: "localhost:3168",
      "x-asym-pathname": "/login",
    });
    const login = await import("../../../apps/donor/app/(auth)/login/page");

    const dashboardGroup =
      await import("../../../apps/donor/app/(dashboard)/layout");

    const dashboardLeaf =
      await import("../../../apps/donor/app/(dashboard)/donor-dashboard/layout");

    const loginMeta = await login.generateMetadata();
    expect(loginMeta.metadataBase).toEqual(new URL(siteConfig.url));
    expect(loginMeta.keywords).toEqual([...siteConfig.keywords]);
    expect(loginMeta.creator).toBe(siteConfig.name);
    expect(loginMeta.publisher).toBe(siteConfig.name);
    expect(loginMeta.openGraph).toMatchObject({
      siteName: siteConfig.name,
      images: [expect.objectContaining({ url: siteConfig.ogImage })],
    });
    expect(loginMeta.twitter).toMatchObject({
      creator: siteConfig.social.twitter,
      images: [siteConfig.ogImage],
    });
    expect(loginMeta).toHaveProperty("verification");
    expect(loginMeta).toHaveProperty("other");

    const dashboardMeta: Metadata = {
      ...(await dashboardGroup.generateMetadata()),
      ...dashboardLeaf.metadata,
    };

    expect(dashboardMeta.metadataBase).toEqual(new URL(siteConfig.url));
    expect(dashboardMeta.title).toEqual({
      default: `${siteConfig.name} | ${siteConfig.tagline}`,
      template: `%s | ${siteConfig.name}`,
    });
    expect(dashboardMeta.keywords).toEqual([...siteConfig.keywords]);
    expect(dashboardMeta.openGraph).toMatchObject({
      siteName: siteConfig.name,
      images: [expect.objectContaining({ url: siteConfig.ogImage })],
    });
    expect(dashboardMeta.twitter).toMatchObject({
      creator: siteConfig.social.twitter,
      images: [siteConfig.ogImage],
    });
    expect(dashboardMeta.robots).toMatchObject({ index: false, follow: false });
  });

  it("keeps login and the dashboard layout neutral on an organization host", async () => {
    state.headers = new Headers({
      host: HOST,
      "x-asym-pathname": "/login",
    });
    const login = await import("../../../apps/donor/app/(auth)/login/page");

    const dashboardGroup =
      await import("../../../apps/donor/app/(dashboard)/layout");

    const loginMeta = await login.generateMetadata();
    const dashboardMeta = await dashboardGroup.generateMetadata();

    for (const meta of [loginMeta, dashboardMeta]) {
      for (const forbidden of [
        "metadataBase",
        "keywords",
        "authors",
        "creator",
        "publisher",
        "openGraph",
        "twitter",
        "verification",
        "other",
        "applicationName",
      ]) {
        expect(meta).not.toHaveProperty(forbidden);
      }
    }
  });

  it("keeps /no-access metadata neutral on an organization host and keeps Core defaults on Core's host", async () => {
    const { siteConfig } = await import("@asym/config/site");

    const noAccess =
      (await import("../../../apps/donor/app/no-access/page")) as {
        generateMetadata?: () => Promise<Record<string, unknown>>;
        metadata?: Record<string, unknown>;
      };

    expect(typeof noAccess.generateMetadata).toBe("function");
    expect(noAccess.metadata).toBeUndefined();

    state.headers = new Headers({
      host: HOST,
      "x-asym-pathname": "/no-access",
    });
    const orgMeta = await noAccess.generateMetadata!();
    expect(orgMeta).toEqual({
      title: "No access",
      description: "Your account does not have permission to view this page.",
    });

    for (const forbidden of [
      "metadataBase",
      "keywords",
      "authors",
      "creator",
      "publisher",
      "openGraph",
      "twitter",
      "verification",
      "other",
      "category",
      "applicationName",
    ]) {
      expect(orgMeta).not.toHaveProperty(forbidden);
    }

    state.headers = new Headers({
      host: "localhost:3168",
      "x-asym-pathname": "/no-access",
    });
    const coreMeta = await noAccess.generateMetadata!();
    expect(coreMeta.title).toBe(`No access | ${siteConfig.name}`);
    expect(coreMeta.applicationName).toBe(siteConfig.name);
    expect(coreMeta.openGraph).toMatchObject({ siteName: siteConfig.name });
  });
});
