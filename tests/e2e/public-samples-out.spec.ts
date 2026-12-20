import { expect, test } from "@playwright/test";
import type { Page, Response } from "@playwright/test";

import { installDemoSessionInBrowser } from "./helpers/install-demo-session";

const SAMPLE_ADDRESSES = [
  "/",
  "/about",
  "/faq",
  "/financials",
  "/ways-to-give",
  "/workers",
  "/where-we-work",
  "/workers/miss-001",
] as const;

const DELETED = new Set<string>(SAMPLE_ADDRESSES);

const MISSING_PAGE = "/missing-public-page-fixture";

const SIGNING_PREVIEW = "/sign/example";

const THE_APPLICATIONS_NOT_FOUND_PAGE = new Set<string>([
  ...SAMPLE_ADDRESSES.filter((path) => path !== "/"),
  MISSING_PAGE,
  SIGNING_PREVIEW,
]);

const LINKS_OF_THE_NOT_FOUND_PAGE = ["/"];

const GUEST_CHECKOUT_LINKS = [
  "/checkout?fund_id=40000000-0000-0000-0000-000000000001",
  "/checkout?missionary_id=20000000-0000-0000-0000-000000000001",
] as const;

const LEGAL_AND_HELP = [
  { path: "/privacy", heading: "Privacy Policy" },
  { path: "/terms", heading: "Terms of Service" },
  { path: "/cookies", heading: "Cookie Policy" },
  { path: "/help/about", heading: "About asymmetric.al" },
] as const;

const PUBLIC_PAGES_LEFT = [
  "/login",
  "/register",
  "/forgot-password",
  "/no-access",
  "/privacy",
  "/terms",
  "/cookies",
  "/help/about",
  MISSING_PAGE,
  ...SAMPLE_ADDRESSES,
] as const;

const PORTAL_PAGES = [
  "/donor-dashboard",
  "/donor-dashboard/feed",
  "/donor-dashboard/history",
  "/donor-dashboard/pledges",
  "/donor-dashboard/wallet",
  "/donor-dashboard/settings",
] as const;

function isDeletedPath(pathname: string): boolean {
  const path =
    pathname.length > 1 && pathname.endsWith("/")
      ? pathname.slice(0, -1)
      : pathname;

  return (
    DELETED.has(path) ||
    path.startsWith("/workers/") ||
    path === "/sign" ||
    path.startsWith("/sign/")
  );
}

async function linksToDeletedAddresses(page: Page): Promise<string[]> {
  const origin = new URL(page.url()).origin;

  const anchors = await page.locator("a[href]").evaluateAll((nodes) => {
    const readHrefAttribute = (element: Element) =>
      element.getAttribute("href");

    return nodes.flatMap((node) =>
      node instanceof HTMLAnchorElement
        ? [{ raw: readHrefAttribute(node) ?? "", resolved: node.href }]
        : [],
    );
  });

  return anchors.flatMap(({ raw, resolved }) => {
    if (raw.startsWith("#")) {
      return [];
    }

    const url = new URL(resolved);

    if (url.origin !== origin) {
      return [];
    }

    return isDeletedPath(url.pathname) ? [raw] : [];
  });
}

async function settle(page: Page) {
  await page.waitForLoadState("load");
  await expect(page.getByRole("heading").first()).toBeVisible();
  await expect(page.locator("#__next_error__")).toHaveCount(0);
}

async function expectRedirectResponse(
  response: Response | null,
): Promise<Response | null> {
  expect(response).not.toBeNull();

  if (!response) {
    throw new Error("Expected navigation response");
  }

  const redirect = response.request().redirectedFrom();
  expect(redirect).not.toBeNull();

  if (!redirect) {
    throw new Error("Expected redirected request");
  }

  return await redirect.response();
}

async function expectTheApplicationsNotFoundPage(
  page: Page,
  address: string,
  response: Response | null,
): Promise<number> {
  expect(response, address).not.toBeNull();

  if (!response) {
    throw new Error(`Expected response for ${address}`);
  }

  expect(response.request().redirectedFrom(), address).toBeNull();
  expect(new URL(page.url()).pathname, address).toBe(address);
  expect(response.status(), address).toBe(404);
  await expect(page, address).toHaveTitle("Not Found | Give Hope");
  const main = page.getByRole("main");
  await expect(
    main.getByRole("heading", { level: 1, name: "Page not found" }),
    address,
  ).toBeVisible();
  await expect(
    main.getByRole("link", { name: "Go to the home page" }),
    address,
  ).toHaveAttribute("href", "/");
  await expect(page.locator("#__next_error__")).toHaveCount(0);

  return response.status();
}

async function expectGuestCheckoutLanding(
  page: Page,
  link: string,
): Promise<string> {
  const landed = new URL(page.url());

  if (landed.pathname === "/login") {
    expect(landed.searchParams.get("next")).toBe(link);
    await expect(page.getByText(/sign in to finish your gift/i)).toBeVisible();

    return landed.pathname;
  }

  expect(`${landed.pathname}${landed.search}`).toBe(link);
  await expect(
    page.getByRole("heading", { level: 1, name: "Give" }),
  ).toBeVisible();

  return landed.pathname;
}

async function settlePublicPage(
  page: Page,
  pagePath: string,
  response: Response | null,
) {
  if (THE_APPLICATIONS_NOT_FOUND_PAGE.has(pagePath)) {
    await expectTheApplicationsNotFoundPage(page, pagePath, response);

    return;
  }

  await settle(page);
}

test("Core's donor root sends a signed-out visitor to sign-in", async ({
  page,
}) => {
  const first = await expectRedirectResponse(await page.goto("/"));
  expect(first?.status()).toBe(307);
  expect(first?.headers().location).toBe("/login");
  expect(first?.headers()["cache-control"]).toBe("no-store");
  expect(new URL(page.url()).pathname).toBe("/login");
  await expect(page.getByRole("heading", { name: "Sign In" })).toBeVisible();
});

test("Core's donor root sends a signed-in donor to the dashboard", async ({
  page,
}) => {
  const session = await installDemoSessionInBrowser(page, "donor");
  test.skip(
    !session.ok,
    `Donor demo session unavailable: POST /api/auth/demo-account returned ${session.status}.`,
  );
  const first = await expectRedirectResponse(await page.goto("/"));
  expect(first?.status()).toBe(307);
  expect(first?.headers().location).toBe("/donor-dashboard");
  expect(first?.headers()["cache-control"]).toBe("no-store");
  expect(new URL(page.url()).pathname).toBe("/donor-dashboard");
});

test.describe("the other sample addresses answer not found", () => {
  for (const address of THE_APPLICATIONS_NOT_FOUND_PAGE) {
    test(`${address} answers 404 with the application's not-found page, with no redirect, no error page and no sample content`, async ({
      page,
    }) => {
      const status = await expectTheApplicationsNotFoundPage(
        page,
        address,
        await page.goto(address),
      );

      expect(status).toBe(404);
    });
  }
});

test.describe("what must still answer", () => {
  test("the sign-in page answers as before", async ({ page }) => {
    const response = await page.goto("/login");
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: "Sign In" })).toBeVisible();
    await expect(page.locator("#__next_error__")).toHaveCount(0);
  });

  test("the donor portal sends a signed-out visitor to sign-in, as before", async ({
    page,
  }) => {
    await page.goto("/donor-dashboard");
    await page.waitForURL((url) => url.pathname === "/login");
    expect(new URL(page.url()).searchParams.get("next")).toBe(
      "/donor-dashboard",
    );
    await expect(page.getByRole("heading", { name: "Sign In" })).toBeVisible();
  });

  for (const link of GUEST_CHECKOUT_LINKS) {
    test(`guest checkout by the direct link ${link} answers as before`, async ({
      page,
    }) => {
      await page.goto(link);
      await page.waitForLoadState("load");
      await expect(page.locator("#__next_error__")).toHaveCount(0);
      const pathname = await expectGuestCheckoutLanding(page, link);
      expect(["/login", "/checkout"]).toContain(pathname);
    });
  }

  for (const { path, heading } of LEGAL_AND_HELP) {
    test(`${path} answers as before`, async ({ page }) => {
      const response = await page.goto(path);
      expect(response?.status()).toBe(200);
      expect(new URL(page.url()).pathname).toBe(path);
      await expect(
        page.getByRole("heading", { level: 1, name: heading }),
      ).toBeVisible();
      await expect(page.locator("#__next_error__")).toHaveCount(0);
    });
  }
});

test.describe("no page that is left links to a deleted address", () => {
  for (const path of PUBLIC_PAGES_LEFT) {
    test(`${path} links to no sample address`, async ({ page }) => {
      const response = await page.goto(path);
      await settlePublicPage(page, path, response);

      expect(await linksToDeletedAddresses(page)).toEqual(
        THE_APPLICATIONS_NOT_FOUND_PAGE.has(path)
          ? LINKS_OF_THE_NOT_FOUND_PAGE
          : [],
      );
    });
  }

  test("the signed-in portal's pages and account menu link to no sample address", async ({
    page,
  }) => {
    const session = await installDemoSessionInBrowser(page, "donor");
    test.skip(
      !session.ok,
      `Donor demo session unavailable: POST /api/auth/demo-account returned ${session.status}.`,
    );

    for (const path of PORTAL_PAGES) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(200);
      expect(new URL(page.url()).pathname).toBe(path);
      await settle(page);
      await expect(
        page.getByRole("button", { name: /^Account menu for / }),
      ).toBeVisible();
      await expect(page.getByRole("main")).toBeVisible();
      expect(await linksToDeletedAddresses(page), path).toEqual([]);
    }

    await page.goto("/donor-dashboard");
    await settle(page);
    await page.getByRole("button", { name: /^Account menu for / }).click();
    await expect(page.getByRole("menu")).toBeVisible();
    expect(await linksToDeletedAddresses(page)).toEqual([]);
  });
});
