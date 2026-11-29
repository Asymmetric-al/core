import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";

import {
  expect,
  test,
  type APIResponse,
  type Browser,
  type BrowserContext,
} from "@playwright/test";

import { NAME, Q_EMAIL, TA, proofReady, sql } from "./helpers/n2-on";
import {
  DOORWAY_HEADERS,
  doorwayPolicy,
} from "../../packages/api/src/auth/doorway-page";

test.skip(!proofReady(), "run through bun run test:e2e:n2-on");

const SENDER = "accounts@give-hope-demo.test";
const SENDER_NAME = "Give Hope Demo";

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

async function mailStub(address: string) {
  const sent: SentMail[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (request.method !== "POST" || request.url !== "/emails") {
        response.writeHead(404).end();
        return;
      }
      sent.push({
        authorization: request.headers.authorization,
        idempotencyKey: request.headers["idempotency-key"] as
          string | undefined,
        body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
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
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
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

function linkRow(selector: string) {
  const [status, email, surface, kind, row] = sql(
    `SELECT status || '|' || recipient_email_normalized || '|' || surface || '|' || kind || '|' || row_to_json(l)::text FROM public.protected_action_links l WHERE selector = ${quote(selector)}`,
  ).split("|");
  return { status, email, surface, kind, row: row ?? "" };
}

function exactHeaders(response: APIResponse, nonce: string) {
  const expected: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(DOORWAY_HEADERS).map(([name, value]) => [
        name.toLowerCase(),
        value,
      ]),
    ),
    "content-security-policy": doorwayPolicy(nonce),
  };
  const all = response.headersArray();
  for (const [name, value] of Object.entries(expected)) {
    expect(
      all.filter((header) => header.name.toLowerCase() === name),
      name,
    ).toEqual([expect.objectContaining({ value })]);
  }
}

async function signInWith(browser: Browser, password: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/admin/login");
  const button = page.getByRole("button", { name: /^Sign in$/ });
  await expect(button).toBeVisible();
  await page.getByLabel("Email", { exact: true }).fill(Q_EMAIL);
  await page.locator("#password").fill(password);
  await button.click();
  await page.waitForURL((url) => !url.pathname.endsWith("/login"));
  expect(new URL(page.url()).pathname).toMatch(/^\/admin(\/|$)/);
  await context.close();
}

test("recovery on the organization's name: the organization's own sender mails one link, GET and HEAD change nothing, a deliberate press in another browser lands on a new password and signs the person in, and the link never works again", async ({
  browser,
  request,
}) => {
  const mailUrl = process.env.N2_ON_MAIL_URL ?? "";
  const runKey = process.env.N2_ON_RESEND_ENCRYPTION_KEY ?? "";
  expect(mailUrl, "the runner gives the mail stub's address").toMatch(
    /^http:\/\/localhost:\d+$/,
  );
  expect(runKey, "the runner gives the run's sender key").not.toBe("");

  const [personId, savedHash] = sql(
    `SELECT id || '|' || encrypted_password FROM auth.users WHERE email = ${quote(Q_EMAIL)}`,
  ).split("|");
  const savedSender = sql(
    `SELECT coalesce((SELECT row_to_json(s)::text FROM public.tenant_email_settings s WHERE tenant_id = '${TA}'), '')`,
  );
  const hadEpoch =
    sql(
      `SELECT count(*) FROM private.login_link_epochs WHERE user_id = '${personId}'`,
    ) !== "0";
  const senderKey = `re_n2on_${randomBytes(12).toString("hex")}`;
  const sealed = sealSenderKey(senderKey, runKey);
  const stub = await mailStub(mailUrl);
  const contexts: BrowserContext[] = [];
  const fresh = async () => {
    const context = await browser.newContext();
    contexts.push(context);
    return context;
  };

  try {
    sql(
      `DELETE FROM private.link_issuance_windows WHERE kind = 'account' AND key_digest = encode(sha256(convert_to(${quote(Q_EMAIL)}, 'UTF8')), 'hex')`,
    );
    sql(
      savedSender
        ? `UPDATE public.tenant_email_settings SET is_connected = true, domain_authenticated = true, default_from_email = ${quote(SENDER)}, default_from_name = ${quote(SENDER_NAME)}, reply_to_email = NULL, resend_api_key_encrypted = ${quote(sealed)} WHERE tenant_id = '${TA}'`
        : `INSERT INTO public.tenant_email_settings (tenant_id, is_connected, domain_authenticated, default_from_email, default_from_name, resend_api_key_encrypted) VALUES ('${TA}', true, true, ${quote(SENDER)}, ${quote(SENDER_NAME)}, ${quote(sealed)})`,
    );

    const asking = await (await fresh()).newPage();
    await asking.goto("/admin/forgot-password");
    await asking.getByLabel("Email", { exact: true }).fill(Q_EMAIL);
    await asking.getByRole("button", { name: "Send reset link" }).click();
    await expect(
      asking.getByText(`If an account uses ${Q_EMAIL}, we’ve sent it a link`),
    ).toBeVisible();

    await expect.poll(() => stub.sent.length, { timeout: 60_000 }).toBe(1);
    const [mail] = stub.sent;
    expect(mail!.authorization).toBe(`Bearer ${senderKey}`);
    expect(mail!.body.to).toEqual([Q_EMAIL]);
    expect(mail!.body.from).toBe(`${SENDER_NAME} <${SENDER}>`);
    expect(mail!.body.subject).toBe("Reset your password");
    const link = /open this link: (\S+)/.exec(mail!.body.text)?.[1] ?? "";
    const url = new URL(link);
    expect(url.origin).toBe(new URL(process.env.N2_ON_BASE_URL!).origin);
    expect(url.hostname).toBe(NAME);
    const [, selector] =
      /^\/admin\/auth\/link\/([A-Za-z0-9_-]{43})$/.exec(url.pathname) ?? [];
    const [, verifier] = /^#v1\.([A-Za-z0-9_-]{43})$/.exec(url.hash) ?? [];
    expect(selector, "the link's path carries the selector").toBeTruthy();
    expect(verifier, "the fragment carries the verifier").toBeTruthy();
    expect(mail!.idempotencyKey).toBe(`auth-link:${selector}`);
    expect(mail!.body.html).toContain(`href="${link}"`);

    const issued = linkRow(selector!);
    expect(issued).toMatchObject({
      status: "issued",
      email: Q_EMAIL,
      surface: "staff",
      kind: "recovery",
    });
    expect(issued.row).not.toContain(verifier!);

    const path = url.pathname;
    const head = await request.head(path);
    expect(head.status()).toBe(200);
    expect(await head.body()).toHaveLength(0);
    const look = await request.get(path);
    expect(look.status()).toBe(200);
    const html = await look.text();
    const nonce = /<script nonce="([^"]+)">/.exec(html)?.[1] ?? "";
    expect(nonce).not.toBe("");
    expect(html).toContain(`<style nonce="${nonce}">`);
    exactHeaders(look, nonce);
    expect(linkRow(selector!).status, "GET and HEAD change nothing").toBe(
      "issued",
    );

    const pressing = await fresh();
    const press = await pressing.newPage();
    await press.goto(link);
    await expect(
      press.getByRole("heading", { name: "Continue" }),
    ).toBeVisible();
    expect(new URL(press.url()).hash, "the fragment leaves history").toBe("");
    expect(linkRow(selector!).status, "opening the page redeems nothing").toBe(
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
    expect(linkRow(selector!).status).toBe("redeemed");
    const held = await pressing.cookies(link);
    const landing = held.find((cookie) => cookie.name === "asym_landing");
    expect(landing).toMatchObject({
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
      (address) => !address.pathname.startsWith("/admin/auth/link/"),
    );
    const landed = new URL(press.url());
    expect(landed.pathname).toMatch(/^\/admin(\/|$)/);
    expect(landed.pathname).not.toMatch(/\/login$/);
    expect(linkRow(selector!).status).toBe("landed");
    const after = await pressing.cookies(link);
    expect(after.find((cookie) => cookie.name === "asym_landing")).toBe(
      undefined,
    );
    expect(
      (await pressing.cookies()).some(
        (cookie) =>
          cookie.name.startsWith("sb-") && cookie.name.includes("auth-token"),
      ),
      "the person is signed in",
    ).toBe(true);
    const stored = await press.evaluate(() =>
      JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
    );
    expect(stored).not.toContain(verifier!);
    expect(stored).not.toContain(password);

    await signInWith(browser, password);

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
    expect(stub.sent).toHaveLength(1);
  } finally {
    for (const context of contexts) await context.close();
    await stub.close();
    sql(
      `UPDATE auth.users SET encrypted_password = ${quote(savedHash ?? "")} WHERE id = '${personId}'`,
    );
    sql(
      `DELETE FROM public.protected_action_links WHERE tenant_id = '${TA}' AND recipient_user_id = '${personId}'`,
    );
    if (!hadEpoch)
      sql(
        `DELETE FROM private.login_link_epochs WHERE user_id = '${personId}'`,
      );
    sql(
      savedSender
        ? `UPDATE public.tenant_email_settings AS s SET is_connected = saved.is_connected, domain_authenticated = saved.domain_authenticated, default_from_email = saved.default_from_email, default_from_name = saved.default_from_name, reply_to_email = saved.reply_to_email, resend_api_key_encrypted = saved.resend_api_key_encrypted FROM json_populate_record(NULL::public.tenant_email_settings, ${quote(savedSender)}::json) AS saved WHERE s.tenant_id = '${TA}'`
        : `DELETE FROM public.tenant_email_settings WHERE tenant_id = '${TA}'`,
    );
  }
});
