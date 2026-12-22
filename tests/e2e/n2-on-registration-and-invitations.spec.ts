import { randomBytes } from "node:crypto";

import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";

import {
  seedDonorPortalFixture,
  removeDonorPortalFixture,
} from "./helpers/auth-mail";
import { NAME, P_EMAIL, TA, proofReady, signIn, sql } from "./helpers/n2-on";
import { requestsOffName } from "./helpers/n2-on-hosts";
import {
  SENDER,
  SENDER_NAME,
  accountDigest,
  organizationSender,
  quote,
  sessionEmail,
} from "./helpers/n2-on-mail";
import type { SentMail } from "./helpers/n2-on-mail";

test.skip(!proofReady(), "run through bun run test:e2e:n2-on");

const mail = organizationSender();
const created: string[] = [];
const tag = () => randomBytes(6).toString("hex");
const phrase = () => `N2on-2b-${randomBytes(12).toString("base64url")}`;

test.afterAll(() => {
  for (const email of created) {
    const id = sql(`SELECT id FROM auth.users WHERE email = ${quote(email)}`);
    sql(
      `DELETE FROM public.membership_invitations WHERE tenant_id = '${TA}' AND email_normalized = ${quote(email)}`,
    );
    sql(
      `DELETE FROM public.protected_action_links WHERE recipient_email_normalized = ${quote(email)}`,
    );
    sql(
      `DELETE FROM private.link_issuance_windows WHERE kind = 'account' AND key_digest = ${accountDigest(email)}`,
    );
    sql(
      `DELETE FROM private.sign_in_windows WHERE kind = 'account' AND key_digest = ${accountDigest(email)}`,
    );

    if (!id) {
      continue;
    }

    sql(
      `DELETE FROM public.communication_events WHERE recipient_user_id = '${id}'`,
    );
    sql(`DELETE FROM private.login_link_epochs WHERE user_id = '${id}'`);
    sql(`DELETE FROM authz.memberships WHERE user_id = '${id}'`);
    sql(`DELETE FROM public.profiles WHERE id = '${id}'`);
    sql(`DELETE FROM auth.users WHERE id = '${id}'`);
  }
});

const mine = (email: string) =>
  mail.stub.sent.filter((sent) => sent.body.to[0] === email);

function requireN2OnDbUrl(): string {
  const dbUrl = process.env.N2_ON_DB_URL;

  if (!dbUrl) {
    throw new Error("Missing N2_ON_DB_URL");
  }

  return dbUrl;
}

async function mailed(email: string, count = 1): Promise<SentMail> {
  await expect.poll(() => mine(email).length, { timeout: 60_000 }).toBe(count);
  expect(mail.stub.refused, "every mail request was well formed").toEqual([]);
  const sent = mine(email)[count - 1];

  if (!sent) {
    throw new Error(`Expected mailed message #${count} for ${email}`);
  }

  expect(sent.authorization).toBe(`Bearer ${mail.senderKey}`);
  expect(sent.body.from).toBe(`${SENDER_NAME} <${SENDER}>`);
  expect(sent.body.to).toEqual([email]);

  return sent;
}

function linkIn(sent: SentMail, base: string) {
  const link = /open this link: (\S+)/.exec(sent.body.text)?.[1] ?? "";
  expect(sent.body.html).toContain(`href="${link}"`);
  const url = new URL(link);
  expect(url.hostname, "the link is on the organization's name").toBe(NAME);
  expect(url.search).toBe("");
  expect(url.pathname).toMatch(
    new RegExp(`^${base}/auth/link/[A-Za-z0-9_-]{43}$`),
  );
  expect(url.hash).toMatch(/^#v1\.[A-Za-z0-9_-]{43}$/);

  return { link, path: url.pathname };
}

async function press(page: Page, link: string, path: string) {
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "Continue" })).toBeVisible();

  const answered = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === path,
  );

  await page.getByRole("button", { name: "Continue" }).click();

  return (await answered).status();
}

async function signInWith(
  page: Page,
  loginPath: string,
  email: string,
  password: string,
): Promise<string> {
  await page.goto(loginPath);
  const button = page.getByRole("button", { name: /^Sign in$/ });
  await expect(button).toBeVisible();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.locator("#password").fill(password);
  await button.click();
  await page.waitForURL((url) => !url.pathname.endsWith("/login"));

  return new URL(page.url()).pathname;
}

function opener(browser: Browser, contexts: BrowserContext[]) {
  return async () => {
    const context = await browser.newContext();
    contexts.push(context);

    return context;
  };
}

async function register(
  fresh: () => Promise<BrowserContext>,
  email: string,
): Promise<string> {
  created.push(email);
  const asking = await (await fresh()).newPage();
  await asking.goto("/register");
  await asking.getByLabel("Email", { exact: true }).fill(email);
  await expect(asking.locator('input[type="password"]')).toHaveCount(0);
  await asking.getByRole("button", { name: "Create account" }).click();
  await expect(
    asking.getByText(`If ${email} can register here, we’ve sent it a link`),
  ).toBeVisible();

  const sent = await mailed(email);
  expect(sent.body.subject).toBe("Finish creating your account");
  const { link, path } = linkIn(sent, "");

  const pressing = await fresh();
  const page = await pressing.newPage();
  expect(await press(page, link, path)).toBe(200);
  await expect(
    page.getByRole("heading", { name: "Finish creating your account" }),
  ).toBeVisible();
  expect(
    sql(
      `SELECT email_confirmed_at IS NULL FROM auth.users WHERE email = ${quote(email)}`,
    ),
    "nothing is confirmed before the landing step",
  ).toBe("t");
  const password = phrase();
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.waitForURL(
    (address) => !address.pathname.startsWith("/auth/link/"),
  );
  await expect(page).toHaveURL((address) => address.pathname === "/auth/claim");
  expect(
    sessionEmail(await pressing.cookies()),
    "the browser that pressed is signed in as the person",
  ).toBe(email);

  const replay = await (await fresh()).newPage();
  expect(await press(replay, link, path)).toBe(409);

  return password;
}

async function invite(page: Page, email: string) {
  await signIn(page, P_EMAIL);
  await page.goto("/admin/~development/settings/teams");
  await page.getByRole("button", { name: /invite member/i }).click();
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Reason").fill("N2 on-mode invitation journey");
  await page.getByRole("button", { name: /create invitation/i }).click();
  await expect(page.getByText("Invitation sent")).toBeVisible();
  expect(await page.content(), "staff never see the link").not.toContain(
    "/auth/link/",
  );
  expect(await page.content()).not.toContain("/invite/");
}

const staffMemberships = (email: string) =>
  sql(
    `SELECT count(*) FROM authz.memberships m JOIN auth.users u ON u.id = m.user_id WHERE u.email = ${quote(email)} AND m.tenant_id = '${TA}' AND m.role = 'staff' AND m.is_active AND m.revoked_at IS NULL`,
  );

test("registration on the organization's name takes the address alone, mails one link from the organization to the donor doorway, sets the password typed after the press, and signs the person in; the link never works again", async ({
  browser,
}) => {
  const contexts: BrowserContext[] = [];

  try {
    const fresh = opener(browser, contexts);
    const email = `n2on-reg-${tag()}@donors.test`;
    const password = await register(fresh, email);
    const again = await (await fresh()).newPage();
    await signInWith(again, "/login", email, password);
    await expect(again).toHaveURL(
      (address) => address.pathname === "/auth/claim",
    );
  } finally {
    for (const context of contexts) {
      await context.close();
    }
  }
});

test("a new person's invitation is mailed from the organization, never shown to staff; the person types a password at the landing step, joins as staff and is signed in", async ({
  browser,
  page,
}) => {
  const contexts: BrowserContext[] = [];

  try {
    const fresh = opener(browser, contexts);
    const email = `n2on-new-${tag()}@staff.test`;
    created.push(email);
    await invite(page, email);
    const sent = await mailed(email);
    expect(sent.body.subject).toBe(`You’re invited to join ${SENDER_NAME}`);
    const { link, path } = linkIn(sent, "/admin");

    const joining = await fresh();
    const join = await joining.newPage();
    expect(await press(join, link, path)).toBe(200);
    await expect(
      join.getByRole("heading", { name: "Accept your invitation" }),
    ).toBeVisible();
    expect(staffMemberships(email)).toBe("0");
    const password = phrase();
    await join.getByLabel("Password").fill(password);
    await join.getByRole("button", { name: "Accept invitation" }).click();
    await join.waitForURL(
      (address) => !address.pathname.startsWith("/admin/auth/link/"),
    );
    expect(new URL(join.url()).pathname).toMatch(/^\/admin(\/|$)/);
    expect(sessionEmail(await joining.cookies())).toBe(email);
    expect(staffMemberships(email)).toBe("1");

    const replay = await (await fresh()).newPage();
    expect(await press(replay, link, path)).toBe(409);
  } finally {
    for (const context of contexts) {
      await context.close();
    }
  }
});

test("an existing login's invitation asks that login to sign in first in the same browser, then to accept, and never touches its password", async ({
  browser,
  page,
}) => {
  const contexts: BrowserContext[] = [];

  try {
    const fresh = opener(browser, contexts);
    const email = `n2on-known-${tag()}@donors.test`;
    const password = await register(fresh, email);
    await invite(page, email);
    const sent = await mailed(email, 2);
    const { link, path } = linkIn(sent, "/admin");

    const joining = await fresh();
    const join = await joining.newPage();
    expect(await press(join, link, path)).toBe(200);
    await expect(
      join.getByRole("heading", { name: "Sign in to accept your invitation" }),
    ).toBeVisible();
    await expect(join.locator('input[type="password"]')).toHaveCount(0);
    await join.getByRole("link", { name: "Sign in" }).click();
    await join.waitForURL((address) => address.pathname === "/admin/login");
    await signInWith(join, "/admin/login", email, password);

    expect(await press(join, link, path)).toBe(200);
    await expect(
      join.getByRole("heading", { name: "Accept your invitation" }),
    ).toBeVisible();
    await expect(join.locator('input[type="password"]')).toHaveCount(0);
    await join.getByRole("button", { name: "Accept invitation" }).click();
    await join.waitForURL(
      (address) => !address.pathname.startsWith("/admin/auth/link/"),
    );
    expect(new URL(join.url()).pathname).toMatch(/^\/admin(\/|$)/);
    expect(staffMemberships(email)).toBe("1");

    const check = await (await fresh()).newPage();
    expect(await signInWith(check, "/admin/login", email, password)).toMatch(
      /^\/admin(\/|$)/,
    );
  } finally {
    for (const context of contexts) {
      await context.close();
    }
  }
});

test("change of sign-in e-mail on the organization's name: the settings ask for both links, a press signed out spends nothing, the address changes only after both are confirmed in the signed-in browser, the old address is told, and no request leaves the organization's name", async ({
  browser,
}) => {
  const contexts: BrowserContext[] = [];
  const hosts = new Set<string>();
  const elsewhere = new Set<string>();
  const open = opener(browser, contexts);

  const fresh = async () => {
    const context = await open();
    context.on("request", (request) => {
      const url = new URL(request.url());
      hosts.add(url.host);

      if (url.hostname !== NAME) {
        elsewhere.add(
          `${url.host} ${request.resourceType()} ${request.method()} ${url.pathname} ${request.isNavigationRequest()}`,
        );
      }
    });

    return context;
  };

  try {
    const email = `n2on-change-${tag()}@donors.test`;
    const password = await register(fresh, email);

    const userId = sql(
      `SELECT id FROM auth.users WHERE email = ${quote(email)}`,
    );

    const newEmail = `n2on-changed-${tag()}@donors.test`;
    created.push(newEmail);

    const signedIn = await fresh();
    const page = await signedIn.newPage();
    await signInWith(page, "/login", email, password);
    await page.goto("/donor-dashboard/settings");
    await expect(page).toHaveURL(
      (address) => address.pathname === "/auth/claim",
    );
    const dbUrl = requireN2OnDbUrl();
    await seedDonorPortalFixture(dbUrl, userId, email);

    try {
      await page.goto("/donor-dashboard/settings");
      await page.getByRole("tab", { name: /security/i }).click();
      const form = page.getByRole("form", { name: "Change sign-in e-mail" });
      await form.getByLabel("New sign-in e-mail").fill(newEmail);
      await form.getByLabel("Current password").fill(password);
      await form
        .getByRole("button", { name: "Send confirmation links" })
        .click();
      await expect(form.getByRole("status")).toHaveText(
        "We’ve sent a link to your current address and one to the new address. Open both to change your sign-in e-mail.",
      );
    } finally {
      await removeDonorPortalFixture(dbUrl, userId);
    }

    const toCurrent = await mailed(email, 2);
    expect(toCurrent.body.subject).toBe(
      "Confirm the change of your sign-in e-mail",
    );
    const toNew = await mailed(newEmail);
    expect(toNew.body.subject).toBe("Confirm your new sign-in e-mail");
    const current = linkIn(toCurrent, "");
    const next = linkIn(toNew, "");

    const outsider = await (await fresh()).newPage();
    expect(await press(outsider, next.link, next.path)).toBe(401);
    await expect(
      outsider.getByRole("heading", { name: "Sign in to continue" }),
    ).toBeVisible();

    expect(await press(page, current.link, current.path)).toBe(200);
    await page.getByRole("button", { name: "Confirm" }).click();
    await expect(
      page.getByRole("heading", { name: "One more step" }),
    ).toBeVisible();
    expect(
      sql(`SELECT email FROM auth.users WHERE id = '${userId}'`),
      "one link alone changes nothing",
    ).toBe(email);

    expect(await press(page, next.link, next.path)).toBe(200);
    await page.getByRole("button", { name: "Confirm" }).click();
    await expect(
      page.getByRole("heading", { name: "Your sign-in e-mail is changed" }),
    ).toBeVisible();
    expect(sql(`SELECT email FROM auth.users WHERE id = '${userId}'`)).toBe(
      newEmail,
    );

    const notice = await mailed(email, 3);
    expect(notice.body.subject).toBe("Your sign-in e-mail was changed");
    expect(notice.body.text).not.toMatch(/https?:\/\//);

    const check = await (await fresh()).newPage();
    await signInWith(check, "/login", newEmail, password);
    await expect(check).toHaveURL(
      (address) => address.pathname === "/auth/claim",
    );
    expect(
      [...hosts].some((host) => new URL(`http://${host}`).hostname === NAME),
    ).toBe(true);
    expect(
      requestsOffName(elsewhere, process.env.N2_ON_SUPABASE_URL),
      "no page, redirect, mail link or Auth call leaves the organization's name; the only other request is the settings page's profile read through the Data API on the configured Supabase host (ADR 0019 decision 1)",
    ).toEqual([]);
  } finally {
    for (const context of contexts) {
      await context.close();
    }
  }
});
