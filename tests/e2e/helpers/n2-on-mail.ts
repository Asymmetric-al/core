import {
  createCipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { createServer } from "node:http";

import { expect, test } from "@playwright/test";

import { TA, sql } from "./n2-on";

export const SENDER = "accounts@give-hope-demo.test";
export const SENDER_NAME = "Give Hope Demo";

export interface SentMail {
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

export async function mailStub(address: string) {
  const invitationEvents: Array<{ id: string; data: unknown }> = [];
  const sent: SentMail[] = [];
  const refused: string[] = [];
  const refuseTo = new Set<string>();
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (
        request.method === "POST" &&
        request.url === "/e/local-invitation-events"
      ) {
        let batch: unknown;
        try {
          batch = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          /* rejected below */
        }
        if (
          !Array.isArray(batch) ||
          !batch.every(
            (item) =>
              item.name === "membership/invitation.requested" &&
              typeof item.id === "string",
          )
        ) {
          response.writeHead(400).end();
          return;
        }
        for (const item of batch)
          invitationEvents.push({ id: item.id, data: item.data });
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(
            JSON.stringify({ status: 200, ids: batch.map((item) => item.id) }),
          );
        return;
      }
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
      if (body.to.some((to) => refuseTo.has(to))) {
        response.writeHead(422, { "content-type": "application/json" }).end(
          JSON.stringify({
            statusCode: 422,
            name: "validation_error",
            message: "The provider refused this message.",
          }),
        );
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
        .end(JSON.stringify({ id: `n2-on-${randomUUID()}` }));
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
    refuseTo,
    invitationEvents,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export function sessionEmail(cookies: { name: string; value: string }[]) {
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

export function sealSenderKey(plain: string, runKey: string): string {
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

export const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;
export const accountDigest = (email: string) =>
  `encode(sha256(convert_to(${quote(email)}, 'UTF8')), 'hex')`;

export type MailStub = Awaited<ReturnType<typeof mailStub>>;

export function organizationSender() {
  const senderKey = `re_n2on_${randomBytes(12).toString("hex")}`;
  const handle = { senderKey, stub: null as unknown as MailStub };
  let savedSender: string | null | undefined;

  test.beforeAll(async () => {
    const mailUrl = process.env.N2_ON_MAIL_URL ?? "";
    const runKey = process.env.N2_ON_RESEND_ENCRYPTION_KEY ?? "";
    expect(mailUrl, "the runner gives the mail stub's address").toMatch(
      /^http:\/\/localhost:\d+$/,
    );
    expect(runKey, "the runner gives the run's sender key").not.toBe("");
    handle.stub = await mailStub(mailUrl);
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
    await handle.stub?.close();
    if (savedSender === undefined) return;
    sql(
      savedSender
        ? `UPDATE public.tenant_email_settings AS s SET is_connected = saved.is_connected, domain_authenticated = saved.domain_authenticated, default_from_email = saved.default_from_email, default_from_name = saved.default_from_name, reply_to_email = saved.reply_to_email, resend_api_key_encrypted = saved.resend_api_key_encrypted FROM json_populate_record(NULL::public.tenant_email_settings, ${quote(savedSender)}::json) AS saved WHERE s.tenant_id = '${TA}'`
        : `DELETE FROM public.tenant_email_settings WHERE tenant_id = '${TA}'`,
    );
  });

  return handle;
}
