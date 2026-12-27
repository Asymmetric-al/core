import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import type { APIResponse, Page, Request, Route } from "@playwright/test";

import {
  AUTH_MAIL_TENANT_ID,
  createConfirmedUser,
  deleteUser,
  liveSessionCookies,
  readAuthMailEnv,
  uniqueTestEmail,
  waitForEditableField,
  waitForHydratedControl,
  waitForHydratedForm,
  warmUpRoutes,
} from "./helpers/auth-mail";
import type { AuthMailMembership } from "./helpers/auth-mail";
import {
  createPerson,
  deletePerson,
  SEEDED,
  SEEDED_PASSWORD,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";
import { buildTenantPrefix } from "../../packages/auth/tenant-address";

declare global {
  interface Window {
    noteSeen?: (text: string) => void;
  }
}

const TENANT_HOME = buildTenantPrefix(AUTH_MAIL_TENANT_ID, null);

type SurfaceConfig = {
  membership: AuthMailMembership;
  homePath: string;
  settings?: string;
  securityTab?: boolean;
};

const SURFACES = new Map<string, SurfaceConfig>([
  [
    "auth-mail-donor",
    {
      membership: { role: "donor" },
      homePath: "/donor-dashboard",
      settings: "/donor-dashboard/settings",
      securityTab: true,
    },
  ],
  [
    "auth-mail-admin",
    {
      membership: {
        role: "staff",
        staffRole: "finance",
        tenantId: AUTH_MAIL_TENANT_ID,
      },
      homePath: TENANT_HOME,
    },
  ],
  [
    "auth-mail-missionary",
    {
      membership: { role: "missionary", tenantId: AUTH_MAIL_TENANT_ID },
      homePath: TENANT_HOME,
      settings: `${TENANT_HOME}/settings`,
    },
  ],
]);

const env = readAuthMailEnv();
const PASSWORD = "n6 session cookie phrase";
const SESSION = /^sb-[^.]+-auth-token(?:\.\d+)?$/;

const SIGNED_OUT_HERE =
  "You signed out in this browser. Unsaved changes on open pages were not kept.";

function signedOutNotice(page: Page) {
  return page.getByText(SIGNED_OUT_HERE).filter({ visible: true });
}

test.beforeAll(async () => {
  const { project } = test.info();
  const surface = SURFACES.get(project.name);

  if (env && surface && project.use.baseURL) {
    await warmUpRoutes(project.use.baseURL, [
      "/login",
      surface.homePath,
      ...(surface.settings ? [surface.settings] : []),
    ]);
  }
});

async function signIn(page: Page, email: string, password = PASSWORD) {
  await page.goto("/login");
  await waitForHydratedForm(page);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

function requireSurfaceRun(projectName: string, baseURL: string | undefined) {
  const surface = SURFACES.get(projectName);
  test.skip(!surface, "Runs only under playwright.auth-mail.config.ts.");
  test.skip(!env, "Needs a local Supabase stack.");
  test.skip(!baseURL, "Needs project baseURL.");

  if (!surface || !env || !baseURL) {
    throw new Error("Expected skipped auth-mail surface context.");
  }

  return { surface, stackEnv: env, originBaseURL: baseURL };
}

function requireSettingsRun(projectName: string, baseURL: string | undefined) {
  const run = requireSurfaceRun(projectName, baseURL);
  test.skip(
    !run.surface.settings,
    "Mission Control's pages carry no Sign out other devices button.",
  );

  if (!run.surface.settings) {
    throw new Error("Expected skipped settings path.");
  }

  return { ...run, settingsPath: run.surface.settings };
}

function requireAdminRun(projectName: string, baseURL: string | undefined) {
  test.skip(projectName !== "auth-mail-admin", "Mission Control only.");
  test.skip(!env, "Needs a local Supabase stack.");
  test.skip(!baseURL, "Needs project baseURL.");

  if (!env || !baseURL) {
    throw new Error("Expected skipped admin auth-mail context.");
  }

  return { stackEnv: env, originBaseURL: baseURL };
}

function alternateLoopbackHost(hostname: string): string {
  return hostname === "localhost" ? "127.0.0.1" : "localhost";
}

function requireSignalCookieValue(
  jar: { name: string; value: string; httpOnly: boolean }[],
): string {
  const signal = jar.find((cookie) => cookie.name === "asym-session");
  expect(signal?.httpOnly).toBe(false);
  expect(signal?.value).toMatch(/^[A-Za-z0-9_-]{22}$/);

  if (!signal) {
    throw new Error("Expected asym-session cookie.");
  }

  return signal.value;
}

async function openSecurityTabIfNeeded(page: Page, surface: SurfaceConfig) {
  if (surface.securityTab) {
    await page.getByRole("tab", { name: /security/i }).click();
  }
}

async function verifyAgedSessionOutcome(
  page: Page,
  surface: SurfaceConfig,
  originBaseURL: string,
  res: APIResponse,
) {
  if (surface.membership.role !== "staff") {
    expect(res.status()).toBe(200);

    return;
  }

  expect(res.status()).toBe(307);
  expect(res.headers()["cache-control"]).toContain("no-store");
  const location = res.headers().location;
  expect(location).toBeTruthy();

  if (!location) {
    throw new Error("Expected redirect location for aged staff session.");
  }

  expect(new URL(location, originBaseURL).origin).toBe(
    new URL(originBaseURL).origin,
  );
  expect(new URL(location, originBaseURL).pathname).toBe("/login");
  expect(await liveSessionCookies(page)).toEqual([]);
}

function isUsersReadRequest(request: Request): boolean {
  return (
    request.method() === "GET" &&
    new URL(request.url()).pathname.endsWith("/api/admin/users")
  );
}

test("signed in, no page script can read the session: the cookie is HttpOnly, SameSite=Lax, Path=/ and host-only (on loopback HTTP, so without Secure or __Host-, which the unit suite proves over HTTPS), the page sees only the opaque tab signal, and the person and profile come from Core's route (AL-2671 N6 PR 1)", async ({
  page,
  baseURL,
}, testInfo) => {
  const { surface, stackEnv, originBaseURL } = requireSurfaceRun(
    testInfo.project.name,
    baseURL,
  );

  const email = uniqueTestEmail(`n6-cookie-${surface.membership.role}`);

  const userId = await createConfirmedUser(stackEnv, {
    email,
    password: PASSWORD,
    membership: surface.membership,
  });

  const requests: Request[] = [];
  page.on("request", (request) => requests.push(request));

  try {
    await signIn(page, email);
    await expect(page).toHaveURL(
      new URL(surface.homePath, originBaseURL).toString(),
    );

    const sessionAnswer = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith("/api/auth/session"),
    );

    await page.reload();
    await waitForHydratedForm(page);
    await sessionAnswer;

    const visible = await page.evaluate(() => document.cookie);
    expect(visible).not.toMatch(/auth-token(?!-code-verifier)/);
    expect(visible).not.toContain(userId);
    expect(visible).not.toContain(email);

    const jar = await page.context().cookies();
    const session = jar.filter((cookie) => SESSION.test(cookie.name));
    expect(session.length).toBeGreaterThan(0);

    for (const cookie of session) {
      expect(cookie.httpOnly, cookie.name).toBe(true);
      expect(cookie.sameSite, cookie.name).toBe("Lax");
      expect(cookie.path, cookie.name).toBe("/");
      expect(cookie.domain.startsWith("."), cookie.name).toBe(false);
      expect(cookie.secure, cookie.name).toBe(false);
    }

    const here = new URL(originBaseURL);
    const otherHost = new URL(originBaseURL);
    otherHost.hostname = alternateLoopbackHost(here.hostname);

    const sentTo = async (origin: string) =>
      (await page.context().cookies(origin))
        .map((cookie) => cookie.name)
        .filter((name) => SESSION.test(name) || name === "asym-session");

    expect((await sentTo(here.origin)).length).toBeGreaterThan(0);
    expect(await sentTo(otherHost.origin)).toEqual([]);
    const signalValue = requireSignalCookieValue(jar);
    expect(visible).toContain(`asym-session=${signalValue}`);

    const provider = new URL(stackEnv.supabaseUrl).origin;
    expect(
      requests.flatMap((request) => {
        const url = new URL(request.url());

        return url.origin === provider ? [url.pathname] : [];
      }),
    ).toEqual([]);
  } finally {
    await deleteUser(stackEnv, userId);
  }
});

test("a sign-out in a second tab clears the tab signal, and both sign-in pages respond and close after the first tab regains focus (AL-2671 N6 PR 1; D-18, addendum 2: the tab may already be giving way when the focus is dispatched)", async ({
  page,
  baseURL,
}, testInfo) => {
  const { surface, stackEnv, originBaseURL } = requireSurfaceRun(
    testInfo.project.name,
    baseURL,
  );

  const email = uniqueTestEmail(`n6-tabs-${surface.membership.role}`);

  const userId = await createConfirmedUser(stackEnv, {
    email,
    password: PASSWORD,
    membership: surface.membership,
  });

  try {
    await signIn(page, email);
    await expect(page).toHaveURL(
      new URL(surface.homePath, originBaseURL).toString(),
    );
    await waitForHydratedForm(page);

    const second = await page.context().newPage();
    await second.goto(surface.homePath);
    await waitForHydratedForm(second);
    await second
      .getByRole("button", {
        name: /^(account menu for .+|.*open profile menu)$/i,
      })
      .click();

    const signOut = second.getByRole("menuitem", {
      name: "Sign out",
      exact: true,
    });

    await expect(signOut).toBeVisible({ timeout: 10_000 });

    const [ended] = await Promise.all([
      second.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/auth/signout" &&
          response.request().method() === "POST",
        { timeout: 45_000 },
      ),
      signOut.click(),
    ]);

    expect(ended.status()).toBe(200);
    await expect(
      second,
      "the tab that signs out goes to sign-in once",
    ).toHaveURL(/^https?:\/\/[^/]+\/login\?reason=signed_out$/, {
      timeout: 20_000,
    });
    await expect(
      signedOutNotice(second),
      "sign-in says why, on every surface",
    ).toBeVisible({ timeout: 20_000 });
    expect(await liveSessionCookies(page)).toEqual([]);

    await page.bringToFront();
    await page
      .evaluate(() => window.dispatchEvent(new Event("focus")))
      .catch((error: unknown) => {
        if (
          !(error instanceof Error) ||
          !error.message.includes("Execution context was destroyed")
        ) {
          throw error;
        }
      });
    const tabTimeout = { timeout: 10_000 };

    for (const [name, tab] of [
      ["first", page],
      ["second", second],
    ] as const) {
      await expect(tab, `The ${name} tab reaches sign-in`).toHaveURL(
        /\/login(?:\?|$)/,
        { timeout: 20_000 },
      );

      await test.step(
        `The ${name} sign-in page finishes loading and answers`,
        async () => {
          await tab.waitForLoadState("load");
          expect(await tab.evaluate(() => document.readyState)).toBe(
            "complete",
          );
        },
        tabTimeout,
      );
    }

    await test.step("Close the second tab", () => second.close(), tabTimeout);

    await test.step("Close the first tab", () => page.close(), tabTimeout);
  } finally {
    await deleteUser(stackEnv, userId);
  }
});

test("asking for a recovery link writes no auth cookie at all: Core's route issues the link (AL-2671 N6 PR 1, ruling Q1; base: the PKCE verifier)", async ({
  page,
  baseURL,
}, testInfo) => {
  const { surface, stackEnv } = requireSurfaceRun(
    testInfo.project.name,
    baseURL,
  );

  const email = uniqueTestEmail(`n6-pkce-${surface.membership.role}`);

  const userId = await createConfirmedUser(stackEnv, {
    email,
    password: PASSWORD,
    membership: surface.membership,
  });

  try {
    await page.goto("/forgot-password");
    await waitForHydratedForm(page);
    await page.getByRole("textbox", { name: "Email" }).fill(email);
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: `Any link goes to ${email}` }),
    ).toBeVisible();

    const names = (await page.evaluate(() => document.cookie))
      .split(";")
      .map((pair) => pair.trim().split("=", 1)[0])
      .filter((name) => name?.includes("auth-token"));

    expect(names).toEqual([]);
  } finally {
    await deleteUser(stackEnv, userId);
  }
});

test("Sign out other devices ends the other sessions through Core's route and keeps this one (AL-2671 N6 PR 1)", async ({
  page,
  baseURL,
  browser,
}, testInfo) => {
  const { surface, settingsPath, stackEnv, originBaseURL } = requireSettingsRun(
    testInfo.project.name,
    baseURL,
  );

  const email = uniqueTestEmail(`n6-others-${surface.membership.role}`);

  const userId = await createConfirmedUser(stackEnv, {
    email,
    password: PASSWORD,
    membership: surface.membership,
  });

  const elsewhere = await browser.newContext({ baseURL: originBaseURL });

  try {
    const other = await elsewhere.newPage();
    await signIn(other, email);
    await expect(other).toHaveURL(
      new URL(surface.homePath, originBaseURL).toString(),
    );

    await signIn(page, email);
    await expect(page).toHaveURL(
      new URL(surface.homePath, originBaseURL).toString(),
    );
    await page.goto(settingsPath);
    await waitForHydratedForm(page);

    await openSecurityTabIfNeeded(page, surface);

    await page.getByRole("button", { name: "Sign out other devices" }).click();
    await expect(
      page.getByText("You’re signed out everywhere else."),
    ).toBeVisible();

    await page.reload();
    await expect(page).toHaveURL(
      new URL(settingsPath, originBaseURL).toString(),
    );
    await other.goto(surface.homePath).catch((error: unknown) => {
      if (
        !(error instanceof Error) ||
        !/net::ERR_ABORTED|interrupted by another navigation to "[^"]*\/login\?/.test(
          error.message,
        )
      ) {
        throw error;
      }
    });
    await expect(other).toHaveURL(/\/login(?:\?|$)/);
  } finally {
    await elsewhere.close();
    await deleteUser(stackEnv, userId);
  }
});

test("a thirteen-hour session ends for staff and remains usable for a donor-only login", async ({
  page,
  baseURL,
}, testInfo) => {
  const { surface, stackEnv, originBaseURL } = requireSurfaceRun(
    testInfo.project.name,
    baseURL,
  );

  test.skip(
    surface.membership.role === "missionary",
    "The control in this case is donor-only.",
  );

  const email = uniqueTestEmail(`n6-age-${surface.membership.role}`);

  const user = await createConfirmedUser(stackEnv, {
    email,
    password: PASSWORD,
    membership: surface.membership,
  });

  try {
    await signIn(page, email);
    await expect(page).toHaveURL(new URL(surface.homePath, originBaseURL).href);
    await withOwner(stackEnv, async (db) => {
      const result = await db.query(
        "update auth.sessions set created_at = clock_timestamp() - interval '13 hours' where user_id=$1",
        [user],
      );

      expect(result.rowCount).toBe(1);
    });
    const res = await page.request.get(surface.homePath, { maxRedirects: 0 });
    await verifyAgedSessionOutcome(page, surface, originBaseURL, res);
  } finally {
    await deleteUser(stackEnv, user);
  }
});

test("an unattended staff session expires on the next read of a page a tenant administrator keeps open (D-18, AL-2910 fix round H5: Eve is for platform operators only, so the Members page's own read of /api/admin/users carries the case the Eve polls carried; no admin page a non-operator reaches polls on an interval, so the page's read is sent again with its own scope headers and the browser's cookies)", async ({
  page,
  baseURL,
}, testInfo) => {
  const { stackEnv, originBaseURL } = requireAdminRun(
    testInfo.project.name,
    baseURL,
  );

  const email = uniqueTestEmail("idle-poll");

  const user = await createConfirmedUser(stackEnv, {
    email,
    password: PASSWORD,
    membership: {
      role: "staff",
      staffRole: "finance",
      tenantId: AUTH_MAIL_TENANT_ID,
    },
  });

  try {
    await withOwner(stackEnv, (db) =>
      db.query(
        "update authz.memberships set is_tenant_admin=true where user_id=$1 and tenant_id=$2 and role='staff'",
        [user, AUTH_MAIL_TENANT_ID],
      ),
    );
    await signIn(page, email);
    await expect(page).toHaveURL(new URL(TENANT_HOME, originBaseURL).href);

    const [initial] = await Promise.all([
      page.waitForResponse((response) =>
        isUsersReadRequest(response.request()),
      ),
      page.goto(`${TENANT_HOME}/settings/teams`),
    ]);

    expect(initial.status(), initial.url()).toBe(200);
    expect(await initial.finished()).toBeNull();
    await page.waitForLoadState("load");

    const scopeHeaders = Object.fromEntries(
      Object.entries(await initial.request().allHeaders()).filter(
        ([name]) => name === "accept" || name.startsWith("x-asym-"),
      ),
    );

    const readAgain = () =>
      page.request.get(initial.url(), {
        headers: scopeHeaders,
        maxRedirects: 0,
      });

    expect((await readAgain()).status()).toBe(200);
    await withOwner(stackEnv, async (db) => {
      const aged = await db.query(
        "update private.staff_sessions set last_seen_at=clock_timestamp()-interval '61 minutes' where session_id in (select id from auth.sessions where user_id=$1)",
        [user],
      );

      expect(aged.rowCount).toBe(1);
    });
    const expired = await readAgain();
    expect(expired.status()).toBe(401);
    expect(expired.headers()["cache-control"]).toContain("no-store");
  } finally {
    await deleteUser(stackEnv, user);
  }
});

const UNCONFIRMED_CHANGE = "Your last change may not have been saved";

const heldNotice = (page: Page) =>
  page.getByRole("alertdialog", { name: "Your session has ended" });

const unconfirmedToast = (page: Page) =>
  page
    .getByRole("region", { name: /^Notifications/ })
    .getByRole("listitem")
    .filter({ hasText: UNCONFIRMED_CHANGE });

const ACTIVITY = "**/api/auth/activity";
const ASSIGNMENT = "**/api/assignment";
const OWN_API = "**/api/**";

const stopActivitySignals = (page: Page) =>
  page.route(ACTIVITY, (route) => route.abort());

const SAVES = /^\/api\/(?!auth\/|csp-report)/;

const refuseAssignmentReads = (page: Page) =>
  page.route(ASSIGNMENT, (route) => route.abort());

async function watchOwnRequests(page: Page) {
  await page.goto("about:blank");
  const underWay = new Set<Request>();

  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/")) {
      underWay.add(request);
    }
  });
  page.on("requestfinished", (request) => {
    underWay.delete(request);
  });
  page.on("requestfailed", (request) => {
    underWay.delete(request);
  });

  return () =>
    expect
      .poll(() => [...underWay].map((request) => request.url()), {
        message:
          "every request of the page has its answer before its session ends (#3825)",
      })
      .toEqual([]);
}

async function stopAssignmentReads(page: Page) {
  await refuseAssignmentReads(page);
  await page.waitForEvent(
    "requestfailed",
    (request) => new URL(request.url()).pathname === "/api/assignment",
  );
}

async function allowSessionReads(page: Page) {
  await page.unroute(ASSIGNMENT);
  await page.unroute(ACTIVITY);
}

async function sendOnlyWrites(page: Page) {
  await page.route(OWN_API, (route) =>
    route.request().method() === "GET" ? route.abort() : route.fallback(),
  );

  return () => page.unroute(OWN_API);
}

async function revokeSessions(userId: string) {
  if (!env) {
    throw new Error("Needs a local Supabase stack.");
  }

  await withOwner(env, async (db) => {
    const ended = await db.query("delete from auth.sessions where user_id=$1", [
      userId,
    ]);

    expect(ended.rowCount).toBeGreaterThan(0);
  });
}

async function expectNoWordOfTheEnd(page: Page) {
  const markers = (await page.context().cookies()).filter(({ name }) =>
    name.endsWith("asym-session-end"),
  );

  expect(markers, "nothing asks the page to keep what was typed").toEqual([]);
}

async function expireStaffSessions(userId: string) {
  if (!env) {
    throw new Error("Needs a local Supabase stack.");
  }

  await withOwner(env, async (db) => {
    const aged = await db.query(
      "update private.staff_sessions set last_seen_at=clock_timestamp()-interval '61 minutes' where session_id in (select id from auth.sessions where user_id=$1)",
      [userId],
    );

    expect(aged.rowCount).toBeGreaterThan(0);
  });
}

type Owner = Parameters<Parameters<typeof withOwner>[1]>[0];

async function holdTable(
  db: Owner,
  table: "authz.memberships" | "public.profiles",
) {
  await db.query("begin");
  await db.query(`lock table ${table} in access exclusive mode`);
}

async function somethingWaitsFor(
  db: Owner,
  table: "authz.memberships" | "public.profiles",
  message: string,
) {
  await expect
    .poll(
      async () => {
        const { rows } = await db.query<{ waiting: number }>(
          "select count(*)::int as waiting from pg_locks where relation=$1::regclass and not granted",
          [table],
        );

        return rows[0]?.waiting;
      },
      { message },
    )
    .toBeGreaterThan(0);
}

async function endTheSessionWhile(userId: string, send: () => Promise<void>) {
  if (!env) {
    throw new Error("Needs a local Supabase stack.");
  }

  await withOwner(env, async (db) => {
    try {
      await holdTable(db, "public.profiles");
      await send();
      await somethingWaitsFor(
        db,
        "public.profiles",
        "the route waits, after the proxy let the request in",
      );
      await expireStaffSessions(userId);
    } finally {
      await db.query("rollback");
    }
  });
}

async function endTheSessionOnceTheRouteAdmits(
  userId: string,
  send: () => Promise<void>,
) {
  if (!env) {
    throw new Error("Needs a local Supabase stack.");
  }

  const stackEnv = env;

  await withOwner(stackEnv, async (memberships) => {
    try {
      await withOwner(stackEnv, async (profiles) => {
        try {
          await holdTable(profiles, "public.profiles");
          await send();
          await somethingWaitsFor(
            profiles,
            "public.profiles",
            "the route waits, after the proxy let the request in",
          );
          await holdTable(memberships, "authz.memberships");
        } finally {
          await profiles.query("rollback");
        }
      });
      await somethingWaitsFor(
        memberships,
        "authz.memberships",
        "the route reads the person's memberships while the session is live",
      );
      await expireStaffSessions(userId);
    } finally {
      await memberships.query("rollback");
    }
  });
}

async function comeBackInANewTab(
  page: Page,
  { email, password }: { email: string; password: string },
): Promise<Page> {
  const link = heldNotice(page).getByRole("link", { name: "Sign in again" });
  await expect(link).toBeFocused();

  const [tab] = await Promise.all([
    page.waitForEvent("popup"),
    link.press("Enter"),
  ]);

  await expect(tab).toHaveURL((url) => url.pathname === "/login");
  await waitForHydratedForm(tab);
  await tab.getByLabel("Email").fill(email);
  await tab.getByLabel("Password", { exact: true }).fill(password);
  await tab.getByRole("button", { name: "Sign in" }).click();
  await expect(tab).toHaveURL((url) => url.pathname !== "/login");
  await page.bringToFront();
  await expect(heldNotice(page)).toBeHidden();

  return tab;
}

test.describe("typed work and an ended session (AL-2671, FR-74)", () => {
  const NOTES = `${TENANT_HOME}/crm/notes`;
  const BODY = "Rang her on Tuesday; she asked for";
  const RECORD_READ = /\/api\/admin\/crm\/records\/[\da-f-]{36}$/;
  let author: Person | null = null;
  let colleague: Person | null = null;
  let title = "";

  const requirePeople = () => {
    if (!env || !author || !colleague) {
      throw new Error("Expected two CRM staff fixtures");
    }

    return { stackEnv: env, author, colleague };
  };

  const savedNotes = () =>
    withOwner(requirePeople().stackEnv, async (db) => {
      const { rows } = await db.query<{ body: string }>(
        "select body from public.crm_notes where tenant_id=$1 and title=$2",
        [AUTH_MAIL_TENANT_ID, title],
      );

      return rows.map((row) => row.body);
    });

  test.beforeEach(async () => {
    const { project } = test.info();
    test.skip(project.name !== "auth-mail-admin", "Mission Control only.");
    test.skip(!env, "Needs a local Supabase stack.");

    if (!env || !project.use.baseURL) {
      throw new Error("Expected the admin auth-mail project");
    }

    await warmUpRoutes(project.use.baseURL, [
      "/login",
      NOTES,
      `${TENANT_HOME}/crm`,
      "/api/admin/crm/notes",
      `/api/admin/crm/records/${randomUUID()}`,
      "/api/assignment",
    ]);

    const membership = {
      role: "staff" as const,
      tenantId: AUTH_MAIL_TENANT_ID,
      staffRole: "development" as const,
      admin: true,
    };

    author = await createPerson(env, "held-author", [membership]);
    colleague = await createPerson(env, "held-other", [membership]);
    title = `Held note ${author.userId}`;
  });

  test.afterEach(async () => {
    if (!env?.dbUrl) {
      return;
    }

    await withOwner(env, async (db) => {
      await db.query(
        "delete from public.crm_command_logs where tenant_id=$1 and resource_id in (select id::text from public.crm_notes where tenant_id=$1 and title=$2)",
        [AUTH_MAIL_TENANT_ID, title],
      );
      await db.query(
        "delete from public.crm_notes where tenant_id=$1 and title=$2",
        [AUTH_MAIL_TENANT_ID, title],
      );
    });
    await deletePerson(env, author);
    await deletePerson(env, colleague);
    author = null;
    colleague = null;
  });

  async function halfTypeANote(page: Page) {
    const { author: person } = requirePeople();
    await signIn(page, person.email, person.password);
    await expect(page).toHaveURL((url) => url.pathname === TENANT_HOME);

    const [list] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/admin/crm/notes" &&
          response.request().method() === "GET",
      ),
      page.goto(NOTES),
    ]);

    expect(list.status(), "the page reads its list once it is ready").toBe(200);
    const heading = page.getByLabel("Title");
    await waitForEditableField(heading);
    await heading.pressSequentially(title);
    await expect(
      page.getByText(`${title.length} / 160 characters`),
      "the form has the title, not only the field",
    ).toBeVisible();
    await page.getByLabel("Body").pressSequentially(BODY);
    await expect(
      page.getByText(`${BODY.length} / 10,000 characters`),
      "the form has the body, not only the field",
    ).toBeVisible();
  }

  const expireTheSession = () =>
    expireStaffSessions(requirePeople().author.userId);

  async function reportWhereTheNoteIsSeen(page: Page) {
    const seen: string[] = [];
    await page.exposeFunction("noteSeen", (text: string) => {
      seen.push(text);
    });
    await page.evaluate(() => {
      const look = () => {
        for (const field of document.querySelectorAll("textarea")) {
          if (field.value !== "" && field.checkVisibility()) {
            window.noteSeen?.(field.value);
          }
        }

        requestAnimationFrame(look);
      };

      look();
    });

    return seen;
  }

  test("a half-typed note is covered when the session expires, comes back to the same person after they sign in in a new tab, and is saved exactly once", async ({
    page,
  }) => {
    await stopActivitySignals(page);
    await halfTypeANote(page);
    await stopAssignmentReads(page);
    await expireTheSession();

    const [refused] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/admin/crm/notes" &&
          response.request().method() === "POST",
      ),
      page.getByRole("button", { name: "Save note" }).click(),
    ]);

    expect(refused.status()).toBe(401);
    await expect(heldNotice(page)).toBeVisible();
    await allowSessionReads(page);
    await expect(page.getByLabel("Body")).toBeHidden();
    await expect(page.getByLabel("Body")).toHaveValue(BODY);
    expect(await savedNotes()).toEqual([]);

    await expect(heldNotice(page).getByRole("alert")).toContainText(
      UNCONFIRMED_CHANGE,
    );

    const tab = await comeBackInANewTab(page, requirePeople().author);
    await expect(tab).toHaveURL((url) => url.pathname === NOTES);
    await expect(page.getByLabel("Title")).toHaveValue(title);
    await expect(page.getByLabel("Body")).toBeVisible();
    await expect(page.getByLabel("Body")).toHaveValue(BODY);
    await expect(unconfirmedToast(page)).toBeVisible();
    expect(await savedNotes(), "nothing was sent again by itself").toEqual([]);

    await unconfirmedToast(page)
      .getByRole("button", { name: "Dismiss" })
      .click();
    await expect(unconfirmedToast(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Save note" }).click();
    await expect(page.getByText("CRM note saved")).toBeVisible();
    expect(await savedNotes()).toEqual([BODY]);
  });

  test("a half-typed note is kept when its save was already let in as the session expired, and the cookies stay until the next page is asked for", async ({
    page,
  }) => {
    await stopActivitySignals(page);
    await halfTypeANote(page);
    await stopAssignmentReads(page);

    const saveAnswered = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/admin/crm/notes" &&
        response.request().method() === "POST",
    );

    await endTheSessionWhile(requirePeople().author.userId, () =>
      page.getByRole("button", { name: "Save note" }).click(),
    );

    const refused = await saveAnswered;
    expect(refused.status()).toBe(401);
    expect(refused.headers()["x-asym-scope-refused"]).toBeUndefined();
    expect(await refused.json()).toMatchObject({ code: "SESSION_EXPIRED" });
    await expect(heldNotice(page).getByRole("alert")).toContainText(
      UNCONFIRMED_CHANGE,
    );
    await expect(page.getByLabel("Body")).toHaveValue(BODY);

    const readWithTheOldCookies = () =>
      page.request.get("/api/admin/crm/notes", {
        headers: { "x-asym-tenant": AUTH_MAIL_TENANT_ID },
      });

    const sessionCookies = async () =>
      (await page.context().cookies())
        .map(({ name }) => name)
        .filter((name) => SESSION.test(name) || name === "asym-session");

    const before = await sessionCookies();
    expect(before).toContain("asym-session");
    expect((await readWithTheOldCookies()).status()).toBe(401);
    expect((await readWithTheOldCookies()).status()).toBe(401);
    expect(await sessionCookies()).toEqual(before);

    await allowSessionReads(page);
    await comeBackInANewTab(page, requirePeople().author);
    await expect(page.getByLabel("Title")).toHaveValue(title);
    await expect(page.getByLabel("Body")).toBeVisible();
    await expect(page.getByLabel("Body")).toHaveValue(BODY);
    expect(await savedNotes(), "nothing was sent again by itself").toEqual([]);
  });

  test("sign-in opened from the cover says why the session ended", async ({
    page,
  }) => {
    await halfTypeANote(page);
    await expireTheSession();

    const [tab] = await Promise.all([
      page.waitForEvent("popup"),
      heldNotice(page).getByRole("link", { name: "Sign in again" }).click(),
    ]);

    await expect(
      tab.getByText(
        "Your session ended for security. Sign in again to continue.",
      ),
    ).toBeVisible();
  });

  async function pressBesideTheCover(page: Page) {
    const focusIn = (part: string) =>
      page.evaluate(
        (selector) =>
          document.activeElement !== null &&
          document.activeElement.closest(selector) !== null,
        part,
      );

    const expectFocusKeptInTheCover = async (when: string) => {
      expect(
        await focusIn(".staff-session-status-portal"),
        `never on the page beneath, ${when}`,
      ).toBe(true);
      await expect
        .poll(() => focusIn('[role="alertdialog"]'), {
          message: `back in the cover, ${when}`,
        })
        .toBe(true);
    };

    await page.mouse.click(20, 20);
    await expectFocusKeptInTheCover("after a click beside it");

    for (const key of ["Escape", "Space", "ControlOrMeta+k", "/", "Escape"]) {
      await page.keyboard.press(key);
    }

    await page.mouse.dblclick(20, 20);
    await page.keyboard.press("Escape");

    for (const key of ["Tab", "Tab", "Tab", "Shift+Tab", "Shift+Tab"]) {
      await page.keyboard.press(key);
      await expectFocusKeptInTheCover(`after ${key}`);
    }

    await expect(heldNotice(page)).toBeVisible();
    await heldNotice(page).getByRole("link", { name: "Sign in again" }).focus();
  }

  async function showTheRecords(page: Page) {
    const { author: person } = requirePeople();
    await signIn(page, person.email, person.password);
    await expect(page).toHaveURL((url) => url.pathname === TENANT_HOME);
    await page.goto(NOTES);
    await waitForHydratedForm(page);
    await page.locator('a[href$="/crm"]:visible').first().click();
    await expect(page).toHaveURL(
      (url) => url.pathname === `${TENANT_HOME}/crm`,
    );
    const actions = page.getByRole("button", { name: /^CRM actions for / });
    const record = page.getByRole("row").filter({ has: actions }).first();
    await expect(record).toBeVisible();

    const field = page
      .getByRole("dialog")
      .getByPlaceholder("Log a note, call, or meeting…");

    const typeANote = async () => {
      await record.getByRole("cell").nth(1).click();
      await expect(field).toBeVisible();
      await expect(page).toHaveURL((url) => url.searchParams.has("donor"));
      await field.fill(BODY);
    };

    return { person, field, typeANote };
  }

  const theRecordRead = (page: Page) =>
    page.waitForResponse((response) =>
      RECORD_READ.test(new URL(response.url()).pathname),
    );

  test("a note typed in the CRM record drawer outlives clicks, keys and Back while the page is covered", async ({
    page,
  }) => {
    const { person, field, typeANote } = await showTheRecords(page);
    const read = theRecordRead(page);
    await typeANote();
    const address = page.url();
    expect((await read).status()).toBe(200);
    await expireTheSession();
    await expect(heldNotice(page)).toBeVisible();
    await pressBesideTheCover(page);
    await page.goBack();
    await expect(page).toHaveURL(address);
    await comeBackInANewTab(page, person);
    await expect(field).toBeVisible();
    await expect(field).toHaveValue(BODY);
    await expect(page).toHaveURL(address);
  });

  test("a note typed while the CRM record is still being read outlives the end of the session", async ({
    page,
  }) => {
    await stopActivitySignals(page);
    const { person, field, typeANote } = await showTheRecords(page);
    await stopAssignmentReads(page);
    const read = theRecordRead(page);
    await endTheSessionOnceTheRouteAdmits(person.userId, typeANote);
    const address = page.url();
    const refused = await read;
    expect(refused.status()).toBe(401);
    expect((await refused.allHeaders())["set-cookie"]).toContain(
      "asym-session-end=expired.",
    );
    await expect(heldNotice(page)).toBeVisible();
    await allowSessionReads(page);
    const readAgain = theRecordRead(page);
    await comeBackInANewTab(page, person);
    expect((await readAgain).status()).toBe(200);
    await expect(field).toBeVisible();
    await expect(field).toHaveValue(BODY);
    await expect(page.getByText("Couldn't open that record")).toBeHidden();
    await expect(page).toHaveURL(address);
  });

  test.describe("on a care record", () => {
    let carer: Person | null = null;
    let subject: Person | null = null;
    const subjectId = randomUUID();

    test.beforeEach(async () => {
      const { stackEnv } = requirePeople();
      const tenantId = AUTH_MAIL_TENANT_ID;

      carer = await createPerson(stackEnv, "held-carer", [
        { role: "staff", tenantId, staffRole: "member_care", admin: false },
      ]);
      subject = await createPerson(stackEnv, "held-subject", [
        { role: "missionary", tenantId },
      ]);

      const { name, userId } = subject;
      await withOwner(stackEnv, async (db) => {
        await db.query(
          "insert into public.parties (id, tenant_id, display_name) values ($1, $2, $3)",
          [subjectId, tenantId, name],
        );
        await db.query(
          `insert into public.missionaries (id, tenant_id, profile_id, location, legal_entity_id, health_status, manual_attention, party_id)
           select $1, tenant_id, $2, 'Nairobi', id, 'healthy', false, $1
             from public.legal_entities
            where tenant_id = $3`,
          [subjectId, userId, tenantId],
        );
        await db.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'profile_backfill')",
          [tenantId, userId, subjectId],
        );
      });
    });

    test.afterEach(async () => {
      if (!env || !carer || !subject) {
        return;
      }

      await withOwner(env, async (db) => {
        await db.query("delete from public.account_links where party_id=$1", [
          subjectId,
        ]);
        await db.query("delete from public.missionaries where id=$1", [
          subjectId,
        ]);
        await db.query("delete from public.parties where id=$1", [subjectId]);
      });
      await deletePerson(env, carer);
      await deletePerson(env, subject);
      carer = null;
      subject = null;
    });

    async function openTheCareRecord(page: Page): Promise<Person> {
      if (!carer) {
        throw new Error("Expected a member care fixture");
      }

      await signIn(page, carer.email, carer.password);
      await expect(page).toHaveURL((url) => url.pathname === TENANT_HOME);
      await page.goto(`${TENANT_HOME}/care/directory/${subjectId}`);

      return carer;
    }

    test("what was typed in an open dialog outlives clicks and keys while the page is covered", async ({
      page,
    }) => {
      const person = await openTheCareRecord(page);
      const log = page.getByRole("button", { name: /log contact/i }).first();
      await waitForHydratedControl(log);
      await log.click();
      const field = page.getByRole("dialog").locator("textarea").first();
      await field.pressSequentially(BODY);
      await expireStaffSessions(person.userId);
      await expect(heldNotice(page)).toBeVisible();
      await expect(field).toBeHidden();
      await expect(heldNotice(page).getByRole("alert")).toHaveCount(0);
      await pressBesideTheCover(page);
      await comeBackInANewTab(page, person);
      await expect(field).toBeVisible();
      await expect(field).toHaveValue(BODY);
      await expect(field).toBeFocused();
      await expect(unconfirmedToast(page)).toHaveCount(0);
    });

    test("rich text that was only pasted is kept like typed text", async ({
      page,
      context,
    }) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      const person = await openTheCareRecord(page);
      const thread = page.getByRole("tab", { name: /care thread/i });
      await waitForHydratedControl(thread);
      await thread.click();
      const editor = page.getByRole("textbox", { name: "Care thread update" });
      await editor.click();
      await page.evaluate((text) => navigator.clipboard.writeText(text), BODY);
      await page.keyboard.press("ControlOrMeta+v");
      await expect(editor).toHaveText(BODY);
      await expireStaffSessions(person.userId);
      await expect(heldNotice(page)).toBeVisible();
      await expect(editor).toBeHidden();
      await comeBackInANewTab(page, person);
      await expect(editor).toBeVisible();
      await expect(editor).toHaveText(BODY);
    });
  });

  test("another person who signs in never sees the half-typed note, and it is gone from the page", async ({
    page,
  }) => {
    await halfTypeANote(page);
    await expireTheSession();
    await expect(heldNotice(page)).toBeVisible();
    const seen = await reportWhereTheNoteIsSeen(page);

    const tab = await page.context().newPage();
    const { colleague: other } = requirePeople();
    await signIn(tab, other.email, other.password);
    await expect(tab).toHaveURL((url) => url.pathname === TENANT_HOME);
    await page.bringToFront();

    await expect(heldNotice(page)).toBeHidden();
    await waitForHydratedForm(page);
    await expect(page.getByLabel("Body")).toBeVisible();
    await expect(page.getByLabel("Body")).toHaveValue("");
    await expect(page.getByLabel("Title")).toHaveValue("");
    expect(seen).toEqual([]);
    expect(await savedNotes()).toEqual([]);
  });

  test("a half-typed note is wiped, not covered, when the session is revoked, and is gone after the same person signs in again", async ({
    page,
  }) => {
    const { author: person } = requirePeople();
    await stopActivitySignals(page);
    await halfTypeANote(page);
    await stopAssignmentReads(page);
    await revokeSessions(person.userId);
    await page.unroute(ASSIGNMENT);

    await expect(page).toHaveURL((url) => url.pathname === "/login");
    await waitForHydratedForm(page);
    await expect(heldNotice(page)).toHaveCount(0);
    expect(await page.content()).not.toContain(title);
    await expectNoWordOfTheEnd(page);

    const seen = await reportWhereTheNoteIsSeen(page);
    await signIn(page, person.email, person.password);
    await expect(page).toHaveURL((url) => url.pathname !== "/login");
    await page.goto(NOTES);
    await waitForHydratedForm(page);
    await expect(page.getByLabel("Body")).toHaveValue("");
    await expect(page.getByLabel("Title")).toHaveValue("");
    expect(seen).toEqual([]);
    expect(await savedNotes()).toEqual([]);
  });

  test("a sign-out in another tab wipes the half-typed note at once, and sign-in says why", async ({
    page,
  }) => {
    await halfTypeANote(page);

    const tab = await page.context().newPage();
    await tab.goto(TENANT_HOME);
    await waitForHydratedForm(tab);
    await tab
      .getByRole("button", {
        name: /^(account menu for .+|.*open profile menu)$/i,
      })
      .click();
    await tab.getByRole("menuitem", { name: "Sign out", exact: true }).click();
    await expect(tab).toHaveURL(/^https?:\/\/[^/]+\/login\?reason=signed_out$/);
    await expect(signedOutNotice(tab)).toBeVisible();

    await page.bringToFront();
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login(?:\?|$)/);
    await expect(signedOutNotice(page)).toBeVisible();
    await expect(page.locator("textarea")).toHaveCount(0);
    expect(await savedNotes()).toEqual([]);
  });
});

const FIELDS = new Map([
  [
    "auth-mail-donor",
    {
      path: "/donor-dashboard/settings",
      field: (page: Page) => page.locator("#settings-last-name"),
      save: /^save/i,
      stopReads: refuseAssignmentReads,
      asksByItself: false,
    },
  ],
  [
    "auth-mail-missionary",
    {
      path: `${TENANT_HOME}/profile`,
      field: (page: Page) => page.getByLabel("Location"),
      save: /^save/i,
      stopReads: stopAssignmentReads,
      asksByItself: true,
    },
  ],
]);

function requireOtherSurface(projectName: string) {
  const surface = FIELDS.get(projectName);
  test.skip(!surface, "The donor portal and the missionary workspace only.");
  test.skip(!env, "Needs a local Supabase stack.");

  if (!surface) {
    throw new Error("Expected skipped surface context.");
  }

  return surface;
}

test.describe("a save that met the expiry on the other two surfaces (AL-2671, FR-74)", () => {
  test("is told in the cover and again after the same person is back, and is not sent again", async ({
    page,
  }, testInfo) => {
    const surface = requireOtherSurface(testInfo.project.name);
    const { email, userId } = SEEDED.owner;
    await signIn(page, email, SEEDED_PASSWORD);
    await expect(page).toHaveURL((url) => url.pathname !== "/login");
    await stopActivitySignals(page);
    await page.goto(surface.path);
    const field = surface.field(page);
    await waitForEditableField(field);
    const before = await field.inputValue();
    const after = `${before} held`;
    await field.press("End");
    await field.pressSequentially(" held");
    await expect(field).toHaveValue(after);

    const writes: string[] = [];
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());

      if (request.method() !== "GET" && SAVES.test(pathname)) {
        writes.push(`${request.method()} ${pathname}`);
      }
    });
    await surface.stopReads(page);
    await expireStaffSessions(userId);
    await page.getByRole("button", { name: surface.save }).first().click();
    await expect(heldNotice(page).getByRole("alert")).toContainText(
      UNCONFIRMED_CHANGE,
    );
    await allowSessionReads(page);
    await comeBackInANewTab(page, { email, password: SEEDED_PASSWORD });

    await expect(field).toBeVisible();
    await expect(field).toHaveValue(after);
    await expect(unconfirmedToast(page)).toBeVisible();
    expect(writes).toHaveLength(1);
  });
});

test.describe("typed work of a login without a staff time limit (AL-2671, FR-155)", () => {
  type Login = { userId: string; email: string; password: string };

  let person: Login | null = null;
  let another: Login | null = null;

  const requireLogins = () => {
    if (!env || !person || !another) {
      throw new Error("Expected two logins without a staff membership");
    }

    return { stackEnv: env, person, another };
  };

  async function deleteLogin(login: Login | null) {
    if (!env || !login) {
      return;
    }

    await withOwner(env, async (db) => {
      await db.query("delete from public.account_links where user_id=$1", [
        login.userId,
      ]);
      await db.query("delete from public.missionaries where id=$1", [
        login.userId,
      ]);
      await db.query(
        "delete from public.parties where id=$1 and display_name=$2",
        [login.userId, `Held worker ${login.userId}`],
      );
    });
    await deleteUser(env, login.userId);
  }

  async function createLogin(label: string, membership: AuthMailMembership) {
    if (!env) {
      throw new Error("Needs a local Supabase stack.");
    }

    const email = uniqueTestEmail(`held-${label}`);

    const userId = await createConfirmedUser(env, {
      email,
      password: PASSWORD,
      membership,
    });

    const login = { userId, email, password: PASSWORD };

    if (membership.role !== "missionary") {
      return login;
    }

    try {
      await withOwner(env, async (db) => {
        await db.query(
          "insert into public.parties (id, tenant_id, display_name) values ($1, $2, $3)",
          [userId, AUTH_MAIL_TENANT_ID, `Held worker ${userId}`],
        );
        await db.query(
          `insert into public.missionaries (id, tenant_id, profile_id, location, legal_entity_id, party_id)
           select $1, tenant_id, null, 'Nairobi', id, $1 from public.legal_entities where tenant_id = $2`,
          [userId, AUTH_MAIL_TENANT_ID],
        );
        await db.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $2, 'profile_backfill')",
          [AUTH_MAIL_TENANT_ID, userId],
        );
      });
    } catch (error) {
      await deleteLogin(login);
      throw error;
    }

    return login;
  }

  test.beforeEach(async () => {
    const { project } = test.info();
    const field = requireOtherSurface(project.name);
    const surface = SURFACES.get(project.name);

    if (!surface || !project.use.baseURL) {
      throw new Error("Expected an auth-mail project");
    }

    await warmUpRoutes(project.use.baseURL, [
      "/login",
      field.path,
      "/api/assignment",
      "/api/auth/activity",
    ]);
    person = await createLogin("person", surface.membership);
    another = await createLogin("another", surface.membership);
  });

  test.afterEach(async () => {
    await deleteLogin(person);
    await deleteLogin(another);
    person = null;
    another = null;
  });

  async function halfTypeAField(page: Page) {
    const surface = requireOtherSurface(test.info().project.name);
    const { person: typist } = requireLogins();
    const typed = `held${randomUUID().slice(0, 8)}`;
    const seen: string[] = [];
    let covered = false;

    await page.exposeFunction("noteSeen", (where: string) => {
      if (covered) {
        seen.push(where);
      }
    });
    await page.addInitScript((text) => {
      const look = () => {
        for (const field of document.querySelectorAll<HTMLInputElement>(
          "input, textarea",
        )) {
          if (field.value.includes(text) && field.checkVisibility()) {
            window.noteSeen?.(`the field ${field.id}`);
          }
        }

        const words = document.createTreeWalker(document, NodeFilter.SHOW_TEXT);

        while (words.nextNode()) {
          const { nodeValue, parentElement } = words.currentNode;

          if (nodeValue?.includes(text) && parentElement?.checkVisibility()) {
            window.noteSeen?.(`the text of ${parentElement.tagName}`);
          }
        }

        requestAnimationFrame(look);
      };

      look();
    }, typed);

    await signIn(page, typist.email, typist.password);
    await expect(page).toHaveURL((url) => url.pathname !== "/login");
    const ownRequestsAnswered = await watchOwnRequests(page);
    await page.goto(surface.path);
    await waitForHydratedForm(page);
    const field = surface.field(page);
    await waitForEditableField(field);
    const before = await field.inputValue();
    await field.press("End");
    await field.pressSequentially(typed);
    await expect(field).toHaveValue(`${before}${typed}`);

    const save = () =>
      page.getByRole("button", { name: surface.save }).first().click();

    return {
      field,
      typed,
      value: `${before}${typed}`,
      seen,
      save,
      endTheSession: async (prepare = async (_page: Page) => {}) => {
        await surface.stopReads(page);
        await ownRequestsAnswered();
        await revokeSessions(typist.userId);
        await prepare(page);
        await expect(heldNotice(page)).toHaveCount(0);
        await page.unroute(ASSIGNMENT);

        if (!surface.asksByItself) {
          await save();
        }

        await expect(heldNotice(page)).toBeVisible();
        await expect(field).toBeHidden();
        covered = true;
      },
      expectWipedByTheEnd: async (prepare = async (_page: Page) => {}) => {
        await surface.stopReads(page);
        await ownRequestsAnswered();
        await revokeSessions(typist.userId);
        await prepare(page);
        await page.unroute(ASSIGNMENT);

        if (!surface.asksByItself) {
          await save();
        }

        await expect(page).toHaveURL((url) => url.pathname === "/login");
        covered = true;
        await waitForHydratedForm(page);
        await expect(heldNotice(page)).toHaveCount(0);
        expect(await page.content()).not.toContain(typed);
        await expectNoWordOfTheEnd(page);

        await signIn(page, typist.email, typist.password);
        await expect(page).toHaveURL((url) => url.pathname !== "/login");
        await page.goto(surface.path);
        await expect(field).toHaveValue(before);
        expect(seen).toEqual([]);
      },
      expectNeverSeen: async () => {
        await page.bringToFront();
        await expect(heldNotice(page)).toBeHidden();
        await waitForHydratedForm(page);
        await expect(field).toBeVisible();
        await expect(field).not.toHaveValue(new RegExp(typed));
        expect(await page.content()).not.toContain(typed);
        expect(seen).toEqual([]);
      },
    };
  }

  async function letTheAccessTokenRunOut(page: Page) {
    const { origin } = new URL(page.url());

    const chunks = (await page.context().cookies(origin))
      .filter(({ name }) => SESSION.test(name))
      .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));

    const prefix = "base64-";
    const stored = chunks.map(({ value }) => value).join("");
    expect(stored.startsWith(prefix)).toBe(true);
    const session = Buffer.from(stored.slice(prefix.length), "base64url");
    const past = Math.floor(Date.now() / 1000) - 60;

    const aged = session
      .toString("utf-8")
      .replace(/"expires_at":\d+/, `"expires_at":${past}`)
      .replace(
        /("access_token":"[\w-]+\.)([\w-]+)/,
        (_match, head: string, claims: string) =>
          `${head}${Buffer.from(
            Buffer.from(claims, "base64url")
              .toString("utf-8")
              .replace(/"exp":\d+/, `"exp":${past}`),
            "utf-8",
          ).toString("base64url")}`,
      );

    expect(aged).toContain(`"expires_at":${past}`);
    let rest = `${prefix}${Buffer.from(aged, "utf-8").toString("base64url")}`;

    await page.context().addCookies(
      chunks.map((cookie, index) => {
        const value =
          index === chunks.length - 1
            ? rest
            : rest.slice(0, cookie.value.length);

        rest = rest.slice(value.length);

        return { ...cookie, value };
      }),
    );
  }

  const signInBeside = async (page: Page, login: Login) => {
    const { origin } = new URL(page.url());

    const answer = await page.request.post("/api/auth/sign-in", {
      data: { email: login.email, password: login.password },
      headers: { origin },
    });

    expect(answer.status(), await answer.text()).toBe(200);
  };

  test("what was typed is covered once the server finds that the session was revoked, and comes back to the same person, who can save it", async ({
    page,
  }) => {
    const typed = await halfTypeAField(page);
    await typed.endTheSession();
    await expect(typed.field).toHaveValue(typed.value);
    const tab = await comeBackInANewTab(page, requireLogins().person);
    await tab.close();
    await expect(typed.field).toBeVisible();
    await expect(typed.field).toHaveValue(typed.value);
    await expect
      .poll(() => typed.seen, "the watch for shown text sees it now")
      .not.toEqual([]);

    await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() !== "GET" &&
          SAVES.test(new URL(response.url()).pathname) &&
          response.ok(),
      ),
      typed.save(),
    ]);
    await page.reload();
    await expect(typed.field).toHaveValue(typed.value);
  });

  test("what was typed is wiped when the session can no longer be renewed and its token has run out", async ({
    page,
  }) => {
    const typed = await halfTypeAField(page);
    await typed.expectWipedByTheEnd(letTheAccessTokenRunOut);
    await expect(typed.field).not.toHaveValue(typed.value);
  });

  async function joinTheStaff() {
    const { stackEnv, person: login } = requireLogins();

    await withOwner(stackEnv, (db) =>
      db.query(
        "insert into authz.memberships (user_id, tenant_id, role, staff_role, is_active) values ($1, $2, 'staff', 'development', true)",
        [login.userId, AUTH_MAIL_TENANT_ID],
      ),
    );
  }

  async function leaveTheStaff() {
    const { stackEnv, person: login } = requireLogins();

    await withOwner(stackEnv, async (db) => {
      const ended = await db.query(
        "update authz.memberships set is_active=false, revoked_at=now() where user_id=$1 and role='staff' and is_active",
        [login.userId],
      );

      expect(ended.rowCount).toBe(1);
    });
  }

  for (const [who, prepare] of [
    ["is staff as well", undefined],
    ["was let go as staff at the same moment", leaveTheStaff],
  ] as const) {
    test(`what was typed is wiped, not covered, when the session of a person who ${who} is revoked`, async ({
      page,
    }) => {
      await joinTheStaff();
      const typed = await halfTypeAField(page);
      await typed.expectWipedByTheEnd(prepare);
      await expect(typed.field).not.toHaveValue(typed.value);
    });
  }

  test("another person who signs in never sees what was typed, and it is gone from the page", async ({
    page,
  }) => {
    const typed = await halfTypeAField(page);
    await typed.endTheSession();

    const { another: other } = requireLogins();
    const tab = await page.context().newPage();
    await signIn(tab, other.email, other.password);
    await expect(tab).toHaveURL((url) => url.pathname !== "/login");
    await typed.expectNeverSeen();
  });

  test("another person who signs in while the return is being checked never sees what was typed", async ({
    page,
  }) => {
    const typed = await halfTypeAField(page);
    const { person: typist, another: other } = requireLogins();
    await typed.endTheSession();

    const asked = Promise.withResolvers<null>();
    const switched = Promise.withResolvers<null>();
    await page.route(ACTIVITY, async (route) => {
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      expect(response.headers()["set-cookie"]).toBeUndefined();
      asked.resolve(null);
      await switched.promise;
      await route.fulfill({ response });
    });

    await signInBeside(page, typist);
    await page.bringToFront();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await asked.promise;
    await expect(typed.field).toBeHidden();
    await signInBeside(page, other);
    switched.resolve(null);
    await typed.expectNeverSeen();
  });

  test("a sign-out in another tab wipes what was typed, and sign-in says why", async ({
    page,
  }) => {
    const typed = await halfTypeAField(page);
    const tab = await page.context().newPage();
    await tab.goto(new URL(page.url()).pathname);
    await waitForHydratedForm(tab);
    await tab
      .getByRole("button", {
        name: /^(account menu for .+|.*open profile menu)$/i,
      })
      .click();
    await tab.getByRole("menuitem", { name: "Sign out", exact: true }).click();
    await expect(tab).toHaveURL(/^https?:\/\/[^/]+\/login\?reason=signed_out$/);
    await expect(signedOutNotice(tab)).toBeVisible();

    await page.bringToFront();
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login(?:\?|$)/);
    await expect(signedOutNotice(page)).toBeVisible();
    expect(await page.content()).not.toContain(typed.typed);
  });

  test("a dropped connection covers nothing, and no answer uncovers nothing", async ({
    page,
  }) => {
    const typed = await halfTypeAField(page);

    const failures = [
      (route: Route) => route.abort("internetdisconnected"),
      (route: Route) =>
        route.fulfill({ status: 503, json: { code: "AUTH_UNAVAILABLE" } }),
    ];

    for (const fail of failures) {
      await page.route("**/api/**", fail);
      await typed.save();
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            setTimeout(resolve, 3000);
          }),
      );
      await expect(heldNotice(page)).toHaveCount(0);
      await expect(typed.field).toBeVisible();
      await expect(typed.field).toHaveValue(typed.value);
      await page.unroute("**/api/**");
    }

    await typed.endTheSession();

    for (const fail of failures) {
      let questions = 0;
      await page.route(ACTIVITY, fail);
      await page.route(ASSIGNMENT, async (route) => {
        questions += 1;
        await fail(route);
      });
      await signInBeside(page, requireLogins().person);
      questions = 0;
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect
        .poll(() => questions, {
          message: "the page asks again only once a failure is dealt with",
        })
        .toBeGreaterThan(1);
      await expect(typed.field).toBeHidden();
      await expect(heldNotice(page)).toBeVisible();
      expect(typed.seen).toEqual([]);
    }

    await allowSessionReads(page);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(typed.field).toBeVisible();
    await expect(typed.field).toHaveValue(typed.value);
  });
});

test("an update's autosave that met the expiry is not sent again until the missionary types (AL-2671, FR-74)", async ({
  page,
  baseURL,
}, testInfo) => {
  const { surface, stackEnv } = requireSurfaceRun(
    testInfo.project.name,
    baseURL,
  );

  test.skip(
    surface.membership.role !== "missionary",
    "Only the missionary workspace saves drafts by itself.",
  );

  const { email, userId } = SEEDED.owner;
  const id = randomUUID();
  const first = `Held update ${id}`;
  const AUTOSAVE_MS = 35_000;
  const ANSWERED = { timeout: AUTOSAVE_MS * 3 };

  const stored = () =>
    withOwner(stackEnv, async (db) => {
      const { rows } = await db.query<{ content: string }>(
        "select content from public.posts where id=$1",
        [id],
      );

      return rows[0]?.content;
    });

  await withOwner(stackEnv, (db) =>
    db.query(
      `insert into public.posts (id, tenant_id, author_user_id, ministry_assignment_id, content, status, visibility)
       values ($1, $2, $3, $3, $4, 'draft', 'public')`,
      [id, AUTH_MAIL_TENANT_ID, userId, `<p>${first}</p>`],
    ),
  );

  try {
    await page.clock.setFixedTime(new Date());
    await signIn(page, email, SEEDED_PASSWORD);
    await expect(page).toHaveURL((url) => url.pathname !== "/login");
    await stopActivitySignals(page);
    const ownRequestsAnswered = await watchOwnRequests(page);
    await page.goto(`${TENANT_HOME}/feed`);
    const drafts = page.getByRole("tab", { name: /^Drafts/ });
    await waitForHydratedControl(drafts);
    await drafts.click();
    await page
      .getByRole("tabpanel")
      .getByRole("button", { name: /^Keep writing/ })
      .first()
      .click();
    const editor = page.locator('[contenteditable="true"]').first();
    await expect(editor).toContainText(first);

    const answers: number[] = [];
    const sent: string[] = [];

    const savesTheUpdate = (request: Request) =>
      `${request.method()} ${new URL(request.url()).pathname}` ===
      `PATCH /api/posts/${id}`;

    page.on("request", (request) => {
      if (savesTheUpdate(request)) {
        sent.push(request.url());
      }
    });
    page.on("response", (response) => {
      if (savesTheUpdate(response.request())) {
        answers.push(response.status());
      }
    });
    await editor.pressSequentially("before ");
    await stopAssignmentReads(page);
    const sendReadsAgain = await sendOnlyWrites(page);
    await ownRequestsAnswered();
    await expireStaffSessions(userId);
    await expect.poll(() => answers, ANSWERED).toEqual([401]);
    await expect(heldNotice(page).getByRole("alert")).toContainText(
      UNCONFIRMED_CHANGE,
    );
    await sendReadsAgain();
    await allowSessionReads(page);
    await comeBackInANewTab(page, { email, password: SEEDED_PASSWORD });

    await expect(editor).toContainText("before");
    await expect(unconfirmedToast(page)).toBeVisible();
    await page.evaluate(
      (ms) =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, ms);
        }),
      AUTOSAVE_MS,
    );
    expect(sent, "nothing was sent again by itself").toHaveLength(1);
    expect(await stored()).not.toContain("before");

    await editor.pressSequentially("after ");
    await expect.poll(stored, ANSWERED).toContain("after");
    expect(await stored()).toContain("before");
  } finally {
    await withOwner(stackEnv, (db) =>
      db.query("delete from public.posts where id=$1", [id]),
    );
  }
});
