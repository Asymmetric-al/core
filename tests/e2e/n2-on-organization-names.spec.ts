import { expect, test } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";

import { SESSION_ROOTS } from "../../packages/auth/organization-name";
import { proofReady } from "./helpers/n2-on";

test.skip(
  !proofReady() ||
    !process.env.N2_ON_OPERATIONS_URL ||
    !process.env.N2_ON_MISSIONARY_URL,
  "run through bun run test:e2e:n2-on",
);

const SELECTOR = "a".repeat(43);

const PAGES_UNDER_ROOTS = [
  "/forgot-password/reset",
  "/auth/callback",
  `/auth/link/${SELECTOR}`,
  "/auth/claim",
  "/invite/x",
  "/donor-dashboard/settings",
  "/admin/login",
  "/admin/register",
  "/admin/forgot-password",
  `/admin/auth/link/${SELECTOR}`,
  "/admin/web-studio",
  "/missionary/login",
  "/missionary/forgot-password",
  `/missionary/auth/link/${SELECTOR}`,
];

const ACCOUNT_APIS = [
  "/api/auth/session",
  "/api/auth/sign-in",
  "/api/auth/recovery",
  "/api/auth/registration",
  "/api/auth/email-change",
  "/api/profile",
  "/api/donor/portal",
  "/admin/api/admin/contributions",
  "/missionary/api/missionary/donors",
];

function organizationHost(): string {
  return new URL(process.env.N2_ON_BASE_URL ?? "").hostname;
}

async function ask(
  request: APIRequestContext,
  server: string,
  path: string,
  method: "GET" | "POST",
  hostname: string,
) {
  const url = new URL(path, server);

  const response = await request.fetch(url.href, {
    method,
    headers: { host: `${hostname}:${url.port}` },
    maxRedirects: 0,
    ...(method === "POST" && { data: {} }),
  });

  const headers = response.headers();

  return {
    path: `${method} ${path}`,
    status: response.status(),
    cacheControl: headers["cache-control"],
    cookie: headers["set-cookie"],
    location: headers.location,
    body: await response.text(),
  };
}

function refusalOf(path: string, method: "GET" | "POST") {
  return {
    path: `${method} ${path}`,
    status: 404,
    cacheControl: "no-store",
    cookie: undefined,
    location: undefined,
    body: "",
  };
}

test("an organization's name shows its public pages, and answers every sign-in, account and dashboard address with an empty 404: no cookie, no sign-in form", async ({
  page,
}) => {
  const open = await page.goto("/privacy");
  expect(open?.status(), "the organization's site answers").toBe(200);

  for (const path of [...SESSION_ROOTS, ...PAGES_UNDER_ROOTS]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(404);
    expect(response?.headers()["cache-control"], path).toBe("no-store");
    expect(new URL(page.url()).pathname, path).toBe(path);
    await expect(page.locator("form, input"), path).toHaveCount(0);
  }

  expect(await page.context().cookies()).toEqual([]);
});

test("on an organization's name the account APIs and the sign-in addresses refuse a read and a write alike", async ({
  request,
}) => {
  const front = `http://localhost:${new URL(process.env.N2_ON_BASE_URL ?? "").port}`;

  for (const path of [...SESSION_ROOTS, ...ACCOUNT_APIS]) {
    for (const method of ["GET", "POST"] as const) {
      expect(
        await ask(request, front, path, method, organizationHost()),
      ).toEqual(refusalOf(path, method));
    }
  }
});

for (const { app, server, base, api, onOwnName } of [
  {
    app: "admin",
    server: process.env.N2_ON_OPERATIONS_URL ?? "",
    base: "/admin",
    api: "/admin/api/admin/contributions",
    onOwnName: 200,
  },
  {
    app: "missionary",
    server: process.env.N2_ON_MISSIONARY_URL ?? "",
    base: "/missionary",
    api: "/missionary/api/missionary/donors",
    onOwnName: 403,
  },
]) {
  test(`the ${app} server asked directly under an organization's name refuses the same addresses`, async ({
    request,
  }) => {
    const own = await ask(request, server, `${base}/login`, "GET", "localhost");

    expect(own.status, "the refusal comes from the name").toBe(onOwnName);

    for (const path of [
      base,
      ...SESSION_ROOTS.map((root) => `${base}${root}`),
      `${base}/auth/link/${SELECTOR}`,
      `${base}/api/auth/session`,
      `${base}/api/auth/sign-in`,
      api,
    ]) {
      for (const method of ["GET", "POST"] as const) {
        expect(
          await ask(request, server, path, method, organizationHost()),
        ).toEqual(refusalOf(path, method));
      }
    }
  });
}
