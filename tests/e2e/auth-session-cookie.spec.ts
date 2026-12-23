import { expect, test } from "@playwright/test";
import type { APIResponse, Page, Request } from "@playwright/test";

import {
  AUTH_MAIL_TENANT_ID,
  createConfirmedUser,
  deleteUser,
  readAuthMailEnv,
  uniqueTestEmail,
  waitForHydratedForm,
  warmUpRoutes,
} from "./helpers/auth-mail";
import type { AuthMailMembership } from "./helpers/auth-mail";
import {
  createPerson,
  deletePerson,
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
  const cookies = await page.context().cookies();
  expect(
    cookies.some((c) => SESSION.test(c.name) || c.name === "asym-session"),
  ).toBe(false);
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
      ),
      signOut.click(),
    ]);

    expect(ended.status()).toBe(200);
    expect(
      (await page.context().cookies()).some(
        (cookie) => SESSION.test(cookie.name) || cookie.name === "asym-session",
      ),
    ).toBe(false);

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
        !error.message.includes("net::ERR_ABORTED")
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

test.describe("typed work and an ended session (AL-2671, FR-74)", () => {
  const NOTES = `${TENANT_HOME}/crm/notes`;
  const BODY = "Rang her on Tuesday; she asked for";
  let author: Person | null = null;
  let colleague: Person | null = null;
  let title = "";

  const requirePeople = () => {
    if (!env || !author || !colleague) {
      throw new Error("Expected two CRM staff fixtures");
    }

    return { stackEnv: env, author, colleague };
  };

  const heldNotice = (page: Page) =>
    page.getByRole("alertdialog", { name: "Your session has ended" });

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
      "/api/admin/crm/notes",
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
    await page.getByLabel("Title").pressSequentially(title);
    await page.getByLabel("Body").pressSequentially(BODY);
  }

  async function expireTheSession() {
    const { stackEnv, author: person } = requirePeople();

    await withOwner(stackEnv, async (db) => {
      const aged = await db.query(
        "update private.staff_sessions set last_seen_at=clock_timestamp()-interval '61 minutes' where session_id in (select id from auth.sessions where user_id=$1)",
        [person.userId],
      );

      expect(aged.rowCount).toBe(1);
    });
  }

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
    await halfTypeANote(page);
    await page.route("**/api/assignment", (route) => route.abort());
    await page.waitForEvent(
      "requestfailed",
      (request) => new URL(request.url()).pathname === "/api/assignment",
    );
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
    await page.unroute("**/api/assignment");
    await expect(page.getByLabel("Body")).toBeHidden();
    await expect(page.getByLabel("Body")).toHaveValue(BODY);
    expect(await savedNotes()).toEqual([]);

    const [tab] = await Promise.all([
      page.waitForEvent("popup"),
      heldNotice(page).getByRole("link", { name: "Sign in again" }).click(),
    ]);

    await expect(tab).toHaveURL((url) => url.pathname === "/login");
    await expect(
      tab.getByText(
        "Your session ended for security. Sign in again to continue.",
      ),
    ).toBeVisible();
    await waitForHydratedForm(tab);
    await tab.getByLabel("Email").fill(requirePeople().author.email);
    await tab
      .getByLabel("Password", { exact: true })
      .fill(requirePeople().author.password);
    await tab.getByRole("button", { name: "Sign in" }).click();
    await expect(tab).toHaveURL((url) => url.pathname === NOTES);

    await page.bringToFront();
    await expect(heldNotice(page)).toBeHidden();
    await expect(page.getByLabel("Title")).toHaveValue(title);
    await expect(page.getByLabel("Body")).toBeVisible();
    await expect(page.getByLabel("Body")).toHaveValue(BODY);
    expect(await savedNotes(), "nothing was sent again by itself").toEqual([]);

    await page.getByRole("button", { name: "Save note" }).click();
    await expect(page.getByText("CRM note saved")).toBeVisible();
    expect(await savedNotes()).toEqual([BODY]);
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
    await expect(tab).toHaveURL((url) => url.pathname === "/login");

    await page.bringToFront();
    await expect(page).toHaveURL((url) => url.pathname === "/login");
    await expect(
      page.getByText(
        "You signed out in this browser. Unsaved changes on open pages were not kept.",
      ),
    ).toBeVisible();
    await expect(page.locator("textarea")).toHaveCount(0);
    expect(await savedNotes()).toEqual([]);
  });
});
