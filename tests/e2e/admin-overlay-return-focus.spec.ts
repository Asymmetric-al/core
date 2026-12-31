import { expect, test } from "@playwright/test";
import type { Locator, Page, Response, Route } from "@playwright/test";

import { emptyFacets, partyList } from "./helpers/crm-party-list";
import { adminBaseURL } from "./base-urls";
import { installDemoSessionInBrowser } from "./helpers/install-demo-session";
import { hideNextDevOverlay } from "./helpers/next-dev-overlay";
import { demoTenantPath } from "./helpers/tenant-address";
import { buildPopulatedBodies } from "../../docs/qa/admin-workspaces-hillclimb/fixtures/crm-contrib-fixtures";
import { installModuleFixtures } from "../../docs/qa/admin-workspaces-hillclimb/fixtures/module-fixtures.mjs";

const bodies = buildPopulatedBodies();

type Dismissal = "Escape" | "Close button";

const dismissals: readonly Dismissal[] = ["Escape", "Close button"];

test.describe.configure({ timeout: 300_000 });

test.use({ reducedMotion: "no-preference" });

type Details = typeof bodies.details;

type DetailBody =
  | Details["GET /api/admin/crm/records/:recordId"][string]
  | Details["GET /api/admin/contribution-operations/:contributionId"][string];

function detailBody(pathname: string): DetailBody | undefined {
  const record = /^\/api\/admin\/crm\/records\/([^/]+)$/.exec(pathname)?.[1];

  if (record) {
    return bodies.details["GET /api/admin/crm/records/:recordId"][
      decodeURIComponent(record)
    ];
  }

  const gift = /^\/api\/admin\/contribution-operations\/([^/]+)$/.exec(
    pathname,
  )?.[1];

  if (gift) {
    return bodies.details[
      "GET /api/admin/contribution-operations/:contributionId"
    ][decodeURIComponent(gift)];
  }

  return undefined;
}

async function answerFixtureRead(route: Route): Promise<void> {
  const request = route.request();
  const { pathname } = new URL(request.url());

  if (pathname === "/api/admin/crm/parties") {
    await route.fulfill({
      json: partyList(bodies.endpoints["GET /api/admin/crm/records"].rows),
    });

    return;
  }

  if (pathname === "/api/admin/crm/parties/facets") {
    await route.fulfill({ json: emptyFacets });

    return;
  }

  const listBody = Object.entries(bodies.endpoints).find(
    ([key]) => key === `GET ${pathname}`,
  )?.[1];

  const body =
    request.method() === "GET" ? (listBody ?? detailBody(pathname)) : undefined;

  if (body) {
    await route.fulfill({ json: body });

    return;
  }

  await route.fallback();
}

test.beforeEach(async ({ context, page }) => {
  await hideNextDevOverlay(context);

  const session = await installDemoSessionInBrowser(
    page,
    "admin",
    adminBaseURL,
  );

  expect(session.ok).toBe(true);
  await installModuleFixtures(page);
  await page.route("**/api/admin/**", answerFixtureRead);
  await page.setViewportSize({ width: 1440, height: 900 });
});

async function firstRowOpener(page: Page): Promise<Locator> {
  const button = page
    .locator("table tbody tr")
    .first()
    .locator("[data-grid-row-primary]");

  await expect(button).toBeVisible({ timeout: 180_000 });

  return button;
}

function routeCommitted(page: Page, param: string): Promise<Response> {
  return page.waitForResponse((response) => {
    const headers = response.request().headers();
    const url = new URL(response.url());

    return (
      headers.rsc === "1" &&
      headers["next-router-prefetch"] === undefined &&
      url.searchParams.has("_rsc") &&
      !url.searchParams.has(param)
    );
  });
}

function nextFrames(page: Page) {
  return page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      }),
  );
}

async function dismiss(page: Page, how: Dismissal, closeName: string) {
  if (how === "Escape") {
    await page.keyboard.press("Escape");

    return;
  }

  const close = page.getByRole("button", { name: closeName, exact: true });
  await close.focus();
  await expect(close).toBeFocused();
  await page.keyboard.press("Enter");
}

async function expectFocusReturnsAndStays({
  page,
  opener,
  how,
  closeName,
  param,
}: {
  page: Page;
  opener: Locator;
  how: Dismissal;
  closeName: string;
  param: string;
}) {
  const committed = routeCommitted(page, param);
  await dismiss(page, how, closeName);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(opener).toBeFocused();
  await committed;
  await nextFrames(page);
  await expect(page).not.toHaveURL(new RegExp(`[?&]${param}=`), {
    timeout: 90_000,
  });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(opener).toBeFocused();
}

test.describe("Contribution details (KB-02)", () => {
  for (const how of dismissals) {
    test(`${how} returns focus to the gift row and keeps the address`, async ({
      page,
    }) => {
      await page.goto(
        new URL(demoTenantPath("/contributions?from=home"), adminBaseURL).href,
      );

      const opener = await firstRowOpener(page);
      await opener.focus();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(/[?&]gift=/, { timeout: 90_000 });

      await expect(
        page.getByRole("button", {
          name: "Close contribution details",
          exact: true,
        }),
      ).toBeVisible({ timeout: 60_000 });

      await expectFocusReturnsAndStays({
        page,
        opener,
        how,
        closeName: "Close contribution details",
        param: "gift",
      });

      expect(new URL(page.url()).searchParams.get("from")).toBe("home");
    });
  }
});

test.describe("CRM record details (KB-09)", () => {
  for (const how of dismissals) {
    test(`${how} returns focus to the record row and keeps the address`, async ({
      page,
    }) => {
      await page.goto(
        new URL(demoTenantPath("/crm?sort=displayName&dir=asc"), adminBaseURL)
          .href,
      );

      const opener = await firstRowOpener(page);
      await opener.focus();
      await page.keyboard.press("Enter");

      await expect(
        page.getByRole("button", {
          name: "Close CRM record details",
          exact: true,
        }),
      ).toBeFocused({ timeout: 60_000 });
      await expect(page).toHaveURL(/[?&]donor=/, { timeout: 90_000 });

      await expectFocusReturnsAndStays({
        page,
        opener,
        how,
        closeName: "Close CRM record details",
        param: "donor",
      });

      const params = new URL(page.url()).searchParams;
      expect(params.get("sort")).toBe("displayName");
      expect(params.get("dir")).toBe("asc");
    });
  }
});

test("CRM reopens a record after the address settles and returns focus again (KB-09)", async ({
  page,
}) => {
  await page.goto(
    new URL(demoTenantPath("/crm?sort=displayName&dir=asc"), adminBaseURL).href,
  );

  const opener = await firstRowOpener(page);

  const close = page.getByRole("button", {
    name: "Close CRM record details",
    exact: true,
  });

  for (const how of dismissals) {
    await opener.focus();
    await page.keyboard.press("Enter");
    await expect(close).toBeFocused({ timeout: 60_000 });
    await expect(page).toHaveURL(/[?&]donor=/, { timeout: 90_000 });

    await expectFocusReturnsAndStays({
      page,
      opener,
      how,
      closeName: "Close CRM record details",
      param: "donor",
    });

    const params = new URL(page.url()).searchParams;
    expect(params.get("sort")).toBe("displayName");
    expect(params.get("dir")).toBe("asc");
  }
});
