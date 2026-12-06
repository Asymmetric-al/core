import { readFileSync } from "node:fs";

import {
  describeViolation,
  expect,
  test,
  type ContentPolicyRecorder,
  type PolicyViolation,
} from "./helpers/content-policy";
import { sortViolations } from "./helpers/policy-violation";
import {
  signInAs,
  signsInThroughStub,
  TENANTS,
  tenantPath,
} from "./helpers/tenant-address";

import type { Page } from "@playwright/test";

const STORAGE = process.env.E2E_SUPABASE_STUB_URL ?? "";
const ERROR_ADDRESS = process.env.NEXT_PUBLIC_SENTRY_DSN ?? "";
const IMAGE = readFileSync("tests/e2e/fixtures/test-image.png");
const UNLAYER_SCRIPT = "https://editor.unlayer.com/embed.js*";
const UNLAYER_FRAME = "https://editor.unlayer.com/content-policy-proof";
const ANY_ORIGIN = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, PUT, POST, OPTIONS",
  "access-control-allow-headers": "*",
};

function onlyIn(project: string) {
  test.beforeEach(({}, testInfo) => {
    test.skip(!signsInThroughStub, "Measured on a production build only");
    test.skip(testInfo.project.name !== project, `${project} only`);
  });
}

async function serveStorage(page: Page) {
  await page.route(`${STORAGE}/storage/v1/**`, (route) =>
    route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers: ANY_ORIGIN })
      : route.request().method() === "GET"
        ? route.fulfill({
            status: 200,
            headers: ANY_ORIGIN,
            contentType: "image/png",
            body: IMAGE,
          })
        : route.fulfill({ status: 200, headers: ANY_ORIGIN, json: {} }),
  );
}

async function showsStorageImage(page: Page) {
  const loaded = await page.evaluate(async (source) => {
    const image = new Image();
    image.src = source;
    return image.decode().then(
      () => true,
      () => false,
    );
  }, `${STORAGE}/storage/v1/object/public/avatars/content-policy-proof.png`);
  expect(loaded).toBe(true);
}

async function uploadsToStorage(page: Page) {
  return page.evaluate(async (address) => {
    const response = await fetch(address, {
      method: "PUT",
      body: new Blob(["proof"], { type: "image/png" }),
    }).catch(() => null);
    return response?.status ?? 0;
  }, `${STORAGE}/storage/v1/object/upload/sign/media/content-policy-proof.png?token=proof`);
}

async function readsDatabaseDirectly(page: Page) {
  await page.evaluate(async (address) => {
    await fetch(address).catch(() => null);
  }, `${STORAGE}/rest/v1/profiles?select=id`);
}

async function expectReportedOnly(
  contentPolicy: ContentPolicyRecorder,
  directive: string,
  blockedOrigin: string,
) {
  const seen: PolicyViolation[] = [];
  await expect
    .poll(
      async () => {
        seen.push(...(await contentPolicy.take()));
        return sortViolations(seen, directive, blockedOrigin).seenBy;
      },
      { timeout: 15_000 },
    )
    .toEqual(["page", "report"]);
  expect(
    sortViolations(seen, directive, blockedOrigin).others.map(
      describeViolation,
    ),
  ).toEqual([]);
  expect(new Set(await contentPolicy.reportsAnswered())).toEqual(
    new Set([204]),
  );
}

async function capturesAnError(page: Page) {
  const origin = new URL(ERROR_ADDRESS).origin;
  await page.route(`${origin}/**`, (route) =>
    route.fulfill({ status: 200, headers: ANY_ORIGIN, json: {} }),
  );
  const sent = page.waitForRequest(
    (request) => request.url().startsWith(`${origin}/api/`),
    { timeout: 30_000 },
  );
  await page.evaluate(() => {
    setTimeout(() => {
      throw new Error("content policy proof");
    }, 0);
  });
  await sent;
}

test.describe("Mission Control on its production build", () => {
  onlyIn("admin-boneyard");

  test("the locations map loads its style, tiles and worker", async ({
    page,
    baseURL,
  }) => {
    await signInAs(page, "admin", "demoAdmin", baseURL!);
    const style = page.waitForRequest(/basemaps\.cartocdn\.com/, {
      timeout: 60_000,
    });
    const worker = page.waitForEvent("worker", {
      predicate: (started) => /\/maplibre\//.test(started.url()),
      timeout: 60_000,
    });
    await page.goto(tenantPath(TENANTS.demo, "/mobilize/locations"));
    await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({
      timeout: 60_000,
    });
    await style;
    await worker;
  });

  test("the PDF editor loads its script and its frame", async ({
    page,
    baseURL,
  }) => {
    const provider = readFileSync(
      "tests/e2e/fixtures/unlayer-document-provider.js",
      "utf8",
    );
    const frame = `const createEditor = window.unlayer.createEditor;
window.unlayer.createEditor = (options) => {
  const frame = document.createElement("iframe");
  frame.title = "Document editor frame";
  frame.src = ${JSON.stringify(UNLAYER_FRAME)};
  document.getElementById(options.id).append(frame);
  return createEditor(options);
};`;
    await page.route(UNLAYER_SCRIPT, (route) =>
      route.fulfill({
        contentType: "application/javascript",
        body: `${provider}\n${frame}`,
      }),
    );
    await page.route(UNLAYER_FRAME, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>Document editor</title><p>editor</p>",
      }),
    );
    await signInAs(page, "admin", "demoAdmin", baseURL!);
    await page.goto(tenantPath(TENANTS.demo, "/pdf"));
    await expect(
      page.getByRole("textbox", { name: "Document content" }),
    ).toBeVisible({ timeout: 60_000 });
    await expect(
      page
        .frameLocator('iframe[title="Document editor frame"]')
        .getByText("editor"),
    ).toBeVisible();
  });

  test("the email preview renders its frame", async ({ page, baseURL }) => {
    await signInAs(page, "admin", "demoAdmin", baseURL!);
    await page.goto(tenantPath(TENANTS.demo, "/email"));
    const preview = page.getByRole("button", { name: "Preview", exact: true });
    await expect(preview).toBeEnabled({ timeout: 60_000 });
    await preview.click();
    await expect(page.locator('iframe[title="Email preview"]')).toBeVisible();
  });

  test("a captured error is sent to the error address", async ({
    page,
    baseURL,
  }) => {
    test.skip(!ERROR_ADDRESS, "Built without an error address");
    await signInAs(page, "admin", "demoAdmin", baseURL!);
    await page.goto(tenantPath(TENANTS.demo, "/"));
    await capturesAnError(page);
  });

  test("images and uploads reach Storage by path, and a database read is reported to the route", async ({
    page,
    baseURL,
    contentPolicy,
  }) => {
    await serveStorage(page);
    await signInAs(page, "admin", "demoAdmin", baseURL!);
    await page.goto(tenantPath(TENANTS.demo, "/"));
    await showsStorageImage(page);
    expect(await uploadsToStorage(page)).toBe(200);
    expect(await contentPolicy.take()).toEqual([]);

    await readsDatabaseDirectly(page);
    await expectReportedOnly(
      contentPolicy,
      "connect-src",
      new URL(STORAGE).origin,
    );
  });
});

test.describe("the missionary workspace on its production build", () => {
  onlyIn("missionary-boneyard");

  test("the feed and the profile render with a Storage image and an upload", async ({
    page,
    baseURL,
  }) => {
    await serveStorage(page);
    await signInAs(page, "missionary", "missionary", baseURL!);
    await page.goto(tenantPath(TENANTS.demo, "/feed"));
    await expect(page.locator("main").first()).toBeVisible({ timeout: 60_000 });
    await showsStorageImage(page);
    expect(await uploadsToStorage(page)).toBe(200);
    await page.goto(tenantPath(TENANTS.demo, "/profile"));
    await expect(page.locator("main").first()).toBeVisible({ timeout: 60_000 });
    await showsStorageImage(page);
  });

  test("a captured error is sent to the error address", async ({
    page,
    baseURL,
  }) => {
    test.skip(!ERROR_ADDRESS, "Built without an error address");
    await signInAs(page, "missionary", "missionary", baseURL!);
    await page.goto(tenantPath(TENANTS.demo, "/"));
    await capturesAnError(page);
  });

  test("a database read is reported to the route", async ({
    page,
    baseURL,
    contentPolicy,
  }) => {
    await signInAs(page, "missionary", "missionary", baseURL!);
    await page.goto(tenantPath(TENANTS.demo, "/"));
    await readsDatabaseDirectly(page);
    await expectReportedOnly(
      contentPolicy,
      "connect-src",
      new URL(STORAGE).origin,
    );
  });
});

test.describe("the donor app on its production build", () => {
  onlyIn("donor-boneyard");

  test("the home and checkout pages render with a Storage image", async ({
    page,
  }) => {
    await serveStorage(page);
    await page.goto("/");
    await showsStorageImage(page);
    await page.goto("/checkout");
    await showsStorageImage(page);
  });

  test("a captured error is sent to the error address", async ({ page }) => {
    test.skip(!ERROR_ADDRESS, "Built without an error address");
    await page.goto("/");
    await capturesAnError(page);
  });

  test("an upload is reported, because the donor app sends none", async ({
    page,
    contentPolicy,
  }) => {
    await serveStorage(page);
    await page.goto("/");
    await uploadsToStorage(page);
    await expectReportedOnly(
      contentPolicy,
      "connect-src",
      new URL(STORAGE).origin,
    );
  });
});
