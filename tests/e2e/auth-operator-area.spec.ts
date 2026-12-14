import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { BrowserContext, Page, Request, Response } from "@playwright/test";
import { z } from "zod";

import {
  AUTH_MAIL_TENANT_ID,
  adminServerLogFile,
  createConfirmedUser,
  deleteUser,
  readAuthMailEnv,
  uniqueTestEmail,
  waitForHydratedForm,
  warmUpRoutes,
} from "./helpers/auth-mail";
import type { AuthMailEnv } from "./helpers/auth-mail";
import { readBrowserStores } from "./helpers/browser-stores";
import {
  operatorDocumentProblems,
  readFailedRequest,
} from "./helpers/operator-reads";
import type { OperatorNavigation, Read } from "./helpers/operator-reads";
import { withOwner } from "./helpers/request-scope-reads";
import { closePagesAfterFailure } from "./helpers/secret-pages";
import { totp, totpStep } from "./helpers/totp";

const env = readAuthMailEnv();
const ADMIN_PORT = Number(process.env.AUTH_MAIL_ADMIN_PORT || 3130);
const ADMIN_ORIGIN = `http://localhost:${ADMIN_PORT}`;
const UNLISTED_ORIGIN = `http://127.0.0.1:${ADMIN_PORT}`;
const AREA_ONLY = ["cdn-cache-control", "vercel-cdn-cache-control"] as const;
const VERIFIED = "Your session is verified with a second factor.";
const NOT_OPERATOR = "platform: the caller is not a platform operator";

const VOLATILE_HEADERS = new Set([
  "date",
  "connection",
  "keep-alive",
  "transfer-encoding",
]);

type Person = { userId: string; email: string; password: string };

const sessionCookieSchema = z.object({ access_token: z.string().optional() });

const operatorSessionResponseSchema = z.looseObject({
  operator_id: z.string().optional(),
  code: z.string().optional(),
  message: z.string().optional(),
});

const enrolResponseSchema = z.object({ qrCode: z.string().optional() });

function requireValue<T>(value: T | undefined | null, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label}.`);
  }

  return value;
}

test.use({ trace: "off", screenshot: "off", video: "off" });

let operator: Person | null = null;
let keeper: Person | null = null;
let outsider: Person | null = null;

async function createPerson(stack: AuthMailEnv, label: string, staff: boolean) {
  const email = uniqueTestEmail(`wp2c2a-${label}`);
  const password = `${label}-${randomUUID()}`;

  const userId = await createConfirmedUser(stack, {
    email,
    password,
    membership: staff
      ? { role: "staff", staffRole: "finance", tenantId: AUTH_MAIL_TENANT_ID }
      : { role: "donor" },
  });

  return { userId, email, password };
}

function operatorScript(
  stack: AuthMailEnv,
  action: "add" | "remove",
  person: Person,
  reason: string,
) {
  const run = spawnSync(
    process.execPath,
    [
      "scripts/platform/operators.mjs",
      action,
      "--user",
      person.userId,
      "--actor",
      "WP2c part 2a journey",
      "--reason",
      reason,
    ],
    {
      encoding: "utf-8",
      timeout: 60_000,
      env: {
        ...process.env,
        OPERATORS_DATABASE_URL: requireValue(stack.dbUrl, "stack.dbUrl"),
        OPERATORS_SUPABASE_PROJECT_REF: "",
      },
    },
  );

  expect(run.status, run.stderr).toBe(0);
  expect(JSON.parse(run.stdout.trim())).toMatchObject({
    action,
    user_id: person.userId,
    changed: true,
  });
}

function atOperatorArea(url: URL): boolean {
  return url.origin === ADMIN_ORIGIN && url.pathname === "/operator";
}

async function signIn(page: Page, person: Person) {
  const loginUrl = `${ADMIN_ORIGIN}/login?next=${encodeURIComponent("/operator")}`;

  for (let attempt = 1; attempt <= 5; attempt += 1) {
    let submitted = false;

    try {
      await page.goto(loginUrl);
      await waitForHydratedForm(page);
      await page.getByLabel("Email").fill(person.email, { timeout: 60_000 });
      await page
        .getByLabel("Password", { exact: true })
        .fill(person.password, { timeout: 60_000 });
      await page
        .getByRole("button", { name: "Sign in" })
        .click({ timeout: 60_000 });
      submitted = true;
      await page.waitForURL(atOperatorArea, { timeout: 60_000 });

      return;
    } catch {
      if (submitted && atOperatorArea(new URL(page.url()))) {
        return;
      }

      if (attempt === 5) {
        throw new Error(`sign-in for ${person.email} did not reach /operator`);
      }
    }
  }
}

async function enterCode(page: Page, label: string, code: string) {
  await page.getByRole("textbox", { name: label, exact: true }).click();
  await page.keyboard.type(code);
}

async function seriousViolations(page: Page): Promise<string[]> {
  await expect
    .poll(() => page.title(), {
      message:
        "the document never got a non-empty title, so axe would report document-title",
    })
    .toMatch(/\S/);

  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();

  return results.violations
    .filter((v) => v.impact === "critical" || v.impact === "serious")
    .map((v) => v.id);
}

function comparableHeaders(headers: Record<string, string>) {
  return Object.entries(headers)
    .filter(([name]) => !VOLATILE_HEADERS.has(name))
    .sort(([a], [b]) => (a < b ? -1 : 1));
}

function sessionAccessToken(
  cookies: Awaited<ReturnType<BrowserContext["cookies"]>>,
): string {
  const chunks = new Map<string, [number, string][]>();

  for (const cookie of cookies) {
    const match = /^(sb-.+-auth-token)(?:\.(\d+))?$/.exec(cookie.name);

    if (!match) {
      continue;
    }

    const cookieKey = requireValue(match[1], "auth cookie name");
    const parts = chunks.get(cookieKey) ?? [];
    parts.push([Number(match[2] ?? 0), cookie.value]);
    chunks.set(cookieKey, parts);
  }

  const [parts] = [...chunks.values()];

  if (!parts) {
    throw new Error("the browser holds no Supabase session cookie");
  }

  const joined = parts
    .sort(([a], [b]) => a - b)
    .map(([, value]) => value)
    .join("");

  const text = joined.startsWith("base64-")
    ? Buffer.from(joined.slice("base64-".length), "base64url").toString("utf-8")
    : decodeURIComponent(joined);

  const session = sessionCookieSchema.parse(JSON.parse(text));

  if (!session.access_token) {
    throw new Error("the session cookie holds no token");
  }

  return session.access_token;
}

async function operatorSessionCheck(stack: AuthMailEnv, token: string) {
  const response = await fetch(
    `${stack.supabaseUrl}/rest/v1/rpc/platform_operator_session`,
    {
      method: "POST",
      headers: {
        apikey: stack.anonKey,
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: "{}",
    },
  );

  return {
    status: response.status,
    json: operatorSessionResponseSchema.parse(await response.json()),
  };
}

async function storageSnapshot(
  page: Page,
): Promise<{ text: string; unreadable: string[] }> {
  const stores = await page.evaluate(readBrowserStores);
  const cookies = JSON.stringify(await page.context().cookies());

  return {
    text: `${JSON.stringify(stores)}\n${cookies}`,
    unreadable: stores.unreadable,
  };
}

async function ownerTextScan(stack: AuthMailEnv) {
  return await withOwner(stack, async (db) => {
    await db.query(`
      create or replace function pg_temp.operator_area_text_scan()
      returns table (place text, value text, unreadable boolean)
      language plpgsql
      as $scan$
      declare
        c record;
      begin
        for c in
          select n.nspname as schema_name, cl.relname as table_name, a.attname as column_name
          from pg_catalog.pg_attribute a
          join pg_catalog.pg_class cl on cl.oid = a.attrelid
          join pg_catalog.pg_namespace n on n.oid = cl.relnamespace
          where n.nspname in ('public', 'authz', 'private', 'platform')
            and cl.relkind in ('r', 'p')
            and a.attnum > 0
            and not a.attisdropped
            and a.atttypid in ('text'::regtype, 'varchar'::regtype, 'json'::regtype, 'jsonb'::regtype)
        loop
          begin
            return query execute format(
              'select %L::text, %I::text, false from %I.%I where %I::text ~* %L',
              c.schema_name || '.' || c.table_name || '.' || c.column_name,
              c.column_name, c.schema_name, c.table_name, c.column_name,
              '[a-z2-7]{16}|[a-z2-7]{4} [a-z2-7]{4} [a-z2-7]{4}|otpauth|svg|rect|path|%3c'
            );
          exception when insufficient_privilege then
            return query select c.schema_name || '.' || c.table_name || '.' || c.column_name, null::text, true;
          end;
        end loop;
      end
      $scan$;
    `);

    const columns = await db.query<{ count: number }>(`
      select count(*)::int as count
      from pg_catalog.pg_attribute a
      join pg_catalog.pg_class cl on cl.oid = a.attrelid
      join pg_catalog.pg_namespace n on n.oid = cl.relnamespace
      where n.nspname in ('public', 'authz', 'private', 'platform')
        and cl.relkind in ('r', 'p')
        and a.attnum > 0
        and not a.attisdropped
        and a.atttypid in ('text'::regtype, 'varchar'::regtype, 'json'::regtype, 'jsonb'::regtype)
    `);

    const rows = await db.query<{
      place: string;
      value: string | null;
      unreadable: boolean;
    }>(
      "select place, value, unreadable from pg_temp.operator_area_text_scan()",
    );

    return { columns: columns.rows[0]?.count ?? 0, rows: rows.rows };
  });
}

const ENROL_ROUTE = "/api/operator/mfa/enrol";

interface SecretForms {
  secret: string;
  grouped: string;
  uri: string;
  qrSlice: string;
}

function holds(text: string, forms: SecretForms): boolean {
  const upper = text.toUpperCase();

  return (
    upper.includes(forms.secret.toUpperCase()) ||
    upper.includes(forms.grouped.toUpperCase()) ||
    [
      forms.uri,
      encodeURIComponent(forms.uri),
      forms.qrSlice,
      encodeURIComponent(forms.qrSlice),
    ].some((form) => text.includes(form))
  );
}

function isOperatorRoute(url: URL): boolean {
  return url.pathname === "/operator";
}

function isExcludedByName(url: URL): boolean {
  return (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/_next/webpack-hmr") ||
    url.pathname.startsWith("/__nextjs") ||
    url.pathname === "/api/auth/signout"
  );
}

test.describe("AL-2675 WP2c part 2a, T6: the operator area in the browser", () => {
  test.beforeAll(async () => {
    const testInfo = test.info();
    test.skip(
      testInfo.project.name !== "auth-mail-admin",
      "runs once, on the admin project",
    );
    test.skip(
      !env?.dbUrl,
      "requires a local Supabase stack (bun run test:e2e:auth-mail)",
    );
    const stack = requireValue(env, "auth mail env");
    operator = await createPerson(stack, "operator", false);
    keeper = await createPerson(stack, "keeper", false);
    outsider = await createPerson(stack, "outsider", true);
    operatorScript(
      stack,
      "add",
      keeper,
      "WP2c part 2a journey: keeps the list non-empty",
    );
    operatorScript(
      stack,
      "add",
      operator,
      "WP2c part 2a journey: the operator",
    );
    await warmUpRoutes(ADMIN_ORIGIN, ["/login"]);
  });

  test.afterEach(
    async ({ page }, testInfo) =>
      await closePagesAfterFailure(testInfo, page.context()),
  );

  test.afterAll(async () => {
    const stack = env;

    if (!stack?.dbUrl) {
      return;
    }

    const people = [operator, keeper, outsider].filter(
      (person): person is Person => person !== null,
    );

    const ids = people.map((person) => person.userId);
    await withOwner(stack, async (db) => {
      await db.query(
        "delete from authz.platform_operators where user_id = any($1::uuid[])",
        [ids],
      );
      await db.query(
        "delete from public.audit_logs where resource_type = 'platform_operator' and resource_id = any($1::text[])",
        [ids],
      );
      await db.query(
        "delete from authz.memberships where user_id = any($1::uuid[])",
        [ids],
      );
    });

    for (const person of people) {
      await deleteUser(stack, person.userId);
    }
  });

  test("J3: a fresh visitor on the operations address is sent to sign-in, privately (D-18, AL-2671 N6 PR 1 fix round 1, R6: with the cookie module's one cache header)", async ({
    browser,
  }) => {
    const response = await fetch(`${ADMIN_ORIGIN}/operator`, {
      redirect: "manual",
    });

    expect(response.status).toBe(307);

    const location = new URL(
      requireValue(response.headers.get("location"), "redirect location"),
      ADMIN_ORIGIN,
    );

    expect(location.origin).toBe(ADMIN_ORIGIN);
    expect(`${location.pathname}${location.search}`).toBe(
      "/login?next=%2Foperator",
    );
    expect(response.headers.get("cache-control")).toBe(
      "private, no-cache, no-store, must-revalidate, max-age=0",
    );
    const context = await browser.newContext();

    try {
      const page = await context.newPage();
      await page.goto(`${ADMIN_ORIGIN}/operator`);
      await page.waitForURL(
        (url) =>
          url.pathname === "/login" &&
          url.searchParams.get("next") === "/operator",
      );
    } finally {
      await context.close();
    }
  });

  test("J5 and J8: an unlisted name of the same server answers 404 before sign-in, with none of the area's headers", async () => {
    for (const path of ["/operator", "/operator/zzz"]) {
      const response = await fetch(`${UNLISTED_ORIGIN}${path}`, {
        redirect: "manual",
      });

      expect(response.status, path).toBe(404);
      expect(await response.text(), path).toBe("");
      expect(response.headers.get("cache-control"), path).toBe("no-store");
      expect(response.headers.get("referrer-policy"), path).toBe(
        "strict-origin-when-cross-origin",
      );

      for (const name of AREA_ONLY) {
        expect(response.headers.get(name), `${path} ${name}`).toBeNull();
      }
    }
  });

  test("J2 and J8: a signed-in person who is not on the list gets the same empty 404 as any unknown area path, and Mission Control as before", async ({
    page,
  }) => {
    await signIn(page, requireValue(outsider, "outsider fixture"));

    const area = await page.request.get(`${ADMIN_ORIGIN}/operator`, {
      maxRedirects: 0,
    });

    const unknown = await page.request.get(`${ADMIN_ORIGIN}/operator/zzz`, {
      maxRedirects: 0,
    });

    expect(area.status()).toBe(404);
    expect(await area.text()).toBe("");
    expect(area.headers()["cache-control"]).toBe("no-store");
    expect(area.headers()["referrer-policy"]).toBe(
      "strict-origin-when-cross-origin",
    );

    for (const name of AREA_ONLY) {
      expect(area.headers()[name]).toBeUndefined();
    }

    expect(unknown.status()).toBe(404);
    expect(await unknown.text()).toBe("");
    expect(comparableHeaders(area.headers())).toEqual(
      comparableHeaders(unknown.headers()),
    );

    const home = await page.request.get(`${ADMIN_ORIGIN}/`, {
      maxRedirects: 0,
    });

    expect(home.status()).toBe(307);
    expect(
      new URL(
        requireValue(home.headers().location, "home redirect location"),
        ADMIN_ORIGIN,
      ).pathname,
    ).toBe(`/${AUTH_MAIL_TENANT_ID}`);
  });

  test("J1, J4, J6 (auth.mfa_factors, Auth's own store, excluded), J7 and J8: an operator enrols, is challenged later, and the key appears nowhere else (D-18, AL-2671 N6 PR 1: the second factor runs on Core's routes, so the key crosses one answer, /api/operator/mfa/enrol's, uncached, and no page script holds a session token)", async ({
    page,
  }) => {
    const stack = requireValue(env, "auth mail env");
    const operatorPerson = requireValue(operator, "operator fixture");
    const logFile = adminServerLogFile();
    expect(existsSync(logFile), "the admin server's log file exists").toBe(
      true,
    );
    const logAtStart = readFileSync(logFile, "utf-8");
    expect(logAtStart.split("\n").filter(Boolean).length).toBeGreaterThan(0);
    const logSizeAtStart = statSync(logFile).size;

    const reads: Promise<Read>[] = [];
    const responseWork: Promise<void>[] = [];
    const outgoing: { where: string; text: string }[] = [];

    const areaResponses: {
      status: number;
      headers: Record<string, string>;
    }[] = [];

    const consoleLines: string[] = [];
    let enrolQr = "";
    let enrolCacheControl = "";

    let navigation: OperatorNavigation = "enrolment";
    const documents = new WeakMap<Request, OperatorNavigation>();
    const openAdminRequests = new Map<Request, string>();
    page.on("console", (message) => consoleLines.push(message.text()));
    page.context().on("request", (request: Request) => {
      const url = new URL(request.url());

      if (url.origin !== ADMIN_ORIGIN) {
        return;
      }

      const where = `${request.method()} ${url.pathname}`;
      openAdminRequests.set(request, where);

      if (
        url.pathname === "/operator" &&
        request.method() === "GET" &&
        request.isNavigationRequest() &&
        request.resourceType() === "document" &&
        request.frame() === page.mainFrame()
      ) {
        documents.set(request, navigation);
      }

      outgoing.push({
        where,
        text: [
          request.url(),
          JSON.stringify(request.headers()),
          request.postDataBuffer()?.toString("utf-8") ?? "",
        ].join("\n"),
      });
    });
    page.context().on("requestfailed", (request: Request) => {
      const where = openAdminRequests.get(request);

      if (where === undefined) {
        return;
      }

      openAdminRequests.delete(request);
      reads.push(
        readFailedRequest(
          page.context().request,
          request,
          where,
          isOperatorRoute(new URL(request.url())),
        ).then((read) => ({ ...read, navigation: documents.get(request) })),
      );
    });
    page.context().on("requestfinished", (request: Request) => {
      const where = openAdminRequests.get(request);

      if (where === undefined) {
        return;
      }

      openAdminRequests.delete(request);
      const named = isOperatorRoute(new URL(request.url()));
      reads.push(
        (async (): Promise<Read> => {
          const response = await request.response();

          if (!response) {
            return { where, named, text: null, reason: "none" };
          }

          try {
            const headers = JSON.stringify(await response.allHeaders());
            const body = (await response.body()).toString("utf-8");

            return {
              where,
              named,
              navigation: documents.get(request),
              documentStatus: response.status(),
              text: `${headers}\n${body}`,
              reason: "",
            };
          } catch (error) {
            const reason =
              error instanceof Error
                ? (error.message.split("\n")[0] ?? "")
                : "";

            return { where, named, text: null, reason };
          }
        })(),
      );
    });
    page.context().on("response", (response: Response) => {
      const url = new URL(response.url());

      if (
        url.origin === ADMIN_ORIGIN &&
        url.pathname === "/operator" &&
        response.status() === 200
      ) {
        responseWork.push(
          (async () => {
            const headers = await response.allHeaders();
            areaResponses.push({ status: response.status(), headers });
          })(),
        );
      }

      if (
        url.origin === ADMIN_ORIGIN &&
        url.pathname === ENROL_ROUTE &&
        response.request().method() === "POST"
      ) {
        responseWork.push(
          (async () => {
            try {
              const json = enrolResponseSchema.parse(await response.json());
              const headers = await response.allHeaders();
              enrolQr = json.qrCode ?? enrolQr;
              enrolCacheControl = headers["cache-control"] ?? "";
            } catch {
              enrolCacheControl = "";
            }
          })(),
        );
      }
    });

    await signIn(page, operatorPerson);
    await page.waitForURL(`${ADMIN_ORIGIN}/operator`);
    await waitForHydratedForm(page);
    await expect(
      page.getByRole("heading", { level: 1, name: "Operator area" }),
    ).toBeVisible();
    expect((await page.reload())?.status()).toBe(200);
    await waitForHydratedForm(page);
    await page.getByRole("button", { name: "Set up an authenticator" }).click();

    const qrImage = page.getByRole("img", {
      name: "QR code for your authenticator app",
    });

    await expect(qrImage).toBeVisible();
    await expect
      .poll(
        () =>
          qrImage.evaluate(async (image: HTMLImageElement) => {
            try {
              await image.decode();

              return true;
            } catch {
              return false;
            }
          }),
        { message: "the QR image decodes" },
      )
      .toBe(true);

    const shownKey =
      (await page
        .getByRole("group", { name: "Key", exact: true })
        .locator("code")
        .textContent()) ?? "";

    const secret = shownKey.replaceAll(/\s/g, "");
    expect(/^[A-Z2-7]{16,}$/.test(secret), "the page shows a base32 key").toBe(
      true,
    );
    await expect.poll(() => enrolQr.length > 400).toBe(true);
    expect(enrolCacheControl).toContain("no-store");
    const svg = enrolQr.replace(/^data:image\/svg\+xml;utf-8,/, "").trim();
    const middle = Math.floor(svg.length / 2);

    const forms: SecretForms = {
      secret,
      grouped: (secret.match(/.{1,4}/g) ?? []).join(" "),
      uri: "otpauth://",
      qrSlice: svg.slice(middle - 80, middle + 80),
    };

    expect(forms.qrSlice, "a slice of the QR's SVG").toHaveLength(160);
    expect(await seriousViolations(page), "axe on enrolment").toEqual([]);
    const storageWhileEnrolling = await storageSnapshot(page);

    await enterCode(page, "Enter the 6-digit code from the app", totp(secret));
    const enrolledStep = totpStep();
    await page.getByRole("button", { name: "Verify and continue" }).click();
    await expect(page.getByText(VERIFIED)).toBeVisible();
    expect(await seriousViolations(page), "axe on the area").toEqual([]);

    await page.reload();
    await expect(page.getByText(VERIFIED)).toBeVisible();

    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL((url) => url.pathname === "/login");

    navigation = "challenge";
    await signIn(page, operatorPerson);
    await page.waitForURL(`${ADMIN_ORIGIN}/operator`);
    await waitForHydratedForm(page);
    await expect(page.getByText("Enter your code")).toBeVisible();
    expect((await page.reload())?.status()).toBe(200);
    await expect(page.getByText("Enter your code")).toBeVisible();
    expect(await seriousViolations(page), "axe on the challenge").toEqual([]);
    await expect
      .poll(() => totpStep(), { timeout: 45_000, intervals: [500] })
      .toBeGreaterThan(enrolledStep);
    await enterCode(page, "Enter your code", totp(secret));
    await page.getByRole("button", { name: "Verify", exact: true }).click();
    await expect(page.getByText(VERIFIED)).toBeVisible();

    expect(
      await page.evaluate(() => document.cookie),
      "a page script can read no session cookie",
    ).not.toMatch(/auth-token(?!-code-verifier)/);
    const token = sessionAccessToken(await page.context().cookies());
    const confirmed = await operatorSessionCheck(stack, token);
    expect(confirmed.status).toBe(200);
    expect(confirmed.json).toEqual({ operator_id: operatorPerson.userId });

    await Promise.all(responseWork);
    expect(areaResponses.length).toBeGreaterThan(0);

    for (const { headers } of areaResponses) {
      expect(headers["cache-control"]).toContain("no-store");
      expect(headers["cdn-cache-control"]).toBe("no-store");
      expect(headers["vercel-cdn-cache-control"]).toBe("no-store");
      expect(headers["referrer-policy"]).toBe("no-referrer");
    }

    operatorScript(stack, "remove", operatorPerson, "WP2c part 2a journey: J4");
    navigation = "delisting";
    const afterRemoval = await page.reload();
    expect(afterRemoval?.status()).toBe(404);
    const refused = await operatorSessionCheck(stack, token);
    expect(refused.status).toBe(403);
    expect(refused.json).toMatchObject({
      code: "42501",
      message: NOT_OPERATOR,
    });

    const storageAtEnd = await storageSnapshot(page);
    const seen = await Promise.all(reads);

    const stillOpen = [...openAdminRequests.entries()].map(
      ([request, where]) => ({ request, where }),
    );

    const namedUnread = [
      ...operatorDocumentProblems(seen),
      ...seen.flatMap((read) =>
        read.named && read.text === null && !read.noBrowserResponse
          ? [`${read.where} (${read.reason})`]
          : [],
      ),
      ...stillOpen.flatMap(({ request, where }) =>
        isOperatorRoute(new URL(request.url()))
          ? [`${where} (never finished)`]
          : [],
      ),
    ];

    const otherUnread = [
      ...seen.flatMap((read) =>
        !read.named && read.text === null ? [read.where] : [],
      ),
      ...stillOpen.map(({ where }) => where),
    ].filter((where) => {
      const path = where.slice(where.indexOf(" ") + 1);

      return !isExcludedByName(new URL(path, ADMIN_ORIGIN));
    });

    console.log(
      `[J6] ${seen.length} admin-origin responses (${seen.filter((read) => read.named).length} of /operator, ${seen.filter((read) => read.readAgain).length} of them aborted by the browser and read again; ${seen.filter((read) => read.noBrowserResponse).length} document navigations canceled before any response in ${
        seen
          .flatMap((read) => (read.noBrowserResponse ? [read.navigation] : []))
          .join(",") || "none"
      }), ${outgoing.length} admin-origin requests; unread outside the named exclusions: ${otherUnread.join(", ") || "none"}`,
    );
    expect(namedUnread, "operator responses that could not be read").toEqual(
      [],
    );
    expect(
      seen.filter((read) => read.named && read.text !== null).length,
    ).toBeGreaterThan(0);
    expect(
      seen.flatMap((read) =>
        read.text !== null && holds(read.text, forms) ? [read.where] : [],
      ),
      "admin-origin responses holding the key",
    ).toEqual([`POST ${ENROL_ROUTE}`]);
    expect(outgoing.length).toBeGreaterThan(0);
    expect(
      outgoing.flatMap((request) =>
        holds(request.text, forms) ? [request.where] : [],
      ),
      "admin-origin requests carrying the key",
    ).toEqual([]);
    expect(
      storageWhileEnrolling.unreadable,
      "browser stores that could not be read while enrolling",
    ).toEqual([]);
    expect(
      storageAtEnd.unreadable,
      "browser stores that could not be read at the end",
    ).toEqual([]);
    expect(
      holds(storageWhileEnrolling.text, forms),
      "browser storage while enrolling holds the key",
    ).toBe(false);
    expect(
      holds(storageAtEnd.text, forms),
      "browser storage at the end holds the key",
    ).toBe(false);
    expect(
      holds(consoleLines.join("\n"), forms),
      "a console message holds the key",
    ).toBe(false);
    const log = readFileSync(logFile, "utf-8");
    expect(statSync(logFile).size).toBeGreaterThan(logSizeAtStart);
    expect(holds(log, forms), "the admin server's log holds the key").toBe(
      false,
    );
    const scan = await ownerTextScan(stack);
    expect(scan.columns).toBeGreaterThan(0);
    expect(
      scan.rows.flatMap((row) => (row.unreadable ? [row.place] : [])),
      "columns the owner could not read",
    ).toEqual([]);
    expect(
      scan.rows.flatMap((row) =>
        row.value !== null && holds(row.value, forms) ? [row.place] : [],
      ),
      "database columns holding the key",
    ).toEqual([]);
  });
});
