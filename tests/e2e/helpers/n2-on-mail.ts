import {
  createCipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { createServer } from "node:http";

import { z } from "zod";

const sentBodySchema = z.object({
  from: z.string(),
  to: z.array(z.string()).min(1),
  subject: z.string(),
  text: z.string(),
  html: z.string(),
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

export type MailStub = Awaited<ReturnType<typeof mailStub>>;
