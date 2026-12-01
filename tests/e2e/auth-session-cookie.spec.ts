import { expect, test, type Page, type Request } from "@playwright/test";

import {
  AUTH_MAIL_TENANT_ID,
  createConfirmedUser,
  deleteUser,
  readAuthMailEnv,
  uniqueTestEmail,
  waitForHydratedForm,
  warmUpRoutes,
  type AuthMailMembership,
} from "./helpers/auth-mail";
import { buildTenantPrefix } from "../../packages/auth/tenant-address";

/**
 * AL-2671 N6 pull request 1, control 1: the session cookie a page script
 * cannot read, the tab signal that replaces it in the page, the profile and
 * auth state from Core's route, and the browser's own data client writing
 * only a PKCE verifier. Loopback HTTP, so the cookie keeps its plain name and
 * no Secure; the unit suite proves the HTTPS name and attributes.
 */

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

test("signed in, no page script can read the session: the cookie is HttpOnly, SameSite=Lax, Path=/ and host-only, the page sees only the opaque tab signal, and the person and profile come from Core's route (AL-2671 N6 PR 1)", async ({
  page,
  baseURL,
}, testInfo) => {
  const surface = surfaceOf(testInfo.project.name);
  if (!surface || !env || !baseURL) return;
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

test("a sign-out in a second tab clears the tab signal, and the first tab gives way when the person returns to it (AL-2671 N6 PR 1)", async ({
  page,
  baseURL,
}, testInfo) => {
  const surface = surfaceOf(testInfo.project.name);
  if (!surface || !env || !baseURL) return;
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
    const ended = await second.evaluate(async () => {
      const response = await fetch("/api/auth/signout", { method: "POST" });
      return response.status;
    });
    expect(ended).toBe(200);
    expect(
      (await page.context().cookies()).some(
        (cookie) => SESSION.test(cookie.name) || cookie.name === "asym-session",
      ),
    ).toBe(false);

    await page.bringToFront();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page).toHaveURL(/\/login(?:\?|$)/, { timeout: 20_000 });
    await second.close();
  } finally {
    await deleteUser(env, userId);
  }
});

test("asking for a recovery link writes only the PKCE verifier, never a session cookie (AL-2671 N6 PR 1, ruling Q1)", async ({
  page,
  baseURL,
}, testInfo) => {
  const surface = surfaceOf(testInfo.project.name);
  if (!surface || !env || !baseURL) return;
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
    await expect(page.getByRole("status")).toContainText(
      `If an account uses ${email}`,
    );
    const names = (await page.evaluate(() => document.cookie))
      .split(";")
      .map((pair) => pair.trim().split("=", 1)[0])
      .filter((name) => name?.includes("auth-token"));
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^sb-[^.]+-auth-token-code-verifier$/);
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
  if (!surface?.settings || !env || !baseURL) return;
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
    await other.goto(surface.homePath);
    await expect(other).toHaveURL(/\/login(?:\?|$)/);
  } finally {
    await elsewhere.close();
    await deleteUser(env, userId);
  }
});
