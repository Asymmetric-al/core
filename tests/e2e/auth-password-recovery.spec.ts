import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { z } from "zod";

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
import type { AuthMailEnv, AuthMailMembership } from "./helpers/auth-mail";
import {
  CORE_SENDER_NAME,
  coreMailFor,
  pressCoreLink,
} from "./helpers/auth-mail-core";
import { withOwner } from "./helpers/request-scope-reads";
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

const ACCOUNT_KEY = "encode(sha256(convert_to($1, 'UTF8')), 'hex')";

const windowReadySchema = z.object({ ready: z.boolean() });
const heldWindowSchema = z.object({ window_start: z.string() });

const refusedCountsSchema = z.array(
  z.object({ active: z.boolean(), hits: z.number() }),
);

const signInRefusalSchema = z.object({
  code: z.literal("SIGN_IN_REFUSED"),
  error: z.string(),
});

async function holdAtSignInLimit(activeEnv: AuthMailEnv, email: string) {
  return await withOwner(activeEnv, async (db) => {
    await expect
      .poll(
        async () => {
          const clock = await db.query(
            `SELECT now() + interval '45 seconds' <
          date_bin(interval '15 minutes', now(), timestamptz '2000-01-01 00:00:00+00') +
          interval '15 minutes' AS ready`,
          );

          return windowReadySchema.parse(clock.rows[0]).ready;
        },
        {
          timeout: 60_000,
          message: "the current sign-in window has time for the next action",
        },
      )
      .toBe(true);

    const { rows } = await db.query(
      `WITH held AS (
         INSERT INTO private.sign_in_windows (kind, key_digest, window_start, hits)
         SELECT 'account', ${ACCOUNT_KEY},
           date_bin(interval '15 minutes', now(), timestamptz '2000-01-01 00:00:00+00') + gap, hits
         FROM (VALUES (interval '0 minutes', 10), (interval '15 minutes', 4)) AS windows(gap, hits)
         ON CONFLICT (kind, key_digest, window_start) DO UPDATE SET hits = excluded.hits
         RETURNING window_start
       )
       SELECT min(window_start)::text AS window_start FROM held`,
      [email],
    );

    return heldWindowSchema.parse(rows[0]).window_start;
  });
}

async function refusedCounts(
  activeEnv: AuthMailEnv,
  email: string,
  windowStart: string,
) {
  return await withOwner(activeEnv, async (db) =>
    refusedCountsSchema.parse(
      (
        await db.query(
          `SELECT window_start = $2::timestamptz AS active, hits
             FROM private.sign_in_windows
            WHERE kind = 'account' AND key_digest = ${ACCOUNT_KEY}
              AND window_start IN ($2::timestamptz, $2::timestamptz + interval '15 minutes')
            ORDER BY window_start`,
          [email, windowStart],
        )
      ).rows,
    ),
  );
}

async function forgetSignInLimit(activeEnv: AuthMailEnv, email: string) {
  await withOwner(activeEnv, (db) =>
    db.query(
      `DELETE FROM private.sign_in_windows WHERE kind = 'account' AND key_digest = ${ACCOUNT_KEY}`,
      [email],
    ),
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
    await holdAtSignInLimit(activeEnv, email);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(oldPassword);

    const slowed = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/auth/sign-in",
    );

    await page.getByRole("button", { name: "Sign in" }).click();
    const refusal = await slowed;
    expect(refusal.status(), "the limit refuses the right password").toBe(401);
    const shown = signInRefusalSchema.parse(await refusal.json()).error;
    await expect(
      page.getByRole("alert").filter({ hasText: shown }),
    ).toBeVisible();
    await page.getByRole("link", { name: "Forgot password?" }).click();
    await expect(page).toHaveURL(/\/forgot-password$/);
    await waitForHydratedForm(page);
    await page.getByRole("textbox", { name: "Email" }).fill(email);
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(
      page.getByText("If an account uses that address, we’ve sent it a link"),
    ).toBeVisible();
    await expect(page.getByText(`Any link goes to ${email}`)).toBeVisible();

    const sent = await mail.link(email);
    expect(sent.subject).toBe(`Reset your password for ${CORE_SENDER_NAME}`);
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
      const savedIn = await holdAtSignInLimit(activeEnv, email);
      await press.getByRole("button", { name: "Save new password" }).click();
      await expect(press).toHaveURL(home);
      await expectTenantPage(press, surface.homePath);

      expect(await passwordSignInStatus(activeEnv, email, newPassword)).toBe(
        200,
      );
      expect(await passwordSignInStatus(activeEnv, email, oldPassword)).toBe(
        400,
      );
      expect(
        await refusedCounts(activeEnv, email, savedIn),
        "recovery clears only the window active at save",
      ).toEqual([
        { active: true, hits: 0 },
        { active: false, hits: 4 },
      ]);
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
    try {
      await deleteUser(activeEnv, userId);
    } finally {
      await forgetSignInLimit(activeEnv, email);
    }
  }
});
