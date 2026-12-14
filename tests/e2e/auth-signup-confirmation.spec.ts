import { expect, test } from "@playwright/test";
import type { TestInfo } from "@playwright/test";

import {
  AUTH_MAIL_TENANT_ID,
  deleteUser,
  findUserIdByEmail,
  passwordSignInStatus,
  readAuthMailEnv,
  uniqueTestEmail,
  waitForHydratedForm,
  warmUpRoutes,
} from "./helpers/auth-mail";
import type { AuthMailEnv } from "./helpers/auth-mail";
import {
  coreMailFor,
  entrySiteOf,
  pressCoreLink,
} from "./helpers/auth-mail-core";

/**
 * WP1.4 acceptance, AL-2671, on the local stack with the switch off: a new
 * address arrives from the organization's website, registers with its address
 * alone, receives the organization's mail with Core's link, and lands signed
 * in on the account claim page after choosing a password. Registration is open in
 * the donor portal only. Runs under `playwright.auth-mail.config.ts`; skipped
 * anywhere else.
 */

const env = readAuthMailEnv();
const mail = coreMailFor(env, () => [AUTH_MAIL_TENANT_ID]);

test.beforeAll(async () => {
  const { project } = test.info();

  if (env && project.name === "auth-mail-donor" && project.use.baseURL) {
    await warmUpRoutes(project.use.baseURL, ["/register", "/donor-dashboard"]);
  }
});

const authCookie = (cookies: { name: string }[]) =>
  cookies.some((cookie) => /^sb-.+-auth-token(\.\d+)?$/.test(cookie.name));

function requireSignupRun(testInfo: TestInfo) {
  test.skip(
    testInfo.project.name !== "auth-mail-donor",
    "Registration is open in the donor portal only.",
  );
  test.skip(!env, "Needs a local Supabase stack.");

  if (!env) {
    throw new Error("Needs a local Supabase stack.");
  }

  const baseURL = testInfo.project.use.baseURL;

  if (!baseURL) {
    throw new Error("The donor project has no base URL.");
  }

  return { activeEnv: env, baseURL };
}

async function deleteUserByEmailIfExists(
  activeEnv: AuthMailEnv,
  email: string,
) {
  const userId = await findUserIdByEmail(activeEnv, email);

  if (userId) {
    await deleteUser(activeEnv, userId);
  }
}

test("a new address registers only after arriving from the organization's website, by Core's mailed link, and lands signed in", async ({
  browser,
}, testInfo) => {
  const { activeEnv, baseURL } = requireSignupRun(testInfo);

  const origin = new URL(baseURL).origin;

  const email = uniqueTestEmail("wp1-4-signup");
  const password = "confirm me phrase";
  const siteId = await entrySiteOf(activeEnv, AUTH_MAIL_TENANT_ID);
  const asking = await browser.newContext({ baseURL: origin });
  const pressing = await browser.newContext({ baseURL: origin });

  try {
    const page = await asking.newPage();

    const register = async () => {
      await page.goto("/register");
      await waitForHydratedForm(page);
      await expect(page.locator('input[type="password"]')).toHaveCount(0);
      await page.getByLabel("Email").fill(email);
      await page.getByRole("button", { name: "Create account" }).click();
      await expect(
        page.getByText(`If ${email} can register here, we’ve sent it a link`),
      ).toBeVisible();
    };

    await register();
    await page.goto(`/auth/hand-off?site=${siteId}&to=login`);
    await expect(page).toHaveURL(`${origin}/login`);
    await register();
    expect(authCookie(await asking.cookies(origin))).toBe(false);
    expect(await passwordSignInStatus(activeEnv, email, password)).toBe(400);

    const sent = await mail.link(email);
    expect(sent.subject).toBe("Finish creating your account");
    expect(new URL(sent.link).origin).toBe(origin);

    const press = await pressing.newPage();
    expect(await pressCoreLink(press, sent.link, sent.path)).toBe(200);
    await expect(
      press.getByRole("heading", { name: "Finish creating your account" }),
    ).toBeVisible();
    await press.getByLabel("Password").fill(password);
    await press.getByRole("button", { name: "Create account" }).click();
    await expect(press).toHaveURL(`${origin}/auth/claim`);
    expect(authCookie(await pressing.cookies(origin))).toBe(true);
    expect(await passwordSignInStatus(activeEnv, email, password)).toBe(200);
    await pressing.clearCookies({ name: "asym-entry-site" });
    await press.goto(`${origin}/auth/claim`);
    await expect(
      press.getByText(/Open this page from your organization’s website/),
    ).toBeVisible();
    await expect(
      press.getByRole("button", { name: "Switch account" }),
    ).toBeVisible();

    const replay = await asking.newPage();
    expect(await pressCoreLink(replay, sent.link, sent.path)).toBe(409);
    expect(
      mail.stub().sent.filter((one) => one.body.to[0] === email),
      "the request without the website's hand-off mailed nothing",
    ).toHaveLength(1);
  } finally {
    await asking.close();
    await pressing.close();
    await deleteUserByEmailIfExists(activeEnv, email);
  }
});
