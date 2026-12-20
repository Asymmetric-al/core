import {
  createCipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { createServer } from "node:http";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { TA, sql } from "./n2-on";

export const SENDER = "accounts@give-hope-demo.test";
export const SENDER_NAME = "Give Hope Demo";

const sentBodySchema = z.object({
  from: z.string(),
  to: z.array(z.string()).min(1),
  subject: z.string(),
  text: z.string(),
  html: z.string(),
});

const sessionTokenSchema = z.object({
  access_token: z.string().optional(),
});

const tokenClaimsSchema = z.object({
  email: z.string().optional(),
});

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
  let parsedJson: unknown;

  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return null;
  }

  const parsed = sentBodySchema.safeParse(parsedJson);

  return parsed.success ? parsed.data : null;
}

export async function mailStub(address: string) {
  const sent: SentMail[] = [];
  const refused: string[] = [];
  const refuseTo = new Set<string>();

  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (request.method !== "POST" || request.url !== "/emails") {
        response.writeHead(404).end();

        return;
      }

      const body = sentBody(Buffer.concat(chunks).toString("utf-8"));

      if (!body) {
        refused.push(request.headers["content-type"] ?? "");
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

      const rawIdempotencyKey = request.headers["idempotency-key"];

      const idempotencyKey = Array.isArray(rawIdempotencyKey)
        ? rawIdempotencyKey[0]
        : rawIdempotencyKey;

      sent.push({
        authorization: request.headers.authorization,
        idempotencyKey,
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
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}

export function sessionEmail(cookies: { name: string; value: string }[]) {
  const value = cookies
    .filter((cookie) => /^sb-[^.]+-auth-token(\.\d+)?$/.test(cookie.name))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }))
    .map((cookie) => cookie.value)
    .join("");

  if (!value.startsWith("base64-")) {
    return null;
  }

  const session = sessionTokenSchema.parse(
    JSON.parse(Buffer.from(value.slice(7), "base64url").toString("utf-8")),
  );

  const claims = session.access_token?.split(".")[1];

  if (!claims) {
    return null;
  }

  return tokenClaimsSchema.parse(
    JSON.parse(Buffer.from(claims, "base64url").toString("utf-8")),
  ).email;
}

export function sealSenderKey(plain: string, runKey: string): string {
  const key = createHash("sha256").update(runKey).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);

  const payload = Buffer.concat([
    cipher.update(plain, "utf-8"),
    cipher.final(),
  ]);

  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    payload.toString("base64url"),
  ].join(":");
}

export const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

export const accountDigest = (email: string) =>
  `encode(sha256(convert_to(${quote(email)}, 'UTF8')), 'hex')`;

export type MailStub = Awaited<ReturnType<typeof mailStub>>;

export function organizationSender() {
  const senderKey = `re_n2on_${randomBytes(12).toString("hex")}`;
  let activeStub: MailStub | null = null;
  let savedSender: string | null | undefined;

  const handle = {
    senderKey,
    get stub(): MailStub {
      if (!activeStub) {
        throw new Error("The mail stub has not been initialized yet.");
      }

      return activeStub;
    },
  };

  test.beforeAll(async () => {
    const mailUrl = process.env.N2_ON_MAIL_URL ?? "";
    const runKey = process.env.N2_ON_RESEND_ENCRYPTION_KEY ?? "";
    expect(mailUrl, "the runner gives the mail stub's address").toMatch(
      /^http:\/\/localhost:\d+$/,
    );
    expect(runKey, "the runner gives the run's sender key").not.toBe("");
    activeStub = await mailStub(mailUrl);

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
    await activeStub?.close();
    activeStub = null;

    if (savedSender === undefined) {
      return;
    }

    sql(
      savedSender
        ? `UPDATE public.tenant_email_settings AS s SET is_connected = saved.is_connected, domain_authenticated = saved.domain_authenticated, default_from_email = saved.default_from_email, default_from_name = saved.default_from_name, reply_to_email = saved.reply_to_email, resend_api_key_encrypted = saved.resend_api_key_encrypted FROM json_populate_record(NULL::public.tenant_email_settings, ${quote(savedSender)}::json) AS saved WHERE s.tenant_id = '${TA}'`
        : `DELETE FROM public.tenant_email_settings WHERE tenant_id = '${TA}'`,
    );
  });

  return handle;
}
