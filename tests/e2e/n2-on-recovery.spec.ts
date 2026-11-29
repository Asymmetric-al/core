import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";

import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Response,
} from "@playwright/test";

import { NAME, Q_EMAIL, TA, proofReady, sql } from "./helpers/n2-on";
import {
  DOORWAY_HEADERS,
  doorwayPolicy,
} from "../../packages/api/src/auth/doorway-page";

test.skip(!proofReady(), "run through bun run test:e2e:n2-on");

const SENDER = "accounts@give-hope-demo.test";
const SENDER_NAME = "Give Hope Demo";
const DONOR_EMAIL = "two-organizations@donors.test";

interface SentMail {
  authorization: string | undefined;
  idempotencyKey: string | undefined;
  body: {
    from: string;
    to: string[];
    subject: string;
    text: string;
    html: string;
  };
}

function sentBody(raw: string): SentMail["body"] | null {
  let body: Partial<Record<keyof SentMail["body"], unknown>>;
  try {
    body = JSON.parse(raw);
  } catch {
    return null;
  }
  const texts = [body?.from, body?.subject, body?.text, body?.html];
  return texts.every((value) => typeof value === "string") &&
    Array.isArray(body.to) &&
    body.to.length > 0 &&
    body.to.every((to) => typeof to === "string")
    ? (body as SentMail["body"])
    : null;
}

async function mailStub(address: string) {
  const sent: SentMail[] = [];
  const refused: string[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (request.method !== "POST" || request.url !== "/emails") {
        response.writeHead(404).end();
        return;
      }
      const body = sentBody(Buffer.concat(chunks).toString("utf8"));
      if (!body) {
        refused.push(String(request.headers["content-type"] ?? ""));
        response
          .writeHead(400, { "content-type": "application/json" })
          .end(JSON.stringify({ message: "invalid email request" }));
        return;
      }
      sent.push({
        authorization: request.headers.authorization,
        idempotencyKey: request.headers["idempotency-key"] as
          string | undefined,
        body,
      });
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ id: `n2-on-${sent.length}` }));
    });
  });
  const url = new URL(address);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(url.port), url.hostname, () => resolve());
  });
  return {
    sent,
    refused,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function sessionEmail(cookies: { name: string; value: string }[]) {
  const value = cookies
    .filter((cookie) => /^sb-[^.]+-auth-token(\.\d+)?$/.test(cookie.name))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }))
    .map((cookie) => cookie.value)
    .join("");
  if (!value.startsWith("base64-")) return null;
  const session = JSON.parse(
    Buffer.from(value.slice(7), "base64url").toString("utf8"),
  ) as { access_token?: string };
  const claims = session.access_token?.split(".")[1];
  if (!claims) return null;
  return (
    JSON.parse(Buffer.from(claims, "base64url").toString("utf8")) as {
      email?: string;
    }
  ).email;
}

function sealSenderKey(plain: string, runKey: string): string {
  const key = createHash("sha256").update(runKey).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const payload = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    payload.toString("base64url"),
  ].join(":");
}

const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;
const accountDigest = (email: string) =>
  `encode(sha256(convert_to(${quote(email)}, 'UTF8')), 'hex')`;

function linkRow(selector: string) {
  const [status, email, surface, kind, row] = sql(
    `SELECT status || '|' || recipient_email_normalized || '|' || surface || '|' || kind || '|' || row_to_json(l)::text FROM public.protected_action_links l WHERE selector = ${quote(selector)}`,
  ).split("|");
  return { status, email, surface, kind, row: row ?? "" };
}

async function exactHeaders(response: Response, nonce: string) {
  const expected: Record<string, string> = {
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
  return {
    id: id!,
    hash: hash ?? "",
    hadEpoch:
      sql(
        `SELECT count(*) FROM private.login_link_epochs WHERE user_id = '${id}'`,
      ) !== "0",
  };
}

function restorePerson(email: string, saved: Saved) {
  sql(
    `UPDATE auth.users SET encrypted_password = ${quote(saved.hash)} WHERE id = '${saved.id}'`,
  );
  sql(
    `DELETE FROM public.protected_action_links WHERE tenant_id = '${TA}' AND recipient_user_id = '${saved.id}'`,
  );
  if (!saved.hadEpoch)
    sql(`DELETE FROM private.login_link_epochs WHERE user_id = '${saved.id}'`);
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

let stub: Awaited<ReturnType<typeof mailStub>>;
let savedSender: string | null | undefined;
const senderKey = `re_n2on_${randomBytes(12).toString("hex")}`;

test.beforeAll(async () => {
  const mailUrl = process.env.N2_ON_MAIL_URL ?? "";
  const runKey = process.env.N2_ON_RESEND_ENCRYPTION_KEY ?? "";
  expect(mailUrl, "the runner gives the mail stub's address").toMatch(
    /^http:\/\/localhost:\d+$/,
  );
  expect(runKey, "the runner gives the run's sender key").not.toBe("");
  stub = await mailStub(mailUrl);
  const snapshot = sql(
    `SELECT coalesce((SELECT row_to_json(s)::text FROM public.tenant_email_settings s WHERE tenant_id = '${TA}'), '')`,
  );
  savedSender = snapshot === "" ? null : snapshot;
  const sealed = sealSenderKey(senderKey, runKey);
  sql(
    savedSender
      ? `UPDATE public.tenant_email_settings SET is_connected = true, domain_authenticated = true, default_from_email = ${quote(SENDER)}, default_from_name = ${quote(SENDER_NAME)}, reply_to_email = NULL, resend_api_key_encrypted = ${quote(sealed)} WHERE tenant_id = '${TA}'`
      : `INSERT INTO public.tenant_email_settings (tenant_id, is_connected, domain_authenticated, default_from_email, default_from_name, resend_api_key_encrypted) VALUES ('${TA}', true, true, ${quote(SENDER)}, ${quote(SENDER_NAME)}, ${quote(sealed)})`,
  );
});

test.afterAll(async () => {
  await stub?.close();
  if (savedSender === undefined) return;
  sql(
    savedSender
      ? `UPDATE public.tenant_email_settings AS s SET is_connected = saved.is_connected, domain_authenticated = saved.domain_authenticated, default_from_email = saved.default_from_email, default_from_name = saved.default_from_name, reply_to_email = saved.reply_to_email, resend_api_key_encrypted = saved.resend_api_key_encrypted FROM json_populate_record(NULL::public.tenant_email_settings, ${quote(savedSender)}::json) AS saved WHERE s.tenant_id = '${TA}'`
      : `DELETE FROM public.tenant_email_settings WHERE tenant_id = '${TA}'`,
  );
});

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
    stub.sent.filter((mail) => mail.body.to[0] === person.email);
  await expect.poll(() => mine().length, { timeout: 60_000 }).toBe(1);
  expect(stub.refused, "every mail request was well formed").toEqual([]);
  const [mail] = mine();
  expect(mail!.authorization).toBe(`Bearer ${senderKey}`);
  expect(mail!.body.to).toEqual([person.email]);
  expect(mail!.body.from).toBe(`${SENDER_NAME} <${SENDER}>`);
  expect(mail!.body.subject).toBe("Reset your password");
  const link = /open this link: (\S+)/.exec(mail!.body.text)?.[1] ?? "";
  const url = new URL(link);
  expect(url.origin).toBe(new URL(process.env.N2_ON_BASE_URL!).origin);
  expect(url.hostname).toBe(NAME);
  const path = url.pathname;
  const selector = path.slice(`${person.base}/auth/link/`.length);
  expect(path).toBe(`${person.base}/auth/link/${selector}`);
  expect(selector).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const [, verifier] = /^#v1\.([A-Za-z0-9_-]{43})$/.exec(url.hash) ?? [];
  expect(verifier, "the fragment carries the verifier").toBeTruthy();
  expect(mail!.idempotencyKey).toBe(`auth-link:${selector}`);
  expect(mail!.body.html).toContain(`href="${link}"`);

  const issued = linkRow(selector);
  expect(issued).toMatchObject({
    status: "issued",
    email: person.email,
    surface: person.surface,
    kind: "recovery",
  });
  expect(issued.row).not.toContain(verifier!);

  const looking = await (await fresh()).newPage();
  const look = await looking.goto(path);
  expect(look?.status()).toBe(200);
  const html = (await look?.text()) ?? "";
  const nonce = /<script nonce="([^"]+)">/.exec(html)?.[1] ?? "";
  expect(nonce).not.toBe("");
  expect(html).toContain(`<style nonce="${nonce}">`);
  await exactHeaders(look!, nonce);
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
  for (const cookie of held)
    expect(cookie.value, cookie.name).not.toContain(verifier!);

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
  const stored = await press.evaluate(() =>
    JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
  );
  expect(stored).not.toContain(verifier!);
  expect(stored).not.toContain(password);
  await press.goto(person.home);
  expect(
    new URL(press.url()).pathname,
    "the person's home admits the session without asking to sign in",
  ).not.toMatch(/\/login$/);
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
    for (const context of contexts) await context.close();
    restorePerson(Q_EMAIL, saved);
  }
});

test("donor recovery on the organization's name goes through the donor doorway to the donor dashboard, and an account the sign-in limit has slowed still recovers", async ({
  browser,
}) => {
  const saved = savePerson(DONOR_EMAIL);
  const contexts: BrowserContext[] = [];
  try {
    const window = sql(
      `INSERT INTO private.sign_in_windows (kind, key_digest, window_start, hits) VALUES ('account', ${accountDigest(DONOR_EMAIL)}, date_bin(INTERVAL '15 minutes', now(), TIMESTAMPTZ '2000-01-01 00:00:00+00'), 10) ON CONFLICT (kind, key_digest, window_start) DO UPDATE SET hits = 10 RETURNING window_start::text`,
    ).split("\n")[0]!;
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
    for (const context of contexts) await context.close();
    restorePerson(DONOR_EMAIL, saved);
  }
});
