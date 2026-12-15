import { randomBytes } from "node:crypto";

import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, Response } from "@playwright/test";

import { NAME, Q_EMAIL, TA, proofReady, sql } from "./helpers/n2-on";
import {
  SENDER,
  SENDER_NAME,
  accountDigest,
  quote,
  sessionEmail,
  organizationSender,
} from "./helpers/n2-on-mail";
import {
  DOORWAY_HEADERS,
  doorwayPolicy,
} from "../../packages/api/src/auth/doorway-page";

test.skip(!proofReady(), "run through bun run test:e2e:n2-on");

const DONOR_EMAIL = "two-organizations@donors.test";

function linkRow(selector: string) {
  const [status, email, surface, kind, row] = sql(
    `SELECT status || '|' || recipient_email_normalized || '|' || surface || '|' || kind || '|' || row_to_json(l)::text FROM public.protected_action_links l WHERE selector = ${quote(selector)}`,
  ).split("|");

  return { status, email, surface, kind, row: row ?? "" };
}

async function exactHeaders(response: Response, nonce: string) {
  const expected = {
    ...Object.fromEntries(
      Object.entries(DOORWAY_HEADERS).map(([name, value]) => [
        name.toLowerCase(),
        value,
      ]),
    ),
    "content-security-policy": doorwayPolicy(nonce),
  };

  const all = await response.headersArray();

  for (const [name, value] of Object.entries(expected)) {
    expect(
      all.filter((header) => header.name.toLowerCase() === name),
      name,
    ).toEqual([expect.objectContaining({ value })]);
  }
}

interface Saved {
  id: string;
  hash: string;
  hadEpoch: boolean;
}

function savePerson(email: string): Saved {
  const [id, hash] = sql(
    `SELECT id || '|' || encrypted_password FROM auth.users WHERE email = ${quote(email)}`,
  ).split("|");

  if (!id) {
    throw new Error(`Missing user id for ${email}`);
  }

  return {
    id,
    hash: hash ?? "",
    hadEpoch:
      sql(
        `SELECT count(*) FROM private.login_link_epochs WHERE user_id = '${id}'`,
      ) !== "0",
  };
}

function seedSignInWindow(email: string): string {
  const windowStart = sql(
    `INSERT INTO private.sign_in_windows (kind, key_digest, window_start, hits) VALUES ('account', ${accountDigest(email)}, date_bin(INTERVAL '15 minutes', now(), TIMESTAMPTZ '2000-01-01 00:00:00+00'), 10) ON CONFLICT (kind, key_digest, window_start) DO UPDATE SET hits = 10 RETURNING window_start::text`,
  ).split("\n")[0];

  if (!windowStart) {
    throw new Error(`Missing sign-in window start for ${email}`);
  }

  return windowStart;
}

function restorePerson(email: string, saved: Saved) {
  sql(
    `UPDATE auth.users SET encrypted_password = ${quote(saved.hash)} WHERE id = '${saved.id}'`,
  );
  sql(
    `DELETE FROM public.protected_action_links WHERE tenant_id = '${TA}' AND recipient_user_id = '${saved.id}'`,
  );

  if (!saved.hadEpoch) {
    sql(`DELETE FROM private.login_link_epochs WHERE user_id = '${saved.id}'`);
  }

  sql(
    `DELETE FROM private.sign_in_windows WHERE kind = 'account' AND key_digest = ${accountDigest(email)}`,
  );
}

async function signInWith(
  browser: Browser,
  loginPath: string,
  email: string,
  password: string,
): Promise<string> {
  const context = await browser.newContext();

  try {
    const page = await context.newPage();
    await page.goto(loginPath);
    const button = page.getByRole("button", { name: /^Sign in$/ });
    await expect(button).toBeVisible();
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.locator("#password").fill(password);
    await button.click();
    await page.waitForURL((url) => !url.pathname.endsWith("/login"));

    return new URL(page.url()).pathname;
  } finally {
    await context.close();
  }
}

const mail = organizationSender();

async function recoverOnName(
  browser: Browser,
  contexts: BrowserContext[],
  person: { email: string; base: string; home: string; surface: string },
): Promise<string> {
  const fresh = async () => {
    const context = await browser.newContext();
    contexts.push(context);

    return context;
  };

  sql(
    `DELETE FROM private.link_issuance_windows WHERE kind = 'account' AND key_digest = ${accountDigest(person.email)}`,
  );

  const asking = await (await fresh()).newPage();
  await asking.goto(`${person.base}/forgot-password`);
  await asking.getByLabel("Email", { exact: true }).fill(person.email);
  await asking.getByRole("button", { name: "Send reset link" }).click();
  await expect(
    asking.getByText(
      `If an account uses ${person.email}, we’ve sent it a link`,
    ),
  ).toBeVisible();

  const mine = () =>
    mail.stub.sent.filter((sent) => sent.body.to[0] === person.email);

  await expect.poll(() => mine().length, { timeout: 60_000 }).toBe(1);
  expect(mail.stub.refused, "every mail request was well formed").toEqual([]);
  const [sent] = mine();

  if (!sent) {
    throw new Error(`Expected recovery email for ${person.email}`);
  }

  expect(sent.authorization).toBe(`Bearer ${mail.senderKey}`);
  expect(sent.body.to).toEqual([person.email]);
  expect(sent.body.from).toBe(`${SENDER_NAME} <${SENDER}>`);
  expect(sent.body.subject).toBe("Reset your password");
  const link = /open this link: (\S+)/.exec(sent.body.text)?.[1] ?? "";
  const url = new URL(link);
  const baseUrl = process.env.N2_ON_BASE_URL;

  if (!baseUrl) {
    throw new Error("Missing N2_ON_BASE_URL");
  }

  expect(url.origin).toBe(new URL(baseUrl).origin);
  expect(url.hostname).toBe(NAME);
  const path = url.pathname;
  const selector = path.slice(`${person.base}/auth/link/`.length);
  expect(path).toBe(`${person.base}/auth/link/${selector}`);
  expect(selector).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const [, verifier] = /^#v1\.([A-Za-z0-9_-]{43})$/.exec(url.hash) ?? [];
  expect(verifier, "the fragment carries the verifier").toBeTruthy();

  if (!verifier) {
    throw new Error("Expected verifier in link hash");
  }

  expect(sent.idempotencyKey).toBe(`auth-link:${selector}`);
  expect(sent.body.html).toContain(`href="${link}"`);

  const issued = linkRow(selector);
  expect(issued).toMatchObject({
    status: "issued",
    email: person.email,
    surface: person.surface,
    kind: "recovery",
  });
  expect(issued.row).not.toContain(verifier);

  const looking = await (await fresh()).newPage();
  const look = await looking.goto(path);
  expect(look?.status()).toBe(200);

  if (!look) {
    throw new Error(`Expected doorway response for ${path}`);
  }

  const html = await look.text();
  const nonce = /<script nonce="([^"]+)">/.exec(html)?.[1] ?? "";
  expect(nonce).not.toBe("");
  expect(html).toContain(`<style nonce="${nonce}">`);
  await exactHeaders(look, nonce);

  const head = await asking.evaluate(async (target) => {
    const response = await fetch(target, { method: "HEAD" });

    return {
      status: response.status,
      body: await response.text(),
      cache: response.headers.get("cache-control"),
    };
  }, path);

  expect(head).toEqual({
    status: 200,
    body: "",
    cache: DOORWAY_HEADERS["Cache-Control"],
  });
  expect(linkRow(selector).status, "GET and HEAD change nothing").toBe(
    "issued",
  );

  const pressing = await fresh();
  const press = await pressing.newPage();
  await press.goto(link);
  await expect(press.getByRole("heading", { name: "Continue" })).toBeVisible();
  expect(new URL(press.url()).hash, "the fragment leaves history").toBe("");
  expect(linkRow(selector).status, "opening the page redeems nothing").toBe(
    "issued",
  );

  const redeemed = press.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === path,
  );

  await press.getByRole("button", { name: "Continue" }).click();
  expect((await redeemed).status()).toBe(200);
  await expect(
    press.getByRole("heading", { name: "Choose a new password" }),
  ).toBeVisible();
  expect(linkRow(selector).status).toBe("redeemed");
  const held = await pressing.cookies(link);
  expect(held.find((cookie) => cookie.name === "asym_landing")).toMatchObject({
    domain: NAME,
    path,
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
  });

  for (const cookie of held) {
    expect(cookie.value, cookie.name).not.toContain(verifier);
  }

  const password = `N2on-new-${randomBytes(12).toString("base64url")}`;
  await press.getByLabel("New password").fill(password);
  await press.getByRole("button", { name: "Save new password" }).click();
  await press.waitForURL(
    (address) => !address.pathname.startsWith(`${person.base}/auth/link/`),
  );
  const landed = new URL(press.url()).pathname;
  expect(landed.startsWith(person.home), landed).toBe(true);
  expect(linkRow(selector).status).toBe("landed");
  expect(
    (await pressing.cookies(link)).find(
      (cookie) => cookie.name === "asym_landing",
    ),
  ).toBe(undefined);
  expect(
    sessionEmail(await pressing.cookies()),
    "the browser that pressed holds a session for the person",
  ).toBe(person.email);

  const stored = await press.evaluate(() => {
    const readStorage = (storage: Storage) =>
      Object.fromEntries(
        Array.from({ length: storage.length }, (_, index) =>
          storage.key(index),
        ).flatMap((key) =>
          key === null ? [] : ([[key, storage.getItem(key)]] as const),
        ),
      );

    return JSON.stringify([
      readStorage(localStorage),
      readStorage(sessionStorage),
    ]);
  });

  expect(stored).not.toContain(verifier);
  expect(stored).not.toContain(password);
  const home = await press.goto(person.home);
  expect(home?.ok(), "the person's home answers OK").toBe(true);
  const at = new URL(press.url()).pathname;
  expect(at.startsWith(person.home), at).toBe(true);
  expect(at, "never the sign-in or no-access page").not.toMatch(
    /\/(login|no-access)$/,
  );
  await expect(press.getByRole("button", { name: /^Sign in$/ })).toHaveCount(0);
  await expect(
    press
      .getByRole("button", { name: /^Account menu for / })
      .or(press.getByRole("link", { name: "Home", exact: true }))
      .first(),
    "signed-in content",
  ).toBeVisible();
  expect(sessionEmail(await pressing.cookies())).toBe(person.email);

  const replay = await (await fresh()).newPage();
  await replay.goto(link);

  const answered = replay.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === path,
  );

  await replay.getByRole("button", { name: "Continue" }).click();
  expect((await answered).status()).toBe(409);
  await expect(
    replay.getByRole("heading", { name: "This link was already opened" }),
  ).toBeVisible();
  expect(mine()).toHaveLength(1);

  return password;
}

test("staff recovery on the organization's name: the organization's own sender mails one link to the staff doorway, GET and HEAD change nothing, a deliberate press in another browser lands on a new password and signs the person in, and the link never works again", async ({
  browser,
}) => {
  const saved = savePerson(Q_EMAIL);
  const contexts: BrowserContext[] = [];

  try {
    const password = await recoverOnName(browser, contexts, {
      email: Q_EMAIL,
      base: "/admin",
      home: "/admin",
      surface: "staff",
    });

    expect(
      await signInWith(browser, "/admin/login", Q_EMAIL, password),
    ).toMatch(/^\/admin(\/|$)/);
  } finally {
    for (const context of contexts) {
      await context.close();
    }

    restorePerson(Q_EMAIL, saved);
  }
});

test("donor recovery on the organization's name goes through the donor doorway to the donor dashboard, and an account the sign-in limit has slowed still recovers", async ({
  browser,
}) => {
  const saved = savePerson(DONOR_EMAIL);
  const contexts: BrowserContext[] = [];

  try {
    const window = seedSignInWindow(DONOR_EMAIL);

    const password = await recoverOnName(browser, contexts, {
      email: DONOR_EMAIL,
      base: "",
      home: "/donor-dashboard",
      surface: "donor_account",
    });

    expect(
      sql(
        `SELECT coalesce((SELECT hits FROM private.sign_in_windows WHERE kind = 'account' AND key_digest = ${accountDigest(DONOR_EMAIL)} AND window_start = ${quote(window)}::timestamptz), 0)`,
      ),
      "recovery cleared the slowed account's count",
    ).toBe("0");
    expect(await signInWith(browser, "/login", DONOR_EMAIL, password)).toMatch(
      /^\/donor-dashboard(\/|$)/,
    );
  } finally {
    for (const context of contexts) {
      await context.close();
    }

    restorePerson(DONOR_EMAIL, saved);
  }
});
