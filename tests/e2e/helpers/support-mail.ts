import { execFile } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { text } from "node:stream/consumers";

import type { JsonObject } from "@asym/database/types";
import { expect } from "@playwright/test";
import { z } from "zod";

import { runDetached } from "../../../apps/admin/lib/detached";
import { serverEnv } from "../../../scripts/e2e/server-env.mjs";
import type { AuthMailEnv } from "./auth-mail";
import { authMailMailPort } from "./auth-mail-core";
import { requireValue } from "./require-value";

const mailSchema = z.object({
  from: z.string(),
  to: z.string(),
  reply_to: z.string(),
  subject: z.string(),
  html: z.string(),
  text: z.string(),
  headers: z.record(z.string(), z.string()),
  tags: z.array(z.object({ name: z.string(), value: z.string() })),
});

const eventsSchema = z.array(
  z.looseObject({
    id: z.string(),
    data: z.looseObject({ subject: z.looseObject({ id: z.string() }) }),
  }),
);

const storedSchema = z.object({
  accepted: z.literal(true),
  dispatch: z.literal("dispatched"),
  inboundEmailRowId: z.string(),
});

type ProviderAnswer =
  | "accept"
  | "accept-and-cut"
  | "cut"
  | "missing_required_field"
  | "validation_error";

export interface ProviderCall {
  authorization: string | undefined;
  key: string;
  raw: string;
  mail: z.infer<typeof mailSchema>;
}

export interface PersonsMail {
  messageId: string;
  from: string;
  answersAt: string;
  to: string;
  subject: string;
  text: string;
  thread?: readonly string[];
}

type Handle = (
  request: IncomingMessage,
  response: ServerResponse,
) => Promise<void>;

function reply(response: ServerResponse, status: number, body: JsonObject) {
  response
    .writeHead(status, { "content-type": "application/json" })
    .end(JSON.stringify(body));
}

function refuse(response: ServerResponse, statusCode: number, name: string) {
  const message = `The stand-in answered ${name}.`;
  reply(response, statusCode, { statusCode, name, message });
}

async function listen(address: URL, handle: Handle) {
  const answer = async (request: IncomingMessage, response: ServerResponse) => {
    try {
      await handle(request, response);
    } catch (error) {
      console.error("The mail stand-in could not read a request", error);
      response.writeHead(500).end();
    }
  };

  const server = createServer((request, response) => {
    runDetached(answer(request, response));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(address.port), address.hostname, resolve);
  });

  return () =>
    new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
      server.closeAllConnections();
    });
}

function mailProvider() {
  const received = new Map<string, PersonsMail>();
  const taken = new Map<string, { id: string; raw: string }>();
  const calls: ProviderCall[] = [];
  const answers: ProviderAnswer[] = [];

  function take(response: ServerResponse, key: string, raw: string) {
    const answer = answers.shift() ?? "accept";
    const before = taken.get(key);

    if (answer === "missing_required_field" || answer === "validation_error") {
      refuse(response, 422, answer);

      return;
    }

    if (answer === "cut") {
      response.destroy();

      return;
    }

    if (before && before.raw !== raw) {
      refuse(response, 409, "invalid_idempotent_request");

      return;
    }

    const { id } = before ?? { id: randomUUID() };
    taken.set(key, { id, raw });

    if (answer === "accept-and-cut") {
      response.destroy();
    } else {
      reply(response, 200, { id });
    }
  }

  function show(response: ServerResponse, id: string, part?: string) {
    const mail = received.get(id);

    if (!mail) {
      refuse(response, 404, "not_found");

      return;
    }

    if (part === "attachments") {
      reply(response, 200, { object: "list", has_more: false, data: [] });

      return;
    }

    reply(response, 200, {
      object: "email",
      id,
      from: mail.from,
      to: [mail.to],
      cc: [],
      bcc: [],
      reply_to: [mail.answersAt],
      subject: mail.subject,
      text: mail.text,
      html: null,
      created_at: new Date().toISOString(),
      message_id: mail.messageId,
      headers: {
        "message-id": mail.messageId,
        "reply-to": mail.answersAt,
        ...(mail.thread && {
          "in-reply-to": mail.thread.at(-1),
          references: mail.thread.join(" "),
        }),
      },
      attachments: [],
    });
  }

  const handle: Handle = async (request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://localhost");

    if (request.method === "POST" && pathname === "/emails") {
      const raw = await text(request);
      const key = String(request.headers["idempotency-key"]);
      const mail = mailSchema.parse(JSON.parse(raw));
      const { authorization } = request.headers;
      calls.push({ authorization, key, raw, mail });
      take(response, key, raw);
    } else {
      const [, id, part] =
        /^\/emails\/receiving\/([^/]+)(?:\/([^/]+))?$/.exec(pathname) ?? [];

      show(response, id ?? "", part);
    }
  };

  return { answers, calls, handle, received, taken };
}

function signedHeaders(body: string, secret: string) {
  const id = `msg_${randomUUID()}`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");

  const signature = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${body}`)
    .digest("base64");

  return {
    "content-type": "application/json",
    "svix-id": id,
    "svix-timestamp": timestamp,
    "svix-signature": `v1,${signature}`,
  };
}

function runJob(settings: Record<string, string>, event: string[]) {
  const file = "tests/e2e/helpers/run-support-mail-job.ts";
  const env = { ...settings, NODE_ENV: "test" as const };

  return new Promise<void>((resolve, reject) => {
    execFile("bun", ["--no-env-file", file, ...event], { env }, (failure) => {
      if (failure) {
        reject(new Error(failure.message, { cause: failure }));
      } else {
        resolve();
      }
    });
  });
}

export async function supportMail(env: AuthMailEnv, adminOrigin: string) {
  const {
    AUTH_MAIL_INVITATION_PORT: eventsPort = "3198",
    AUTH_MAIL_RESEND_ENCRYPTION_KEY: sealingKey = "",
    AUTH_MAIL_RESEND_WEBHOOK_SECRET: webhookSecret = "",
  } = process.env;

  expect(sealingKey, "run through bun run test:e2e:auth-mail").not.toBe("");
  expect(webhookSecret, "run through bun run test:e2e:auth-mail").not.toBe("");

  const provider = mailProvider();
  const events = new Map<string, string>();
  const mailAddress = new URL(`http://localhost:${authMailMailPort()}`);
  const eventsAddress = new URL(`http://127.0.0.1:${eventsPort}`);
  const closeProvider = await listen(mailAddress, provider.handle);

  const closeEvents = await listen(eventsAddress, async (request, response) => {
    const sent = eventsSchema.parse(JSON.parse(await text(request)));

    for (const event of sent) {
      events.set(event.data.subject.id, JSON.stringify(event));
    }

    reply(response, 200, { status: 200, ids: sent.map(({ id }) => id) });
  });

  const jobEnv = serverEnv({
    NEXT_PUBLIC_SUPABASE_URL: env.supabaseUrl,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: env.anonKey,
    SUPABASE_SERVICE_ROLE_KEY: env.serviceRoleKey,
    RESEND_BASE_URL: mailAddress.origin,
    RESEND_API_KEY: "re_fixture_not_a_key",
    RESEND_ENCRYPTION_KEY: sealingKey,
    SUPPORT_REPLY_SENDING_ENABLED: "true",
    SKIP_ENV_VALIDATION: "1",
    CORE_SERVE_UNDER_PATHS: "0",
  });

  async function post(type: string, data: JsonObject, secret = webhookSecret) {
    const created_at = new Date().toISOString();
    const body = JSON.stringify({ type, created_at, data });

    return await fetch(new URL("/api/email/webhooks/resend", adminOrigin), {
      method: "POST",
      headers: signedHeaders(body, secret),
      body,
    });
  }

  async function arrive(mail: PersonsMail, secret?: string) {
    const id = randomUUID();
    provider.received.set(id, mail);

    const data = {
      email_id: id,
      message_id: mail.messageId,
      from: mail.from,
      to: [mail.to],
      cc: [],
      bcc: [],
      subject: mail.subject,
    };

    return await post("email.received", data, secret);
  }

  return {
    calls: provider.calls,
    answerNext: (...answers: ProviderAnswer[]) => {
      provider.answers.push(...answers);
    },
    forge: async (mail: PersonsMail) => {
      const secret = `whsec_${Buffer.from(randomUUID()).toString("base64")}`;
      const response = await arrive(mail, secret);

      return response.status;
    },
    receive: async (mail: PersonsMail) => {
      const response = await arrive(mail);
      expect(response.status, await response.clone().text()).toBe(200);
      const { inboundEmailRowId } = storedSchema.parse(await response.json());
      const event = events.get(inboundEmailRowId);
      await runJob(jobEnv, [requireValue(event, "an event for the email")]);

      return inboundEmailRowId;
    },
    report: async (type: string, call: ProviderCall, messageId: string) => {
      const { key, mail } = call;

      const response = await post(type, {
        email_id: requireValue(provider.taken.get(key), "a taken message").id,
        message_id: messageId,
        from: mail.from,
        to: [mail.to],
        subject: mail.subject,
        tags: Object.fromEntries(mail.tags.map((one) => [one.name, one.value])),
      });

      expect(response.status, await response.clone().text()).toBe(200);
      expect(await response.json()).toMatchObject({
        accepted: true,
        resolutionSource: "record",
      });
    },
    runSchedule: () => runJob(jobEnv, []),
    close: async () => {
      await closeProvider();
      await closeEvents();
    },
  };
}

export type SupportMail = Awaited<ReturnType<typeof supportMail>>;
