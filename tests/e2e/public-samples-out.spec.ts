import { expect, test, type Page, type Response } from "@playwright/test";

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

const REFUSED_BY_THE_DONOR_PROXY = new Set<string>([
  "/workers",
  "/workers/miss-001",
]);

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
  "/missing-public-page-fixture",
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
  const anchors = await page.locator("a[href]").evaluateAll((nodes) =>
    nodes.map((node) => ({
      raw: node.getAttribute("href") ?? "",
      resolved: (node as HTMLAnchorElement).href,
    })),
  );
  return anchors.flatMap(({ raw, resolved }) => {
    if (raw.startsWith("#")) return [];
    const url = new URL(resolved);
    if (url.origin !== origin) return [];
    return isDeletedPath(url.pathname) ? [raw] : [];
  });
}

async function settle(page: Page) {
  await page.waitForLoadState("load");
  await expect(page.getByRole("heading").first()).toBeVisible();
  await expect(page.locator("#__next_error__")).toHaveCount(0);
}

async function expectRefusedByTheDonorProxy(
  page: Page,
  address: string,
  response: Response | null,
) {
  expect(response, address).not.toBeNull();
  expect(response!.request().redirectedFrom(), address).toBeNull();
  expect(new URL(page.url()).pathname, address).toBe(address);
  expect(response!.status(), address).toBe(404);
  expect(response!.headers()["cache-control"], address).toBe("no-store");
  expect(await response!.text(), address).toBe("");
  await expect(page.locator("#__next_error__")).toHaveCount(0);
}

test("Core's donor root sends a signed-out visitor to sign-in", async ({
  page,
}) => {
  const response = await page.goto("/");
  expect(response).not.toBeNull();
  const redirect = response!.request().redirectedFrom();
  expect(redirect).not.toBeNull();
  const first = await redirect!.response();
  expect(first?.status()).toBe(307);
  expect(first?.headers()["location"]).toBe("/login");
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
  const response = await page.goto("/");
  expect(response).not.toBeNull();
  const redirect = response!.request().redirectedFrom();
  expect(redirect).not.toBeNull();
  const first = await redirect!.response();
  expect(first?.status()).toBe(307);
  expect(first?.headers()["location"]).toBe("/donor-dashboard");
  expect(first?.headers()["cache-control"]).toBe("no-store");
  expect(new URL(page.url()).pathname).toBe("/donor-dashboard");
});

test.describe("the other sample addresses answer not found", () => {
  for (const address of SAMPLE_ADDRESSES.filter((path) => path !== "/")) {
    if (REFUSED_BY_THE_DONOR_PROXY.has(address)) {
      test(`${address} answers the donor proxy's empty 404, with no redirect, no error page and no sample content`, async ({
        page,
      }) => {
        await expectRefusedByTheDonorProxy(
          page,
          address,
          await page.goto(address),
        );
      });
      continue;
    }
    test(`${address} answers the app's own not-found page, with no redirect and no error page`, async ({
      page,
    }) => {
      const response = await page.goto(address);
      expect(response).not.toBeNull();
      expect(response!.request().redirectedFrom()).toBeNull();
      expect(new URL(page.url()).pathname).toBe(address);
      await expect(
        page.getByRole("heading", { level: 1, name: "Page not found" }),
      ).toBeVisible();
      await expect(page.locator("#__next_error__")).toHaveCount(0);
      if (response!.status() !== 404) {
        expect(response!.status()).toBe(200);
        await expect(
          page.locator('meta[name="robots"][content="noindex"]').first(),
        ).toBeAttached();
      }
    });
  }

  test("the sample signing preview answers not found, with no redirect", async ({
    page,
  }) => {
    const response = await page.goto("/sign/example");
    expect(response).not.toBeNull();
    expect(response!.request().redirectedFrom()).toBeNull();
    expect(response!.status()).toBe(404);
  });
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
      const landed = new URL(page.url());
      if (landed.pathname === "/login") {
        expect(landed.searchParams.get("next")).toBe(link);
        await expect(
          page.getByText(/sign in to finish your gift/i),
        ).toBeVisible();
        return;
      }
      expect(`${landed.pathname}${landed.search}`).toBe(link);
      await expect(
        page.getByRole("heading", { level: 1, name: "Give" }),
      ).toBeVisible();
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
      if (REFUSED_BY_THE_DONOR_PROXY.has(path)) {
        await expectRefusedByTheDonorProxy(page, path, response);
      } else {
        await settle(page);
      }
      expect(await linksToDeletedAddresses(page)).toEqual([]);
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
      await page.waitForLoadState("networkidle");
      expect(await linksToDeletedAddresses(page), path).toEqual([]);
    }
    await page.goto("/donor-dashboard");
    await settle(page);
    await page.getByRole("button", { name: /^Account menu for / }).click();
    await expect(page.getByRole("menu")).toBeVisible();
    expect(await linksToDeletedAddresses(page)).toEqual([]);
  });
});
