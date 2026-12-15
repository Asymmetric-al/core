import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import {
  AUTH_MAIL_TENANT_ID,
  createConfirmedUser,
  deleteUser,
  passwordSignInStatus,
  readAuthMailEnv,
  uniqueTestEmail,
  waitForHydratedForm,
  warmUpRoutes,
} from "./helpers/auth-mail";
import type { AuthMailMembership } from "./helpers/auth-mail";
import { coreMailFor, pressCoreLink } from "./helpers/auth-mail-core";
import { buildTenantPrefix } from "../../packages/auth/tenant-address";

/**
 * WP0b acceptance, AL-2671: a password recovery round trip succeeds in each
 * app with the switch off. The organization's own sender mails Core's link,
 * which opens on the app's own name; a deliberate press leads to a new
 * password and a signed-in home. Runs under `playwright.auth-mail.config.ts`,
 * against a local Supabase stack; skipped anywhere else.
 */

const TENANT_HOME = buildTenantPrefix(AUTH_MAIL_TENANT_ID, null);

interface RecoverySurface {
  membership: AuthMailMembership;
  homePath: string;
}

const SURFACES = {
  "auth-mail-donor": {
    membership: { role: "donor" },
    homePath: "/donor-dashboard",
  },
  "auth-mail-admin": {
    membership: {
      role: "staff",
      staffRole: "development",
      tenantId: AUTH_MAIL_TENANT_ID,
    },
    homePath: TENANT_HOME,
  },
  "auth-mail-missionary": {
    membership: { role: "missionary", tenantId: AUTH_MAIL_TENANT_ID },
    homePath: TENANT_HOME,
  },
} satisfies Record<string, RecoverySurface>;

const env = readAuthMailEnv();
const mail = coreMailFor(env, () => [AUTH_MAIL_TENANT_ID]);

function getSurface(projectName: string): RecoverySurface | undefined {
  return Object.entries(SURFACES).find(([name]) => name === projectName)?.[1];
}

function requireRecoveryRun(projectName: string, baseURL: string | undefined) {
  const surface = getSurface(projectName);
  test.skip(!surface, "Runs only under playwright.auth-mail.config.ts.");
  test.skip(!env, "Needs a local Supabase stack.");
  test.skip(!baseURL, "Needs a baseURL.");

  if (!surface || !env || !baseURL) {
    throw new Error("Missing password recovery run configuration");
  }

  return { surface, activeEnv: env, baseURL };
}

async function expectTenantPage(page: Page, homePath: string) {
  if (homePath !== TENANT_HOME) {
    return;
  }

  await expect(page.locator("[data-tenant-scope]")).toHaveCount(1);
  await expect(page.locator("[data-tenant-scope]")).toHaveAttribute(
    "data-tenant-scope",
    TENANT_HOME,
  );
}

test.beforeAll(async () => {
  const { project } = test.info();
  const surface = getSurface(project.name);

  if (env && surface && project.use.baseURL) {
    await warmUpRoutes(project.use.baseURL, [
      "/login",
      "/forgot-password",
      surface.homePath,
    ]);
  }
});

test("a recovery link mailed by the organization ends signed in with the new password, and works once", async ({
  browser,
  page,
  baseURL,
}, testInfo) => {
  const {
    surface,
    activeEnv,
    baseURL: activeBaseURL,
  } = requireRecoveryRun(testInfo.project.name, baseURL);

  const email = uniqueTestEmail(`wp0b-recovery-${surface.membership.role}`);
  const oldPassword = "old recovery phrase";
  const newPassword = "new recovery phrase";

  const userId = await createConfirmedUser(activeEnv, {
    email,
    password: oldPassword,
    membership: surface.membership,
  });

  const home = new URL(surface.homePath, activeBaseURL).toString();

  try {
    await page.goto("/login");
    await waitForHydratedForm(page);
    await page.getByRole("link", { name: "Forgot password?" }).click();
    await expect(page).toHaveURL(/\/forgot-password$/);
    await waitForHydratedForm(page);
    await page.getByRole("textbox", { name: "Email" }).fill(email);
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(
      page.getByText(`If an account uses ${email}, we’ve sent it a link`),
    ).toBeVisible();

    const sent = await mail.link(email);
    expect(sent.subject).toBe("Reset your password");
    expect(new URL(sent.link).origin, "the link opens on this app").toBe(
      new URL(activeBaseURL).origin,
    );

    const pressing = await browser.newContext({ baseURL: activeBaseURL });

    try {
      const press = await pressing.newPage();
      expect(await pressCoreLink(press, sent.link, sent.path)).toBe(200);
      await expect(
        press.getByRole("heading", { name: "Choose a new password" }),
      ).toBeVisible();
      await press.getByLabel("New password").fill(newPassword);
      await press.getByRole("button", { name: "Save new password" }).click();
      await expect(press).toHaveURL(home);
      await expectTenantPage(press, surface.homePath);

      expect(await passwordSignInStatus(activeEnv, email, newPassword)).toBe(
        200,
      );
      expect(await passwordSignInStatus(activeEnv, email, oldPassword)).toBe(
        400,
      );
    } finally {
      await pressing.close();
    }

    const fresh = await browser.newContext({ baseURL: activeBaseURL });

    try {
      const signIn = await fresh.newPage();
      await signIn.goto("/login");
      await waitForHydratedForm(signIn);
      await signIn.getByLabel("Email").fill(email);
      await signIn.getByLabel("Password", { exact: true }).fill(newPassword);
      await signIn.getByRole("button", { name: "Sign in" }).click();
      await expect(signIn).toHaveURL(home);
      await expectTenantPage(signIn, surface.homePath);

      const replay = await fresh.newPage();
      expect(await pressCoreLink(replay, sent.link, sent.path)).toBe(409);
      await expect(
        replay.getByRole("heading", { name: "This link was already opened" }),
      ).toBeVisible();
    } finally {
      await fresh.close();
    }
  } finally {
    await deleteUser(activeEnv, userId);
  }
});
