import { randomUUID } from "node:crypto";

import {
  fixturePerson,
  organizationLabel,
  signInAs,
  signsInThroughStub,
} from "./tenant-address";
import { PAYLOAD_DB_FAILURE_MARKERS } from "../lib/payload-db-failure";

import type { FixturePerson } from "./tenant-address";
import type { APIResponse, BrowserContext, Page } from "@playwright/test";

/**
 * Web Studio under its tenant cookie (plan 5.2; AL-2675, WP2b slice C).
 * Suites sign fixture people in as the tenant-address suites do: in
 * development through signed E2E bypass cookies, on a production build
 * through the Supabase stub (`E2E_SUPABASE_STUB_URL`).
 */

const STUB_URL = process.env.E2E_SUPABASE_STUB_URL ?? null;

export const WEB_STUDIO_COOKIE = "asym_web_studio_tenant";

export const NO_IDLE_CONNECTION = { connection: "close" };

const STUB_CONTROL_LIMIT_MS = 15_000;
const HYDRATION_LIMIT_MS = 90_000;
const DATABASE_CONFIGURATION_CARD = "Web Studio can’t open right now";

function stubAccessToken(userId: string, expiresAt: number) {
  return [
    { alg: "HS256", typ: "JWT" },
    {
      sub: userId,
      exp: expiresAt,
      aud: "authenticated",
      role: "authenticated",
      session_id: randomUUID(),
    },
  ]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .concat("stub-not-a-real-signature")
    .join(".");
}

/**
 * A stub session whose access token has already expired. With a refresh
 * token that names the person, the admin proxy refreshes it; with one the
 * stub does not know, the session has ended.
 */
export async function addExpiredStubSession(
  context: BrowserContext,
  baseURL: string,
  person: FixturePerson,
  { refreshable }: { refreshable: boolean },
) {
  const { userId } = fixturePerson(person);
  const expiresAt = Math.floor(Date.now() / 1000) - 3600;
  const session = {
    access_token: stubAccessToken(userId, expiresAt),
    refresh_token: refreshable
      ? `stub-refresh:${userId}`
      : "stub-revoked-refresh-token",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: expiresAt,
    user: {
      id: userId,
      aud: "authenticated",
      role: "authenticated",
      email: `${userId}@example.test`,
      app_metadata: { provider: "email", providers: ["email"] },
      user_metadata: {},
      created_at: "2026-11-17T00:00:00.000Z",
    },
  };
  const ref = new URL(STUB_URL!).hostname.split(".")[0];
  await context.addCookies([
    {
      name: `sb-${ref}-auth-token`,
      value: `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`,
      url: baseURL,
      sameSite: "Lax",
    },
  ]);
}

/** Changes the rows the stub serves, as revoking a membership changes the live rows. */
export async function stubControl(
  route: "reset" | "revoke",
  body: object = {},
) {
  const response = await fetch(new URL(`/__stub/${route}`, STUB_URL!), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(STUB_CONTROL_LIMIT_MS),
  });
  if (!response.ok) throw new Error(`stub ${route}: ${response.status}`);
}

export { fixturePerson, signInAs, signsInThroughStub };

/** The organization a Web Studio page was rendered for: its document scope. */
export async function webStudioScope(page: Page) {
  const marker = page.locator("[data-web-studio-scope]").first();
  return {
    tenant: await marker.getAttribute("data-web-studio-scope"),
    assignment: await marker.getAttribute("data-web-studio-assignment"),
  };
}

/** What a Web Studio document sends on a REST write: same-origin, and its scope. */
export async function writeHeaders(page: Page, origin: string) {
  const scope = await webStudioScope(page);
  return {
    origin: new URL(origin).origin,
    "x-asym-tenant": scope.tenant ?? "",
    "x-asym-assignment": scope.assignment ?? "",
  };
}

/** Picks an organization on the Web Studio chooser. */
export async function chooseOrganization(page: Page, tenantId: string) {
  const name = organizationLabel(tenantId);
  await page
    .getByRole("button", {
      // Named once, as every chooser option is (slice A, council A13).
      name: new RegExp(`^Open ${escape(name)}$`),
    })
    .click();
}

function escape(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Goes to the Web Studio chooser and picks an organization; lands on `next`. */
export async function switchOrganization(
  page: Page,
  baseURL: string,
  tenantId: string,
  next = "/web-studio",
) {
  await page.goto(
    `${baseURL}/web-studio/organization?next=${encodeURIComponent(next)}`,
  );
  const hydrated = page.waitForResponse(
    (response) => {
      if (
        new URL(response.url()).pathname !==
        "/web-studio/api/principal-links/me"
      ) {
        return false;
      }
      const from = response.request().headers()["referer"];
      return Boolean(from) && new URL(from!).pathname === next;
    },
    { timeout: HYDRATION_LIMIT_MS },
  );
  const unreachable = page
    .getByRole("heading", { name: DATABASE_CONFIGURATION_CARD })
    .or(
      page.getByText(
        new RegExp(PAYLOAD_DB_FAILURE_MARKERS.map(escape).join("|"), "i"),
      ),
    )
    .first()
    .waitFor({ timeout: HYDRATION_LIMIT_MS });
  try {
    await chooseOrganization(page, tenantId);
    await page.waitForURL((url) => url.pathname === next);
    await Promise.race([hydrated, unreachable]);
    await page.waitForLoadState("load");
    await page.waitForFunction(() => document.readyState === "complete");
  } finally {
    hydrated.catch(() => {});
    unreachable.catch(() => {});
  }
}

const EMPTY_RICH_TEXT = {
  root: {
    type: "root",
    children: [],
    direction: null,
    format: "",
    indent: 0,
    version: 1,
  },
};

async function json(response: APIResponse) {
  if (!response.ok()) {
    throw new Error(`${response.status()} ${await response.text()}`);
  }
  return response.json();
}

export async function siteOf(
  page: Pick<Page, "request">,
  baseURL: string,
  headers?: Record<string, string>,
) {
  const body = (await json(
    await page.request.get(
      `${baseURL}/web-studio/api/site-presentations?limit=1&depth=0&sort=id`,
      { headers: { ...headers, ...NO_IDLE_CONNECTION }, maxRetries: 1 },
    ),
  )) as { docs: Array<{ id: string }> };
  const site = body.docs[0]?.id;
  if (!site)
    throw new Error("The selected organization has no Site presentation.");
  return String(site);
}

/** Creates a draft page through Payload's REST routes, as the page's own document would. */
export async function createDraftPage(
  page: Page,
  baseURL: string,
  title: string,
) {
  const created = await json(
    await page.request.post(`${baseURL}/web-studio/api/pages?draft=true`, {
      headers: {
        ...(await writeHeaders(page, baseURL)),
        ...NO_IDLE_CONNECTION,
      },
      data: {
        title,
        slug: title.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        site: await siteOf(page, baseURL),
        family: "standard",
        _status: "draft",
        content: EMPTY_RICH_TEXT,
      },
    }),
  );
  return String(created.doc.id);
}

export async function labelSeededMedia(
  page: Page,
  baseURL: string,
  alt: string,
) {
  const body = (await json(
    await page.request.get(
      `${baseURL}/web-studio/api/media?limit=1&depth=0&sort=createdAt`,
      { headers: NO_IDLE_CONNECTION },
    ),
  )) as { docs: Array<{ id: string; alt: string }> };
  const record = body.docs[0];
  if (!record)
    throw new Error("The selected organization has no media record.");
  await json(
    await page.request.patch(`${baseURL}/web-studio/api/media/${record.id}`, {
      headers: {
        ...(await writeHeaders(page, baseURL)),
        ...NO_IDLE_CONNECTION,
      },
      data: { alt },
    }),
  );
  return { id: String(record.id), previousAlt: record.alt };
}

export async function restoreMediaAlt(
  page: Page,
  baseURL: string,
  id: string,
  alt: string,
) {
  return page.request.patch(`${baseURL}/web-studio/api/media/${id}`, {
    headers: { ...(await writeHeaders(page, baseURL)), ...NO_IDLE_CONNECTION },
    data: { alt },
  });
}

/** What a REST read returns now, for the documents whose field contains `stamp`. */
export async function restTitles(
  page: Page,
  baseURL: string,
  collection: "pages" | "media",
  stamp: string,
) {
  const field = collection === "pages" ? "title" : "alt";
  const response = await page.request.get(
    `${baseURL}/web-studio/api/${collection}?draft=true&depth=0&limit=50&where[${field}][like]=${encodeURIComponent(stamp)}`,
    { headers: NO_IDLE_CONNECTION },
  );
  const body = (await json(response)) as {
    docs: Array<Record<string, string>>;
  };
  return body.docs.map((doc) => doc[field]).sort();
}

export async function deleteDocument(
  page: Page,
  baseURL: string,
  collection: "pages",
  id: string,
  { maxRetries = 0 }: { maxRetries?: number } = {},
) {
  return page.request.delete(`${baseURL}/web-studio/api/${collection}/${id}`, {
    headers: { ...(await writeHeaders(page, baseURL)), ...NO_IDLE_CONNECTION },
    maxRetries,
  });
}
