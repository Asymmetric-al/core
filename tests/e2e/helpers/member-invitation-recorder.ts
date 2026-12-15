import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { expect } from "@playwright/test";
import { z } from "zod";

import { memberInvitationEvent } from "../../../packages/api/src/workflows/events";
import { CORE_SENDER, CORE_SENDER_NAME } from "./auth-mail-core";
import type { CoreMail } from "./auth-mail-core";

const batchItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  data: z.unknown(),
});

const batchSchema = z.array(batchItemSchema);

export async function invitationRecorder() {
  const events = new Map<
    string,
    { id: string; data: ReturnType<typeof memberInvitationEvent.parse> }
  >();

  const accepted: string[] = [];
  const transport = { available: true };
  const uncertainKeys: string[] = [];

  async function handleRequest(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("content-type", "application/json");

    if (req.method === "POST" && req.url === "/emails") {
      uncertainKeys.push(String(req.headers["idempotency-key"]));
      res.writeHead(409).end(
        JSON.stringify({
          statusCode: 409,
          name: "invalid_idempotent_request",
          message: "Submission outcome unknown.",
        }),
      );

      return;
    }

    if (req.method !== "POST" || req.url !== "/e/local-invitation-events") {
      res.writeHead(404).end();

      return;
    }

    try {
      const chunks: Buffer[] = [];

      for await (const chunk of req) {
        if (Buffer.isBuffer(chunk)) {
          chunks.push(chunk);
        } else {
          chunks.push(Buffer.from(String(chunk)));
        }
      }

      const batch = batchSchema.parse(
        JSON.parse(Buffer.concat(chunks).toString("utf-8")),
      );

      if (!transport.available) {
        res.writeHead(400).end(
          JSON.stringify({
            statusCode: 400,
            error: "local event handoff unavailable",
          }),
        );

        return;
      }

      const ids: string[] = [];

      for (const item of batch) {
        const data = memberInvitationEvent.parse(item.data);

        if (
          item.name !== data.workflowName ||
          item.id !== `${data.workflowName}:${data.dispatchRequestId}`
        ) {
          throw new Error("Unexpected invitation event metadata");
        }

        accepted.push(data.subject.id);
        ids.push(item.id);
        events.set(data.subject.id, { id: item.id, data });
      }

      res.writeHead(200).end(JSON.stringify({ status: 200, ids }));
    } catch {
      res.writeHead(400).end();
    }
  }

  const server = createServer((req, res) => {
    handleRequest(req, res).catch(() => {
      res.writeHead(500).end();
    });
  });

  const port = Number(process.env.AUTH_MAIL_INVITATION_PORT || 3198);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });

  return {
    accepted,
    transport,
    events,
    uncertainKeys,
    origin: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((closeFailure) => {
          if (closeFailure) {
            reject(closeFailure);
          } else {
            resolve();
          }
        });
      }),
  };
}

export async function dispatchedLink(mail: CoreMail, email: string) {
  const messages = () => mail.stub().sent.filter((m) => m.body.to[0] === email);
  await expect.poll(() => messages().length).toBe(1);
  const [sent] = messages();

  if (!sent) {
    throw new Error(`Expected invitation mail for ${email}.`);
  }

  expect(sent.authorization === `Bearer ${mail.senderKey}`).toBe(true);
  expect(sent.body.from).toBe(`${CORE_SENDER_NAME} <${CORE_SENDER}>`);
  expect(Boolean(sent.idempotencyKey)).toBe(true);
  const link = /open this link: (\S+)/.exec(sent.body.text)?.[1] ?? "";
  const url = new URL(link);
  expect(sent.body.html.includes(`href="${link}"`)).toBe(true);
  expect(/^\/invite\/[A-Za-z0-9_-]{43}$/.test(url.pathname)).toBe(true);
  expect(/^#v1\.[A-Za-z0-9_-]{43}$/.test(url.hash)).toBe(true);

  return { link, path: url.pathname, subject: sent.body.subject };
}
