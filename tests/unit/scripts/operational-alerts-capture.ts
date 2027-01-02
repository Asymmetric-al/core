import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { text as bodyOf } from "node:stream/consumers";

import { z } from "zod";

const mailSchema = z.strictObject({
  from: z.string(),
  to: z.array(z.string()).length(1),
  subject: z.string(),
  text: z.string(),
});

export interface CapturedMail {
  id: string;
  key: string;
  to: string;
  subject: string;
  text: string;
}

const digestOf = (text: string) =>
  createHash("sha256").update(text).digest("hex");

export async function startCapture() {
  const mails: CapturedMail[] = [];
  const accepted: CapturedMail[] = [];
  const files = new Map<string, string>();
  const attempts: string[] = [];
  const lookups: string[] = [];

  const answers = {
    send: "accept" as
      | "accept"
      | "refuse"
      | "timeout"
      | "conflict"
      | "reject"
      | "accept and hang up"
      | "accept and stall"
      | "redirect",
    delivery: new Map<string, string>(),
    health: new Map<string, { status: number; body: string }>(),
  };

  const server = createServer((request, response) => {
    (async () => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");

      const reply = (status: number, body: string) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(body);
      };

      if (request.method === "POST" && url.pathname === "/emails") {
        const key = String(request.headers["idempotency-key"]);
        attempts.push(key);
        const mail = mailSchema.parse(JSON.parse(await bodyOf(request)));

        if (answers.send === "refuse") {
          reply(503, JSON.stringify({ message: "secret provider detail" }));

          return;
        }

        if (answers.send === "timeout") {
          reply(408, JSON.stringify({ message: "request_timeout" }));

          return;
        }

        if (answers.send === "conflict") {
          reply(409, JSON.stringify({ message: "idempotency_conflict" }));

          return;
        }

        if (answers.send === "reject") {
          reply(422, JSON.stringify({ name: "validation_error" }));

          return;
        }

        if (answers.send === "redirect") {
          response.writeHead(307, { location: "http://192.0.2.1/emails" });
          response.end();

          return;
        }

        let held = accepted.find((known) => known.key === key);

        if (!held) {
          const [to = ""] = mail.to;
          held = {
            id: `mail-${accepted.length + 1}`,
            key,
            to,
            subject: mail.subject,
            text: mail.text,
          };
          accepted.push(held);
          mails.push(held);
        }

        if (answers.send === "accept and hang up") {
          response.destroy();

          return;
        }

        if (answers.send === "accept and stall") {
          return;
        }

        reply(200, JSON.stringify({ id: held.id }));

        return;
      }

      if (url.pathname.startsWith("/emails/")) {
        const wanted = url.pathname.slice("/emails/".length);
        lookups.push(wanted);
        const mail = accepted.find(({ id }) => id === wanted);

        reply(
          mail ? 200 : 404,
          JSON.stringify({
            id: mail?.id,
            last_event:
              answers.delivery.get(mail?.id ?? "") ??
              answers.delivery.get(mail?.to ?? "") ??
              "delivered",
          }),
        );

        return;
      }

      const health = answers.health.get(url.pathname);

      if (health) {
        reply(health.status, health.body);

        return;
      }

      const file = files.get(url.pathname);

      if (file === undefined) {
        reply(404, "<Error><Code>NoSuchKey</Code></Error>");

        return;
      }

      reply(200, file);
    })().catch(() => {
      response.destroy();
    });
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = z.object({ port: z.int() }).parse(server.address());
  const origin = `http://127.0.0.1:${port}`;

  const healthy = () => {
    for (const app of ["admin", "donor", "missionary"]) {
      answers.health.set(`/${app}/api/health/migrations`, {
        status: 200,
        body: JSON.stringify({ status: "ok" }),
      });
    }
  };

  healthy();

  return {
    origin,
    mails,
    attempts,
    lookups,
    answers,
    healthy,
    takeMails: () => mails.splice(0),
    holdCopy(completeTo: Date) {
      const at = completeTo.toISOString().replace("Z", "000Z");

      const manifest = JSON.stringify({
        version: 1,
        completeTo: at,
        previous: null,
        copied: [],
        leftOut: [],
        files: [],
      });

      files.set("/second-copy/manifests/one.json", manifest);
      files.set(
        "/second-copy/manifests/latest.json",
        JSON.stringify({
          version: 1,
          manifest: "manifests/one.json",
          sha256: digestOf(manifest),
          completeTo: at,
        }),
      );
    },
    breakCopy: () =>
      files.set("/second-copy/manifests/one.json", "Ada Lovelace"),
    holdJournal: (completeTo: Date) =>
      files.set(
        "/journal/head.json",
        JSON.stringify({
          version: 1,
          writer: "writer",
          checkpoint: null,
          first: 1,
          last: 0,
          completeTo: completeTo.toISOString(),
          startedAt: completeTo.toISOString(),
        }),
      ),
    async close() {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };
}

export type Capture = Awaited<ReturnType<typeof startCapture>>;

export const SECRETS = {
  DATABASE: "postgresql://postgres:hidden-password@127.0.0.1:1/none",
  MAIL_KEY: "hidden-mail-key",
  STORE_ID: "hidden-store-id",
  STORE_KEY: "hidden-store-key",
};

export const RESPONSIBLE = "responsible@example.test";
export const BACKUP = "backup@example.test";

export function alertConfig(origin: string, stateDirectory: string) {
  const store = (bucket: string) => ({
    endpoint: origin,
    bucket,
    keyIdEnv: "STORE_ID",
    keyEnv: "STORE_KEY",
  });

  return {
    version: 1,
    environment: "rehearsal",
    responsible: { name: "First Person", email: RESPONSIBLE },
    backup: { name: "Second Person", email: BACKUP },
    stateDirectory,
    channel: {
      endpoint: origin,
      keyEnv: "MAIL_KEY",
      from: "alerts@example.test",
    },
    database: { urlEnv: "DATABASE" },
    apps: {
      admin: `${origin}/admin`,
      donor: `${origin}/donor`,
      missionary: `${origin}/missionary`,
    },
    storedCopy: { ...store("second-copy"), maxAgeMinutes: 1560 },
    journal: { ...store("journal"), maxAgeMinutes: 60 },
    jobs: {
      database_backup: { maxAgeMinutes: 1560 },
      stored_file_copy: { maxAgeMinutes: 1560 },
      outside_journal_write: { maxAgeMinutes: 60 },
      restore_rehearsal: { maxAgeMinutes: 50_400 },
    },
  };
}
