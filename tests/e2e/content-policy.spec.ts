import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";

import {
  describeViolation,
  expect,
  POLICY_REPORT_ROUTE,
  test,
} from "./helpers/content-policy";
import type {
  ContentPolicyRecorder,
  PolicyViolation,
  ReportEvidence,
} from "./helpers/content-policy";
import { sortViolations } from "./helpers/policy-violation";
import {
  signInAs,
  signsInThroughStub,
  TENANTS,
  tenantPath,
} from "./helpers/tenant-address";

import type { APIRequestContext, Page } from "@playwright/test";
import { z } from "zod";

declare global {
  interface Window {
    __locating?: string[];
  }
}

const STORAGE = process.env.E2E_SUPABASE_STUB_URL ?? "";
const ERROR_ADDRESS = process.env.NEXT_PUBLIC_SENTRY_DSN ?? "";
const ERROR_TUNNEL = "/api/monitoring";
const IMAGE = readFileSync("tests/e2e/fixtures/test-image.png");
const UNLAYER_SCRIPT = "https://editor.unlayer.com/embed.js*";
const UNLAYER_FRAME = "https://editor.unlayer.com/content-policy-proof";

const ANY_ORIGIN = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, PUT, POST, OPTIONS",
  "access-control-allow-headers": "*",
};

function requireBaseURL(baseURL: string | undefined): string {
  if (!baseURL) {
    throw new Error("Expected Playwright baseURL.");
  }

  return baseURL;
}

function onlyIn(project: string) {
  test.beforeEach(() => {
    test.skip(!signsInThroughStub, "Measured on a production build only");
    test.skip(test.info().project.name !== project, `${project} only`);
  });
}

async function serveStorage(page: Page) {
  await page.route(`${STORAGE}/storage/v1/**`, (route) => {
    const method = route.request().method();

    if (method === "OPTIONS") {
      return route.fulfill({ status: 204, headers: ANY_ORIGIN });
    }

    if (method === "GET") {
      return route.fulfill({
        status: 200,
        headers: ANY_ORIGIN,
        contentType: "image/png",
        body: IMAGE,
      });
    }

    return route.fulfill({ status: 200, headers: ANY_ORIGIN, json: {} });
  });
}

async function showsStorageImage(page: Page) {
  const loaded = await page.evaluate(async (source) => {
    const image = new Image();
    image.src = source;

    try {
      await image.decode();

      return true;
    } catch {
      return false;
    }
  }, `${STORAGE}/storage/v1/object/public/avatars/content-policy-proof.png`);

  expect(loaded).toBe(true);
}

async function showsAvatar(page: Page) {
  const avatar = page
    .getByTestId("account-menu")
    .locator(`img[src^="${STORAGE}/storage/v1/object/public/"]`);

  await expect(avatar).toBeVisible({ timeout: 30_000 });
  expect(
    await avatar.evaluate((image: HTMLImageElement) => image.naturalWidth),
  ).toBeGreaterThan(0);
}

async function uploadsToStorage(page: Page) {
  return await page.evaluate(async (address) => {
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

function admittedEvidence(evidence: ReportEvidence, own: string): boolean {
  if (evidence.origin === "null") {
    return evidence.site === "same-origin";
  }

  if (evidence.origin !== null) {
    return evidence.origin === own;
  }

  if (evidence.site !== null && evidence.site !== "same-origin") {
    return false;
  }

  if (evidence.referer !== null) {
    return new URL(evidence.referer).origin === own;
  }

  return evidence.site === "same-origin";
}

async function expectReportedOnly(
  contentPolicy: ContentPolicyRecorder,
  directive: string,
  blockedOrigin: string,
  page: Page,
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
  const own = new URL(page.url()).origin;
  const evidence = await contentPolicy.reportEvidence();
  console.log(
    `report evidence on ${new URL(page.url()).pathname}: ${JSON.stringify(evidence)}`,
  );
  expect(evidence.length).toBeGreaterThan(0);
  expect(evidence.filter((each) => !admittedEvidence(each, own))).toEqual([]);

  return evidence;
}

async function refusesReportsWithNoBody(
  request: APIRequestContext,
  baseURL: string,
) {
  const own = new URL(baseURL).origin;

  const body = JSON.stringify({
    "csp-report": {
      "effective-directive": "img-src",
      "blocked-uri": "https://cdn.example.test/x.png",
    },
  });

  const report = "application/csp-report";

  const cases = [
    [
      "another media type",
      "POST",
      { origin: own, "content-type": "text/plain" },
      body,
      415,
    ],
    [
      "another origin",
      "POST",
      { origin: "https://elsewhere.example.test", "content-type": report },
      body,
      403,
    ],
    [
      "a bearer and no origin",
      "POST",
      { authorization: "Bearer any-token", "content-type": report },
      body,
      403,
    ],
    [
      "a body over the limit",
      "POST",
      { origin: own, "content-type": report },
      "x".repeat(64 * 1024 + 1),
      413,
    ],
    ["another method", "GET", { origin: own }, undefined, 405],
  ] as const;

  for (const [label, method, headers, data, status] of cases) {
    const response = await request.fetch(POLICY_REPORT_ROUTE, {
      method,
      headers,
      data,
      maxRedirects: 0,
    });

    expect(response.status(), label).toBe(status);
    expect(await response.text(), label).toBe("");
  }

  return cases.length;
}

function recordLocating() {
  const geolocation = navigator.geolocation;
  const original = geolocation.getCurrentPosition.bind(geolocation);
  const seen: string[] = [];
  window.__locating = seen;
  geolocation.getCurrentPosition = (success, failure, options) =>
    original(
      (position) => {
        seen.push("position");
        success(position);
      },
      (error) => {
        seen.push(`error ${error.code}`);
        failure?.(error);
      },
      options,
    );
}

function locate() {
  return new Promise<string>((resolve) => {
    navigator.geolocation.getCurrentPosition(
      () => resolve("position"),
      (error) => resolve(`error ${error.code}`),
      { timeout: 10_000 },
    );
  });
}

const receivedListSchema = z.array(
  z.object({
    path: z.string(),
    query: z.string(),
    type: z.string().nullable(),
    visitorHeaders: z.array(z.string()),
    marker: z.string().nullable(),
  }),
);

function watchesErrorTraffic(page: Page) {
  const ingest = new URL(ERROR_ADDRESS).origin;
  const elsewhere: string[] = [];
  page.on("request", (sent) => {
    const { origin, hostname } = new URL(sent.url());

    if (
      origin === ingest ||
      hostname === "sentry.io" ||
      hostname.endsWith(".sentry.io")
    ) {
      elsewhere.push(origin);
    }
  });

  return { ingest, elsewhere };
}

async function capturesAnError(
  page: Page,
  request: APIRequestContext,
  { ingest, elsewhere }: ReturnType<typeof watchesErrorTraffic>,
) {
  const own = new URL(page.url()).origin;
  const marker = randomUUID();

  const receipts = async () =>
    receivedListSchema.parse(
      await (await request.get(`${ingest}/received`)).json(),
    );

  const before = (await receipts()).length;

  const tunnelled = page.waitForResponse(
    (response) =>
      response.url() === `${own}${ERROR_TUNNEL}` &&
      response.request().method() === "POST" &&
      (response.request().postData() ?? "").includes(marker),
    { timeout: 30_000 },
  );

  await page.evaluate((proof) => {
    setTimeout(() => {
      throw new Error(`content policy proof ${proof}`);
    }, 0);
  }, marker);
  const answer = await tunnelled;
  expect(answer.status()).toBe(200);
  expect((await answer.request().sizes()).responseBodySize).toBe(0);
  await expect
    .poll(
      async () =>
        (await receipts())
          .slice(before)
          .filter((entry) => entry.marker === marker),
      { timeout: 15_000 },
    )
    .toEqual([
      {
        path: "/api/1/envelope/",
        query: "?sentry_version=7&sentry_key=proof",
        type: "application/x-sentry-envelope",
        visitorHeaders: [],
        marker,
      },
    ]);
  expect(elsewhere).toEqual([]);

  return elsewhere;
}

async function tunnelRefusesWithNoBody(
  request: APIRequestContext,
  baseURL: string,
) {
  const own = new URL(baseURL).origin;

  const envelope = (dsn: string) =>
    `${JSON.stringify({ dsn })}\n{"type":"event"}\n{"message":"refused"}`;

  const cases = [
    [
      "another origin",
      "POST",
      { origin: "https://elsewhere.example.test" },
      envelope(ERROR_ADDRESS),
      403,
    ],
    [
      "a bearer and no origin",
      "POST",
      { authorization: "Bearer any-token" },
      envelope(ERROR_ADDRESS),
      403,
    ],
    [
      "another project's key",
      "POST",
      { origin: own },
      envelope("https://key@o1.ingest.us.sentry.io/2"),
      403,
    ],
    [
      "a body over the limit",
      "POST",
      { origin: own },
      "x".repeat(2 * 1024 * 1024 + 1),
      413,
    ],
    ["a body that is no envelope", "POST", { origin: own }, "x", 400],
    ["another method", "GET", { origin: own }, undefined, 405],
  ] as const;

  for (const [label, method, headers, data, status] of cases) {
    const response = await request.fetch(ERROR_TUNNEL, {
      method,
      headers,
      data,
      maxRedirects: 0,
    });

    expect(response.status(), label).toBe(status);
    expect(await response.text(), label).toBe("");
    expect(response.headers()["cache-control"], label).toBe("no-store");
  }

  return cases.length;
}

type StaticAssetCheck = { path: string; expectedBody: string | null };

async function refusesServiceWorkerRequests(
  request: APIRequestContext,
  entryPath: string,
  extraStaticPaths: readonly StaticAssetCheck[],
  redirectPath: string,
) {
  const entry = await request.fetch(entryPath, { maxRedirects: 0 });
  const html = await entry.text();
  const chunkMatch = /\/_next\/static\/[^"'\s)]+\.js/.exec(html);
  expect(
    chunkMatch,
    `expected a built /_next/static JS chunk in ${entryPath}`,
  ).not.toBeNull();

  if (!chunkMatch) {
    throw new Error(`expected a built /_next/static JS chunk in ${entryPath}`);
  }

  const staticChecks: StaticAssetCheck[] = [
    { path: chunkMatch[0], expectedBody: null },
    ...extraStaticPaths,
  ];

  for (const { path: assetPath, expectedBody } of staticChecks) {
    const ordinary = await request.fetch(assetPath, { maxRedirects: 0 });
    expect(ordinary.status(), `ordinary ${assetPath}`).toBe(200);

    if (expectedBody !== null) {
      expect(await ordinary.text(), `ordinary body ${assetPath}`).toContain(
        expectedBody,
      );
    }

    const refused = await request.fetch(assetPath, {
      headers: { "Service-Worker": "script" },
      maxRedirects: 0,
    });

    expect(refused.status(), `Service-Worker ${assetPath}`).toBe(403);
    expect(await refused.text(), `Service-Worker body ${assetPath}`).toBe("");
    expect(refused.headers()["cache-control"], assetPath).toBe("no-store");
    expect(refused.headers()["x-content-type-options"], assetPath).toBe(
      "nosniff",
    );
  }

  const ordinaryRedirect = await request.fetch(redirectPath, {
    maxRedirects: 0,
  });

  expect([307, 308], `ordinary redirect ${redirectPath}`).toContain(
    ordinaryRedirect.status(),
  );

  const refusedRedirect = await request.fetch(redirectPath, {
    headers: { "Service-Worker": "script" },
    maxRedirects: 0,
  });

  expect(refusedRedirect.status(), `Service-Worker ${redirectPath}`).toBe(403);
  expect(
    await refusedRedirect.text(),
    `Service-Worker body ${redirectPath}`,
  ).toBe("");
  expect(refusedRedirect.headers()["cache-control"], redirectPath).toBe(
    "no-store",
  );
  expect(
    refusedRedirect.headers()["x-content-type-options"],
    redirectPath,
  ).toBe("nosniff");

  return staticChecks.length;
}

type RawHttpResult = {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
};

function rawHttpGet(
  baseURL: string,
  rawPath: string,
  headers: Record<string, string> = {},
): Promise<RawHttpResult> {
  const target = new URL(baseURL);

  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: target.hostname,
        port: Number(target.port || (target.protocol === "https:" ? 443 : 80)),
        path: rawPath,
        method: "GET",
        headers,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf-8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body,
          });
        });
      },
    );

    req.on("error", reject);
    req.end();
  });
}

async function verifyNextTraversalOverRawHttp(
  baseURL: string,
  options: {
    entryPath: string;
    protectedPath: string;
    extraEncodedRefusals?: readonly string[];
    extraProtectedEscapes?: readonly string[];
  },
) {
  const entry = await rawHttpGet(baseURL, options.entryPath);
  const chunkMatch = /\/_next\/static\/chunks\/[^"'\s)]+\.js/.exec(entry.body);
  expect(
    chunkMatch,
    `expected built chunk in ${options.entryPath}`,
  ).not.toBeNull();

  if (!chunkMatch) {
    throw new Error(`expected built chunk in ${options.entryPath}`);
  }

  const canonicalChunk = chunkMatch[0];
  const chunkTail = canonicalChunk.slice("/_next/static/".length);

  const canonical = await rawHttpGet(baseURL, canonicalChunk);
  expect(canonical.status, canonicalChunk).toBe(200);

  for (const encodedPath of [
    "/_next/static/%252e%252e/chunks/a.js",
    "/_next/static/%2f/a.js",
    ...(options.extraEncodedRefusals ?? []),
  ]) {
    const refused = await rawHttpGet(baseURL, encodedPath);
    expect(refused.status, encodedPath).toBe(404);
    expect(refused.body, encodedPath).toBe("");
    expect(refused.headers["cache-control"], encodedPath).toBe("no-store");
    expect(refused.headers["x-content-type-options"], encodedPath).toBe(
      "nosniff",
    );
  }

  for (const escapePath of [
    `/_next/static/../..${options.protectedPath}`,
    `/_next/static/%2e%2e/%2e%2e${options.protectedPath}`,
    ...(options.extraProtectedEscapes ?? []),
  ]) {
    const escaped = await rawHttpGet(baseURL, escapePath);
    expect([307, 308], escapePath).toContain(escaped.status);
    expect(escaped.headers.location ?? "", escapePath).toContain("/login");
  }

  for (const internalEscape of [
    "/_next/static/../api/health",
    "/_next/static/%2e%2e/api/health",
  ]) {
    const res = await rawHttpGet(baseURL, internalEscape);
    expect(res.status, internalEscape).toBe(404);
  }

  const doubleSlash = await rawHttpGet(baseURL, `/_next/static//${chunkTail}`);
  expect(doubleSlash.status, "repeated slashes").toBe(308);
  expect(doubleSlash.headers.location).toBe(canonicalChunk);

  for (const inPlaceDot of [
    `/_next/static/./${chunkTail}`,
    `/_next/static/%2e/${chunkTail}`,
  ]) {
    const sw = await rawHttpGet(baseURL, inPlaceDot, {
      "Service-Worker": "script",
    });

    expect(sw.status, `Service-Worker ${inPlaceDot}`).toBe(403);
    expect(sw.body, `Service-Worker ${inPlaceDot}`).toBe("");
    expect(sw.headers["cache-control"], inPlaceDot).toBe("no-store");
    expect(sw.headers["x-content-type-options"], inPlaceDot).toBe("nosniff");
  }

  return canonicalChunk;
}

function donorExtraStaticPaths(): StaticAssetCheck[] {
  return process.env.CORE_SERVE_UNDER_PATHS === "1"
    ? [
        { path: "/maplibre/maplibre-gl-worker.mjs", expectedBody: null },
        {
          path: "/admin/_next/static/chunks/proof.js",
          expectedBody: "admin-static-proof",
        },
        {
          path: "/missionary/_next/static/chunks/proof.js",
          expectedBody: "missionary-static-proof",
        },
      ]
    : [{ path: "/maplibre/maplibre-gl-worker.mjs", expectedBody: null }];
}

test.describe("Mission Control on its production build", () => {
  onlyIn("admin-boneyard");

  test("the locations map loads its style, tiles and worker", async ({
    page,
    baseURL,
  }) => {
    await signInAs(page, "admin", "demoAdmin", requireBaseURL(baseURL));

    const style = page.waitForRequest(/basemaps\.cartocdn\.com/, {
      timeout: 60_000,
    });

    const worker = page.waitForEvent("worker", {
      predicate: (started) => started.url().includes("/maplibre/"),
      timeout: 60_000,
    });

    await page.goto(tenantPath(TENANTS.demo, "/mobilize/locations"));
    await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({
      timeout: 60_000,
    });
    await style;
    await worker;
  });

  test("the locations map finds the person's location, and no other page may ask for it", async ({
    page,
    baseURL,
  }) => {
    const originBase = requireBaseURL(baseURL);
    await page.context().grantPermissions(["geolocation"], {
      origin: new URL(originBase).origin,
    });
    await page
      .context()
      .setGeolocation({ latitude: 51.5072, longitude: -0.1276 });
    await page.addInitScript(recordLocating);
    await signInAs(page, "admin", "demoAdmin", originBase);
    await page.goto(tenantPath(TENANTS.demo, "/mobilize/locations"));
    await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({
      timeout: 60_000,
    });
    await page.getByRole("button", { name: "Find my location" }).click();
    await expect
      .poll(() => page.evaluate(() => window.__locating ?? []))
      .toEqual(["position"]);
    await page.goto(tenantPath(TENANTS.demo, "/"));
    expect(await page.evaluate(locate)).toBe("error 1");
  });

  test("every refusal of a report answers with no body", async ({
    request,
    baseURL,
  }) => {
    expect(
      await refusesReportsWithNoBody(request, requireBaseURL(baseURL)),
    ).toBe(5);
  });

  test("the PDF editor loads its script and its frame", async ({
    page,
    baseURL,
  }) => {
    const provider = readFileSync(
      "tests/e2e/fixtures/unlayer-document-provider.js",
      "utf-8",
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
    await signInAs(page, "admin", "demoAdmin", requireBaseURL(baseURL));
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

  test("the email preview renders visible sample content inside its sandboxed frame", async ({
    page,
    baseURL,
  }) => {
    await signInAs(page, "admin", "demoAdmin", requireBaseURL(baseURL));
    await page.goto(tenantPath(TENANTS.demo, "/email"));
    const preview = page.getByRole("button", { name: "Preview", exact: true });
    await expect(preview).toBeEnabled({ timeout: 60_000 });
    const editor = page.locator('[contenteditable="true"]').first();
    await expect(editor).toBeVisible();
    await editor.click();
    await page.keyboard.type("Email studio sandbox proof");
    await preview.click();
    const previewFrame = page.locator('iframe[title="Email preview"]');
    await expect(previewFrame).toBeVisible();
    await expect(previewFrame).toHaveAttribute("sandbox", "");
    await expect(
      page
        .frameLocator('iframe[title="Email preview"]')
        .getByText("Email studio sandbox proof"),
    ).toBeVisible();
  });

  test("the native PDF authoring preview renders visible sample content inside its sandboxed frame", async ({
    page,
    baseURL,
  }) => {
    await serveStorage(page);
    await signInAs(page, "admin", "demoAdmin", requireBaseURL(baseURL));
    await page.goto(tenantPath(TENANTS.demo, "/pdf"));

    const moreActions = page.getByRole("button", {
      name: "More PDF template actions",
    });

    await expect(moreActions).toBeVisible({ timeout: 60_000 });
    await moreActions.click();
    await page.getByRole("menuitem", { name: "New native document" }).click();

    const sourceField = page.getByRole("textbox", {
      name: "PDF template source",
    });

    const templateJson = await sourceField.inputValue();
    await sourceField.fill(
      templateJson.replaceAll(
        /https:\/\/assets\.example\.test\/[^"]+/g,
        `${STORAGE}/storage/v1/object/public/profiles/avatars/content-policy-proof.png`,
      ),
    );
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(page.getByText("Previewed with sample data")).toBeVisible({
      timeout: 60_000,
    });

    const nativeFrame = page.locator(
      'iframe[title="Native PDF authoring preview"]',
    );

    await expect(nativeFrame).toBeVisible();
    await expect(nativeFrame).toHaveAttribute("sandbox", "");

    const nativeBody = page
      .frameLocator('iframe[title="Native PDF authoring preview"]')
      .locator("body");

    await expect(nativeBody.getByText("Donation Receipt")).toBeVisible();
    await expect(nativeBody.getByText("Gift Summary")).toBeVisible();
  });

  test("refuses Service-Worker requests on static assets and redirects with 403", async ({
    request,
  }) => {
    expect(
      await refusesServiceWorkerRequests(
        request,
        "/login",
        [{ path: "/maplibre/maplibre-gl-worker.mjs", expectedBody: null }],
        "/mc",
      ),
    ).toBeGreaterThan(0);
  });

  test("refuses encoded /_next/ traversals and keeps dot-segment escapes inside proxy over raw HTTP", async ({
    baseURL,
  }) => {
    expect(
      await verifyNextTraversalOverRawHttp(requireBaseURL(baseURL), {
        entryPath: "/login",
        protectedPath: "/account",
      }),
    ).toMatch(/^\/_next\/static\//);
  });

  test("a captured error goes to the app's own address, which forwards it to the error address", async ({
    page,
    request,
    baseURL,
  }) => {
    test.skip(!ERROR_ADDRESS, "Built without an error address");
    const traffic = watchesErrorTraffic(page);
    await signInAs(page, "admin", "demoAdmin", requireBaseURL(baseURL));
    await page.goto(tenantPath(TENANTS.demo, "/"));
    expect(await capturesAnError(page, request, traffic)).toEqual([]);
  });

  test("every refusal of the error tunnel answers with no body", async ({
    request,
    baseURL,
  }) => {
    test.skip(!ERROR_ADDRESS, "Built without an error address");
    expect(
      await tunnelRefusesWithNoBody(request, requireBaseURL(baseURL)),
    ).toBe(6);
  });

  test("images and uploads reach Storage by path, and a database read is reported to the route", async ({
    page,
    baseURL,
    contentPolicy,
  }) => {
    await serveStorage(page);
    await signInAs(page, "admin", "demoAdmin", requireBaseURL(baseURL));
    await page.goto(tenantPath(TENANTS.demo, "/"));
    await showsStorageImage(page);
    expect(await uploadsToStorage(page)).toBe(200);
    expect(await contentPolicy.take()).toEqual([]);

    await readsDatabaseDirectly(page);
    await expectReportedOnly(
      contentPolicy,
      "connect-src",
      new URL(STORAGE).origin,
      page,
    );
  });
});

test.describe("the missionary workspace on its production build", () => {
  onlyIn("missionary-boneyard");

  test("the feed and the profile render the person's avatar from Storage, and an upload", async ({
    page,
    baseURL,
  }) => {
    await serveStorage(page);
    await signInAs(page, "missionary", "missionary", requireBaseURL(baseURL));
    await page.goto(tenantPath(TENANTS.demo, "/feed"));
    await expect(page.locator("main").first()).toBeVisible({ timeout: 60_000 });
    await showsAvatar(page);
    expect(await uploadsToStorage(page)).toBe(200);
    await page.goto(tenantPath(TENANTS.demo, "/profile"));
    await expect(page.locator("main").first()).toBeVisible({ timeout: 60_000 });
    await showsAvatar(page);
  });

  test("every refusal of a report answers with no body", async ({
    request,
    baseURL,
  }) => {
    expect(
      await refusesReportsWithNoBody(request, requireBaseURL(baseURL)),
    ).toBe(5);
  });

  test("a captured error goes to the app's own address, which forwards it to the error address", async ({
    page,
    request,
    baseURL,
  }) => {
    test.skip(!ERROR_ADDRESS, "Built without an error address");
    const traffic = watchesErrorTraffic(page);
    await signInAs(page, "missionary", "missionary", requireBaseURL(baseURL));
    await page.goto(tenantPath(TENANTS.demo, "/"));
    expect(await capturesAnError(page, request, traffic)).toEqual([]);
  });

  test("every refusal of the error tunnel answers with no body", async ({
    request,
    baseURL,
  }) => {
    test.skip(!ERROR_ADDRESS, "Built without an error address");
    expect(
      await tunnelRefusesWithNoBody(request, requireBaseURL(baseURL)),
    ).toBe(6);
  });

  test("a database read is reported to the route", async ({
    page,
    baseURL,
    contentPolicy,
  }) => {
    await signInAs(page, "missionary", "missionary", requireBaseURL(baseURL));
    await page.goto(tenantPath(TENANTS.demo, "/"));
    await readsDatabaseDirectly(page);
    expect(
      (
        await expectReportedOnly(
          contentPolicy,
          "connect-src",
          new URL(STORAGE).origin,
          page,
        )
      ).length,
    ).toBeGreaterThan(0);
  });

  test("refuses Service-Worker requests on static assets and redirects with 403", async ({
    request,
  }) => {
    expect(
      await refusesServiceWorkerRequests(
        request,
        "/login",
        [],
        "/ministry-updates",
      ),
    ).toBeGreaterThan(0);
  });

  test("refuses encoded /_next/ traversals and keeps dot-segment escapes inside proxy over raw HTTP", async ({
    baseURL,
  }) => {
    expect(
      await verifyNextTraversalOverRawHttp(requireBaseURL(baseURL), {
        entryPath: "/login",
        protectedPath: "/feed",
      }),
    ).toMatch(/^\/_next\/static\//);
  });
});

test.describe("the donor app on its production build", () => {
  onlyIn("donor-boneyard");

  test("a signed-out visitor sent from home and from checkout to sign-in sees a Storage image there", async ({
    page,
  }) => {
    await serveStorage(page);

    for (const path of ["/", "/checkout"]) {
      await page.goto(path);
      expect(new URL(page.url()).pathname, path).toBe("/login");
      await showsStorageImage(page);
    }
  });

  test("a report from a page that sends no referrer, the protected-link doorway, is admitted on what the browser sends", async ({
    page,
    contentPolicy,
  }) => {
    await serveStorage(page);
    await page.goto("/auth/link/content-policy-proof");
    expect(new URL(page.url()).pathname).toBe(
      "/auth/link/content-policy-proof",
    );
    await uploadsToStorage(page);
    await expectReportedOnly(
      contentPolicy,
      "connect-src",
      new URL(STORAGE).origin,
      page,
    );
  });

  test("every refusal of a report answers with no body", async ({
    request,
    baseURL,
  }) => {
    expect(
      await refusesReportsWithNoBody(request, requireBaseURL(baseURL)),
    ).toBe(5);
  });

  test("a captured error goes to the app's own address, which forwards it to the error address", async ({
    page,
    request,
  }) => {
    test.skip(!ERROR_ADDRESS, "Built without an error address");
    const traffic = watchesErrorTraffic(page);
    await page.goto("/");
    expect(await capturesAnError(page, request, traffic)).toEqual([]);
  });

  test("every refusal of the error tunnel answers with no body", async ({
    request,
    baseURL,
  }) => {
    test.skip(!ERROR_ADDRESS, "Built without an error address");
    expect(
      await tunnelRefusesWithNoBody(request, requireBaseURL(baseURL)),
    ).toBe(6);
  });

  test("an upload is reported, because the donor app sends none", async ({
    page,
    contentPolicy,
  }) => {
    await serveStorage(page);
    await page.goto("/");
    await uploadsToStorage(page);
    expect(
      (
        await expectReportedOnly(
          contentPolicy,
          "connect-src",
          new URL(STORAGE).origin,
          page,
        )
      ).length,
    ).toBeGreaterThan(0);
  });

  test("refuses Service-Worker requests on static assets and redirects with 403", async ({
    request,
  }) => {
    expect(
      await refusesServiceWorkerRequests(
        request,
        "/login",
        donorExtraStaticPaths(),
        "/home",
      ),
    ).toBeGreaterThan(0);
  });

  test("refuses encoded /_next/ traversals across root and dashboard prefixes over raw HTTP", async ({
    baseURL,
  }) => {
    expect(
      await verifyNextTraversalOverRawHttp(requireBaseURL(baseURL), {
        entryPath: "/login",
        protectedPath: "/donor-dashboard",
        extraEncodedRefusals: [
          "/admin/_next/static/%252e/chunks/a.js",
          "/missionary/_next/static/%252e/chunks/a.js",
        ],
        extraProtectedEscapes: [
          "/admin/_next/../../donor-dashboard",
          "/admin/_next/%2e%2e/%2e%2e/donor-dashboard",
          "/missionary/_next/../../donor-dashboard",
          "/missionary/_next/%2e%2e/%2e%2e/donor-dashboard",
        ],
      }),
    ).toMatch(/^\/_next\/static\//);
  });
});
