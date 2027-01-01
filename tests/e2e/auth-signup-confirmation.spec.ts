import { expect, test } from "@playwright/test";
import type { BrowserContext, Page, TestInfo } from "@playwright/test";

import {
  AUTH_MAIL_TENANT_ID,
  createConfirmedUser,
  deleteUser,
  findUserIdByEmail,
  passwordSignInStatus,
  readAuthMailEnv,
  removeGiverDonor,
  seedGiverDonor,
  uniqueTestEmail,
  waitForHydratedForm,
  warmUpRoutes,
} from "./helpers/auth-mail";
import type { AuthMailEnv } from "./helpers/auth-mail";
import {
  CORE_SENDER,
  CORE_SENDER_NAME,
  coreMailFor,
  entrySiteOf,
  pressCoreLink,
} from "./helpers/auth-mail-core";
import { ownerIds } from "./helpers/request-scope-reads";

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
    await warmUpRoutes(project.use.baseURL, [
      "/register",
      "/login",
      "/donor-dashboard",
      "/donor-dashboard/settings",
    ]);
  }
});

const authCookie = (cookies: { name: string }[]) =>
  cookies.some((cookie) => /^sb-.+-auth-token(\.\d+)?$/.test(cookie.name));

function requireDonorRun(testInfo: TestInfo, reason: string) {
  test.skip(testInfo.project.name !== "auth-mail-donor", reason);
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

function databaseOf(activeEnv: AuthMailEnv): string {
  if (!activeEnv.dbUrl) {
    throw new Error("Run this journey with `bun run test:e2e:auth-mail`.");
  }

  return activeEnv.dbUrl;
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

async function signInThroughTheForm(
  page: Page,
  email: string,
  password: string,
) {
  await page.goto("/login");
  await waitForHydratedForm(page);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

const mailTo = (address: string) =>
  mail.stub().sent.filter((one) => one.body.to[0] === address);

const signInEmailOf = (activeEnv: AuthMailEnv, userId: string) =>
  ownerIds(activeEnv, "select email from auth.users where id = $1", [userId]);

function expectLinkOnOrigin(
  sent: { link: string; path: string },
  origin: string,
) {
  expect(new URL(sent.link).origin, "the link opens on Core's donor name").toBe(
    origin,
  );
  expect(new URL(sent.link).search).toBe("");
  expect(sent.path).toMatch(/^\/auth\/link\/[A-Za-z0-9_-]{43}$/);
}

async function noticeTo(address: string) {
  await expect.poll(() => mailTo(address).length, { timeout: 120_000 }).toBe(2);
  expect(mail.stub().refused, "every mail request was well formed").toEqual([]);
  const notice = mailTo(address)[1];

  if (!notice) {
    throw new Error(`Expected the notice to ${address}.`);
  }

  return notice;
}

test("a new address registers only after arriving from the organization's website, by Core's mailed link, and lands signed in", async ({
  browser,
}, testInfo) => {
  const { activeEnv, baseURL } = requireDonorRun(
    testInfo,
    "Registration is open in the donor portal only.",
  );

  const origin = new URL(baseURL).origin;

  const email = uniqueTestEmail("wp1-4-signup");
  const password = "confirm me phrase";
  const siteId = await entrySiteOf(activeEnv, AUTH_MAIL_TENANT_ID);
  const asking = await browser.newContext({ baseURL: origin });
  const pressing = await browser.newContext({ baseURL: origin });

  try {
    const page = await asking.newPage();

    await page.goto("/register");
    await expect(
      page.getByText(/start from your organization’s website/),
    ).toBeVisible();
    await expect(page.getByLabel("Email")).toHaveCount(0);
    expect(
      await page.evaluate(async (address) => {
        const response = await fetch("/api/auth/registration", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: address }),
        });

        return response.status;
      }, email),
    ).toBe(200);
    await page.goto(`/auth/hand-off?site=${siteId}&to=login`);
    await expect(page).toHaveURL(`${origin}/login`);
    await page.goto("/register");
    await waitForHydratedForm(page);
    await expect(page.locator('input[type="password"]')).toHaveCount(0);
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(
      page.getByText("If that address can register, we’ve sent it a link"),
    ).toBeVisible();
    await expect(page.getByText(`Any link goes to ${email}`)).toBeVisible();
    expect(authCookie(await asking.cookies(origin))).toBe(false);
    expect(await passwordSignInStatus(activeEnv, email, password)).toBe(400);

    const sent = await mail.link(email);
    expect(sent.subject).toBe(
      `Finish creating your account with ${CORE_SENDER_NAME}`,
    );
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
      press
        .getByText(/Open this page from your organization’s website/)
        .filter({ visible: true }),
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

test("AL-2671 FR-114: a giver without an account finishes it with one mailed link, which also adds their record: no second mail and no claim page", async ({
  page,
}, testInfo) => {
  const { activeEnv, baseURL } = requireDonorRun(
    testInfo,
    "Registration is open in the donor portal only.",
  );

  const dbUrl = databaseOf(activeEnv);
  const origin = new URL(baseURL).origin;
  const email = uniqueTestEmail("fr114-one-link");
  const donorId = await seedGiverDonor(dbUrl, email);

  try {
    const siteId = await entrySiteOf(activeEnv, AUTH_MAIL_TENANT_ID);
    await page.goto(`${origin}/auth/hand-off?site=${siteId}&to=login`);
    await expect(page).toHaveURL(`${origin}/login`);
    await page.goto("/register");
    await waitForHydratedForm(page);
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText(`Any link goes to ${email}`)).toBeVisible();

    const sent = await mail.link(email);
    expect(await pressCoreLink(page, sent.link, sent.path)).toBe(200);
    await expect(
      page.getByText(
        /adds any giving history .+ can match to you by this address/,
      ),
    ).toBeVisible();
    await page.getByLabel("Password").fill("one link is enough");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: /^Welcome back/ }),
    ).toBeVisible();
    await expect(page).toHaveURL(`${origin}/donor-dashboard`);
    await expect(
      ownerIds(
        activeEnv,
        `select d.id from public.account_links al
           join auth.users u on u.id = al.user_id
           join public.donors d on d.tenant_id = al.tenant_id and d.party_id = al.party_id
          where u.email = $1`,
        [email],
      ),
    ).resolves.toEqual([donorId]);
    expect(mailTo(email)).toHaveLength(1);
  } finally {
    await removeGiverDonor(dbUrl, donorId);
    await deleteUserByEmailIfExists(activeEnv, email);
  }
});

test("a signed-in donor changes the sign-in e-mail on Core's donor name: the settings mail both links from the organization, a press signed out spends nothing, the address changes only after both are confirmed in the signed-in browser, the old address is told without a link, and the new address signs in", async ({
  browser,
}, testInfo) => {
  const { activeEnv, baseURL } = requireDonorRun(
    testInfo,
    "The change of sign-in e-mail is proved in the donor portal.",
  );

  const origin = new URL(baseURL).origin;
  const email = uniqueTestEmail("al2728-change-from");
  const newEmail = uniqueTestEmail("al2728-change-to");
  const password = "change my sign-in phrase";

  const contexts: BrowserContext[] = [];
  const unexpected: string[] = [];
  let issued = 0;

  const openPage = async () => {
    const context = await browser.newContext({
      baseURL: origin,
      serviceWorkers: "block",
    });

    contexts.push(context);
    context.on("request", (request) => {
      const url = new URL(request.url());

      if (url.origin !== origin) {
        unexpected.push(
          `${url.origin} ${request.method()} ${request.resourceType()}`,
        );
      } else if (
        request.method() === "POST" &&
        url.pathname === "/api/auth/email-change"
      ) {
        issued += 1;
      }
    });
    await context.route(
      (url) => url.origin !== origin,
      async (route) => {
        await route.abort("blockedbyclient");
      },
    );

    return await context.newPage();
  };

  const userId = await createConfirmedUser(activeEnv, {
    email,
    password,
    membership: { role: "donor" },
  });

  try {
    const page = await openPage();
    await signInThroughTheForm(page, email, password);
    await expect(page).toHaveURL(`${origin}/donor-dashboard`);
    await page.goto("/donor-dashboard/settings");
    await waitForHydratedForm(page);
    await page.getByRole("tab", { name: /security/i }).click();
    const form = page.getByRole("form", { name: "Change sign-in email" });
    await form.getByLabel("New sign-in email").fill(newEmail);
    await form.getByLabel("Current password").fill(password);
    await form.getByRole("button", { name: "Request email change" }).click();
    await expect(form.getByRole("status")).toHaveText(
      "Request received. Check both inboxes and confirm both links to change your sign-in email.",
    );

    const toCurrent = await mail.link(email);
    expect(toCurrent.subject).toBe(
      `Confirm the change of your sign-in e-mail for ${CORE_SENDER_NAME}`,
    );
    expectLinkOnOrigin(toCurrent, origin);
    const toNew = await mail.link(newEmail);
    expect(toNew.subject).toBe(
      `Confirm your new sign-in e-mail for ${CORE_SENDER_NAME}`,
    );
    expectLinkOnOrigin(toNew, origin);
    expect(mailTo(email).map((one) => one.body.to)).toEqual([[email]]);
    expect(mailTo(newEmail).map((one) => one.body.to)).toEqual([[newEmail]]);

    const signedOut = await openPage();
    expect(await pressCoreLink(signedOut, toNew.link, toNew.path)).toBe(401);
    await expect(
      signedOut.getByRole("heading", { name: "Sign in to continue" }),
    ).toBeVisible();

    expect(await pressCoreLink(page, toCurrent.link, toCurrent.path)).toBe(200);
    await expect(
      page.getByRole("heading", {
        name: "Confirm the change of your sign-in e-mail",
      }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Confirm" }).click();
    await expect(
      page.getByRole("heading", { name: "One more step" }),
    ).toBeVisible();
    expect(
      await signInEmailOf(activeEnv, userId),
      "one link alone changes nothing",
    ).toEqual([email]);

    expect(await pressCoreLink(page, toNew.link, toNew.path)).toBe(200);
    await expect(
      page.getByRole("heading", { name: "Confirm your new sign-in e-mail" }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Confirm" }).click();
    await expect(
      page.getByRole("heading", { name: "Your sign-in e-mail is changed" }),
    ).toBeVisible();
    await expect(
      page.getByText(
        `From now on, sign in with ${newEmail}. Your other devices were signed out.`,
      ),
    ).toBeVisible();

    const retry = await page.reload();
    expect(retry?.status()).toBe(410);
    await expect(
      page.getByRole("heading", { name: "This link can’t be used" }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/login",
    );
    await expect(page.getByText(newEmail)).toHaveCount(0);
    await expect(page.getByText(email)).toHaveCount(0);
    expect(await signInEmailOf(activeEnv, userId)).toEqual([newEmail]);

    const notice = await noticeTo(email);
    expect(notice.authorization).toBe(`Bearer ${mail.senderKey}`);
    expect(notice.body.from).toBe(`${CORE_SENDER_NAME} <${CORE_SENDER}>`);
    expect(notice.body.to).toEqual([email]);
    expect(notice.body.subject).toBe(
      `Your sign-in e-mail for ${CORE_SENDER_NAME} was changed`,
    );
    expect(notice.body.text).not.toMatch(/https?:\/\//);
    expect(notice.body.html).not.toContain("href=");
    expect(mailTo(newEmail)).toHaveLength(1);

    const check = await openPage();
    await signInThroughTheForm(check, newEmail, password);
    await expect(check).toHaveURL(`${origin}/donor-dashboard`);
    expect(await passwordSignInStatus(activeEnv, newEmail, password)).toBe(200);
    expect(await passwordSignInStatus(activeEnv, email, password)).toBe(400);
  } finally {
    try {
      await Promise.all(contexts.map((context) => context.close()));
    } finally {
      await deleteUser(activeEnv, userId);
    }
  }

  expect(issued, "one request for both links on the donor origin").toBe(1);
  expect(
    unexpected,
    "every browser request stays on Core's donor origin",
  ).toEqual([]);
});
