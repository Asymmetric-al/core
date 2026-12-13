import { expect, test } from "@playwright/test";
import type { Page, Request } from "@playwright/test";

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
import { withOwner } from "./helpers/request-scope-reads";
import { buildTenantPrefix } from "../../packages/auth/tenant-address";

const TENANT_HOME = buildTenantPrefix(AUTH_MAIL_TENANT_ID, null);

const SURFACES: Record<
  string,
  {
    membership: AuthMailMembership;
    homePath: string;
    settings?: string;
    securityTab?: boolean;
  }
> = {
  "auth-mail-donor": {
    membership: { role: "donor" },
    homePath: "/donor-dashboard",
    settings: "/donor-dashboard/settings",
    securityTab: true,
  },
  "auth-mail-admin": {
    membership: {
      role: "staff",
      staffRole: "finance",
      tenantId: AUTH_MAIL_TENANT_ID,
    },
    homePath: TENANT_HOME,
  },
  "auth-mail-missionary": {
    membership: { role: "missionary", tenantId: AUTH_MAIL_TENANT_ID },
    homePath: TENANT_HOME,
    settings: `${TENANT_HOME}/settings`,
  },
};

const env = readAuthMailEnv();
const PASSWORD = "n6 session cookie phrase";
const SESSION = /^sb-[^.]+-auth-token(?:\.\d+)?$/;

test.beforeAll(async () => {
  const { project } = test.info();
  const surface = SURFACES[project.name];

  if (env && surface && project.use.baseURL) {
    await warmUpRoutes(project.use.baseURL, [
      "/login",
      surface.homePath,
      ...(surface.settings ? [surface.settings] : []),
    ]);
  }
});

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await waitForHydratedForm(page);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
}

function surfaceOf(name: string) {
  const surface = SURFACES[name];
  test.skip(!surface, "Runs only under playwright.auth-mail.config.ts.");
  test.skip(!env, "Needs a local Supabase stack.");

  return surface;
}

test("signed in, no page script can read the session: the cookie is HttpOnly, SameSite=Lax, Path=/ and host-only (on loopback HTTP, so without Secure or __Host-, which the unit suite proves over HTTPS), the page sees only the opaque tab signal, and the person and profile come from Core's route (AL-2671 N6 PR 1)", async ({
  page,
  baseURL,
}, testInfo) => {
  const surface = surfaceOf(testInfo.project.name);

  if (!surface || !env || !baseURL) {
    return;
  }

  const email = uniqueTestEmail(`n6-cookie-${surface.membership.role}`);

  const userId = await createConfirmedUser(env, {
    email,
    password: PASSWORD,
    membership: surface.membership,
  });

  const requests: Request[] = [];
  page.on("request", (request) => requests.push(request));

  try {
    await signIn(page, email);
    await expect(page).toHaveURL(new URL(surface.homePath, baseURL).toString());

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

    const here = new URL(baseURL);
    const otherHost = new URL(baseURL);
    otherHost.hostname =
      here.hostname === "localhost" ? "127.0.0.1" : "localhost";

    const sentTo = async (origin: string) =>
      (await page.context().cookies(origin))
        .map((cookie) => cookie.name)
        .filter((name) => SESSION.test(name) || name === "asym-session");

    expect((await sentTo(here.origin)).length).toBeGreaterThan(0);
    expect(await sentTo(otherHost.origin)).toEqual([]);
    const signal = jar.find((cookie) => cookie.name === "asym-session");
    expect(signal?.httpOnly).toBe(false);
    expect(signal?.value).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(visible).toContain(`asym-session=${signal!.value}`);

    const provider = new URL(env.supabaseUrl).origin;
    expect(
      requests
        .map((request) => new URL(request.url()))
        .filter((url) => url.origin === provider)
        .map((url) => url.pathname),
    ).toEqual([]);
  } finally {
    await deleteUser(env, userId);
  }
});

test("a sign-out in a second tab clears the tab signal, and both sign-in pages respond and close after the first tab regains focus (AL-2671 N6 PR 1; D-18, addendum 2: the tab may already be giving way when the focus is dispatched)", async ({
  page,
  baseURL,
}, testInfo) => {
  const surface = surfaceOf(testInfo.project.name);

  if (!surface || !env || !baseURL) {
    return;
  }

  const email = uniqueTestEmail(`n6-tabs-${surface.membership.role}`);

  const userId = await createConfirmedUser(env, {
    email,
    password: PASSWORD,
    membership: surface.membership,
  });

  try {
    await signIn(page, email);
    await expect(page).toHaveURL(new URL(surface.homePath, baseURL).toString());
    await waitForHydratedForm(page);

    const second = await page.context().newPage();
    await second.goto(surface.homePath);
    await waitForHydratedForm(second);
    await second
      .getByRole("button", {
        name: /^(account menu for .+|open profile menu)$/i,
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
      .catch((error: Error) => {
        if (!error.message.includes("Execution context was destroyed")) {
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
    await deleteUser(env, userId);
  }
});

test("asking for a recovery link writes no auth cookie at all: Core's route issues the link (AL-2671 N6 PR 1, ruling Q1; base: the PKCE verifier)", async ({
  page,
  baseURL,
}, testInfo) => {
  const surface = surfaceOf(testInfo.project.name);

  if (!surface || !env || !baseURL) {
    return;
  }

  const email = uniqueTestEmail(`n6-pkce-${surface.membership.role}`);

  const userId = await createConfirmedUser(env, {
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
      page
        .getByRole("status")
        .filter({ hasText: `If an account uses ${email}` }),
    ).toBeVisible();

    const names = (await page.evaluate(() => document.cookie))
      .split(";")
      .map((pair) => pair.trim().split("=", 1)[0])
      .filter((name) => name?.includes("auth-token"));

    expect(names).toEqual([]);
  } finally {
    await deleteUser(env, userId);
  }
});

test("Sign out other devices ends the other sessions through Core's route and keeps this one (AL-2671 N6 PR 1)", async ({
  page,
  baseURL,
  browser,
}, testInfo) => {
  const surface = surfaceOf(testInfo.project.name);
  test.skip(
    !surface?.settings,
    "Mission Control's pages carry no Sign out other devices button.",
  );

  if (!surface?.settings || !env || !baseURL) {
    return;
  }

  const email = uniqueTestEmail(`n6-others-${surface.membership.role}`);

  const userId = await createConfirmedUser(env, {
    email,
    password: PASSWORD,
    membership: surface.membership,
  });

  const elsewhere = await browser.newContext({ baseURL });

  try {
    const other = await elsewhere.newPage();
    await signIn(other, email);
    await expect(other).toHaveURL(
      new URL(surface.homePath, baseURL).toString(),
    );

    await signIn(page, email);
    await expect(page).toHaveURL(new URL(surface.homePath, baseURL).toString());
    await page.goto(surface.settings);
    await waitForHydratedForm(page);

    if (surface.securityTab) {
      await page.getByRole("tab", { name: /security/i }).click();
    }

    await page.getByRole("button", { name: "Sign out other devices" }).click();
    await expect(
      page.getByText("You’re signed out everywhere else."),
    ).toBeVisible();

    await page.reload();
    await expect(page).toHaveURL(new URL(surface.settings, baseURL).toString());
    await other.goto(surface.homePath).catch((error: Error) => {
      if (!error.message.includes("net::ERR_ABORTED")) {
        throw error;
      }
    });
    await expect(other).toHaveURL(/\/login(?:\?|$)/);
  } finally {
    await elsewhere.close();
    await deleteUser(env, userId);
  }
});

test("a thirteen-hour session ends for staff and remains usable for a donor-only login", async ({
  page,
  baseURL,
}, testInfo) => {
  const surface = surfaceOf(testInfo.project.name);
  test.skip(
    surface?.membership.role === "missionary",
    "The control in this case is donor-only.",
  );

  if (!surface || !env || !baseURL) {
    return;
  }

  const email = uniqueTestEmail(`n6-age-${surface.membership.role}`);

  const user = await createConfirmedUser(env, {
    email,
    password: PASSWORD,
    membership: surface.membership,
  });

  try {
    await signIn(page, email);
    await expect(page).toHaveURL(new URL(surface.homePath, baseURL).href);
    await withOwner(env, async (db) => {
      const result = await db.query(
        "update auth.sessions set created_at = clock_timestamp() - interval '13 hours' where user_id=$1",
        [user],
      );

      expect(result.rowCount).toBe(1);
    });
    const res = await page.request.get(surface.homePath, { maxRedirects: 0 });

    if (surface.membership.role === "staff") {
      expect(res.status()).toBe(307);
      expect(res.headers()["cache-control"]).toContain("no-store");
      expect(new URL(res.headers().location!, baseURL).origin).toBe(
        new URL(baseURL).origin,
      );
      expect(new URL(res.headers().location!, baseURL).pathname).toBe("/login");
      const cookies = await page.context().cookies();
      expect(
        cookies.some((c) => SESSION.test(c.name) || c.name === "asym-session"),
      ).toBe(false);
    } else {
      expect(res.status()).toBe(200);
    }
  } finally {
    await deleteUser(env, user);
  }
});

test("an unattended staff session expires on the next read of a page a tenant administrator keeps open (D-18, AL-2910 fix round H5: Eve is for platform operators only, so the Members page's own read of /api/admin/users carries the case the Eve polls carried; no admin page a non-operator reaches polls on an interval, so the page's read is sent again with its own scope headers and the browser's cookies)", async ({
  page,
  baseURL,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "auth-mail-admin",
    "Mission Control only.",
  );

  if (!baseURL || !env) {
    return;
  }

  const email = uniqueTestEmail("idle-poll");

  const user = await createConfirmedUser(env, {
    email,
    password: PASSWORD,
    membership: {
      role: "staff",
      staffRole: "finance",
      tenantId: AUTH_MAIL_TENANT_ID,
    },
  });

  try {
    await withOwner(env, (db) =>
      db.query(
        "update authz.memberships set is_tenant_admin=true where user_id=$1 and tenant_id=$2 and role='staff'",
        [user, AUTH_MAIL_TENANT_ID],
      ),
    );
    await signIn(page, email);
    await expect(page).toHaveURL(new URL(TENANT_HOME, baseURL).href);

    const isRead = (request: Request) =>
      request.method() === "GET" &&
      new URL(request.url()).pathname.endsWith("/api/admin/users");

    const [initial] = await Promise.all([
      page.waitForResponse((response) => isRead(response.request())),
      page.goto(`${TENANT_HOME}/settings/teams`),
    ]);

    expect(initial.status(), initial.url()).toBe(200);
    expect(await initial.finished()).toBeNull();
    await page.waitForLoadState("networkidle");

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
    await withOwner(env, async (db) => {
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
    await deleteUser(env, user);
  }
});
