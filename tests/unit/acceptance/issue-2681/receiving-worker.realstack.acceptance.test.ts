import { randomBytes } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { serverEnv } from "@asym/env";
import { InngestTestEngine, mockCtx } from "@inngest/test";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import {
  dispatchInboundMessage,
  findInboundMessagesWithoutDispatch,
} from "../../../../packages/api/src/email/inbound-delivery";
import {
  expireSupportMail,
  releaseDueSupportMail,
} from "../../../../packages/api/src/admin/support-hub/address-mail";
import {
  recordInboundProcessingFailure,
  routeReadyInboundEmail,
} from "../../../../packages/api/src/workflows/adapters/inbound-email";
import type {
  WorkflowDispatchInput,
  WorkflowDispatchResult,
} from "../../../../packages/api/src/workflows/dispatch";
import { EMAIL_INBOUND_PROCESS_EVENT } from "../../../../packages/api/src/workflows/events";
import { createInboundEmailProcessing } from "../../../../packages/api/src/workflows/functions/inbound-email-processing";
import { recoverReceivedMail } from "../../../../packages/api/src/workflows/received-mail-recovery";
import { createFakeSupabaseClient } from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { readRow, readRows, readText } from "../../../fixtures/pg-results";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import {
  asPerson,
  changeReceiving,
  domainOf,
  ENVIRONMENT,
  idOf,
  MAIL_SERVER,
  newIds,
  qualify,
  receivingStatus,
  serverOk,
} from "./receiving-harness";
import type { Ids } from "./receiving-harness";
import type { ReceivingIngressPorts } from "../../../../packages/api/src/email/receiving/ingress";
import {
  arrivalOf,
  callSignedAddress,
  committed,
  databaseTransport,
  newMessage,
  openReceiving,
  openReceivingFor,
  removeReceiving,
} from "./receiving-signed-mail";
import { transportFailures } from "./wp8b-3-inbound-transport";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "worker-test-client");
  vi.stubEnv("RESEND_WEBHOOK_SECRET", "local-fixture");
  vi.stubEnv("RESEND_API_KEY", "local-fixture");
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const SIGNING_KEY = "signing fixture";
const RECEIVING_KEY = "Bearer receiving-ADMIN";
const OTHER_RECEIVING_KEY = "Bearer receiving-BRAVO";
const LAST_TRY = 4;

const theirWords: unknown = expect.stringContaining("May I ask something?");

const processing = createInboundEmailProcessing({
  routeReadyInboundEmail: (client, target, route, _decide, worker) =>
    routeReadyInboundEmail(
      client,
      target,
      route,
      async () => ({
        kind: "inbox",
        inboxId: "inbox",
        source: "inbox_address",
      }),
      worker,
    ),
});

const mailOf = (message: string, changes: JsonObject = {}) =>
  Response.json({
    object: "email",
    id: message,
    headers: { subject: "A question" },
    html: "<p>May I ask something?</p>",
    text: "May I ask something?",
    reply_to: ["ana@home.example"],
    message_id: `<${message}@person.example>`,
    raw: {
      download_url: `https://raw.example.test/${message}?signature=fixture`,
      expires_at: "2027-01-01T00:00:00.000Z",
    },
    attachments: [],
    ...changes,
  });

const filesOf = (...ids: string[]) =>
  Response.json({
    object: "list",
    has_more: false,
    data: ids.map((name) => ({
      id: name,
      download_url: `https://files.example.test/${name}`,
    })),
  });

interface Listed {
  message: string;
  to: string;
}

const listOf = (mails: Listed[], hasMore = false) =>
  Response.json({
    object: "list",
    has_more: hasMore,
    data: mails.map(({ message, to }) => ({
      id: message,
      to: [to],
      from: "ana@person.example",
      created_at: new Date().toISOString(),
      subject: "A question",
      bcc: [],
      cc: [],
      reply_to: [],
      message_id: `<${message}@person.example>`,
      attachments: [],
    })),
  });

const resendSays = (statusCode: number, name: string) =>
  Response.json({ statusCode, name, message: "No" }, { status: statusCode });

const originalFor = (to: string, ...lines: string[]) =>
  new Response(
    [
      `Received: from mail.person.example ([192.0.2.1]) by ${MAIL_SERVER} with SMTP id abc for ${to}; Tue, 29 Dec 2026 12:00:00 +0000 (UTC)`,
      `Authentication-Results: ${MAIL_SERVER}; dkim=pass header.i=@person.example; dmarc=pass header.from=person.example`,
      "From: Ana <ana@person.example>",
      ...lines,
      "",
      "May I ask something?",
    ].join("\r\n"),
  );

interface Answers {
  mail: (message: string) => Response;
  files: (message: string) => Response;
  original: (message: string) => Response;
  list: (after: string | null, key: string | null) => Response;
}

const NOTHING_LEFT = {
  resumed: 0,
  found: 0,
  originals: 0,
  lookups: 0,
  failed: 0,
  complete: true,
};

describe.skipIf(!ADMIN_URL)(
  "AL-1806: reading the mail of an organization's own Resend account (real stack)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const organizations: Ids[] = [];
    const used: (string | null)[] = [];

    const dispatch =
      vi.fn<(call: WorkflowDispatchInput) => Promise<WorkflowDispatchResult>>();

    let id = newIds();

    const own = () => `Help+a@in.${domainOf(id.TA)}`;

    const usualAnswers = (): Answers => ({
      mail: (message) => mailOf(message),
      files: () => filesOf(),
      original: (message) =>
        originalFor(own(), `Message-ID: <${message}@person.example>`),
      list: () => listOf([]),
    });

    const answers = usualAnswers();

    const toMe = (...messages: string[]): Listed[] =>
      messages.map((message) => ({ message, to: own() }));

    const handOver: ReceivingIngressPorts["handOver"] = (
      client,
      tenant,
      row,
      email,
    ) => dispatchInboundMessage(client, tenant, row, email, dispatch);

    const lookRegularly = async () =>
      await recoverReceivedMail({
        client: createFakeSupabaseClient(databaseTransport),
        handOver,
      });

    const arrive = async (message = newMessage(), to = own()) => {
      await expect(
        callSignedAddress(db, id.TA, arrivalOf(message, [to]), {
          key: SIGNING_KEY,
          handOver,
        }),
      ).resolves.toEqual({
        status: 200,
        body: { accepted: true, result: "stored" },
      });

      return message;
    };

    const work = async (attempt = 0, changes: JsonObject = {}) => {
      const envelope = dispatch.mock.lastCall?.[0].envelope;

      const { result, error } = await new InngestTestEngine({
        function: processing,
        transformCtx: (ctx) => ({ ...mockCtx(ctx), attempt }),
      }).execute({
        events: [
          {
            name: EMAIL_INBOUND_PROCESS_EVENT,
            data: { ...envelope, ...changes },
          },
        ],
      });

      return error === undefined
        ? result
        : z.object({ message: z.string() }).parse(error).message;
    };

    const rowOf = async (message: string) => {
      const { rows } = await db.query(
        `select m.id, m.body_retrieval_status as status, m.body_retrieval_error as error,
                m.body_retrieval_attempts as attempts, m.parsed_text as words, m.reply_kind as kind,
                m.message_id_header as message_id, m.in_reply_to_header as in_reply_to,
                m.references_headers as thread, m.attachment_retrieval_status as files_status,
                m.attachment_retrieval_error as files_error, m.attachment_count as files
           from public.email_inbound_messages as m where m.resend_email_id = $1`,
        [message],
      );

      return readRow(rows[0]);
    };

    const evidenceOf = async (message: string) => {
      const { rows } = await db.query(
        `select e.receiving_address as address, e.reason, e.sender_domain as sender, e.sender_reason
           from public.email_inbound_messages as m
          cross join lateral private.mail_receiving_evidence(m.tenant_id, m.id) as e
          where m.resend_email_id = $1`,
        [message],
      );

      return readRow(rows[0]);
    };

    async function custody(message: string) {
      const { rows } = await db.query(
        `SELECT m.from_email AS sender, m.subject, m.to_recipients AS recipients, m.parsed_text AS words, m.payload,
                c.state, c.tries, c.emptied_at IS NOT NULL AS emptied,
                c.expires_at = least(m.received_at, m.created_at) + interval '336 hours' AS original_limit
           FROM public.email_inbound_messages m
           LEFT JOIN private.support_address_mail c ON c.tenant_id = m.tenant_id AND c.inbound_email_id = m.id
          WHERE m.resend_email_id = $1`,
        [message],
      );

      return readRow(rows[0]);
    }

    async function expiresWithoutRouting(message: string) {
      const client = createFakeSupabaseClient(databaseTransport);

      await expect(custody(message)).resolves.toMatchObject({
        state: null,
        sender: "ana@person.example",
        subject: "A question",
      });
      await expect(expireSupportMail(client)).resolves.toBe(0);
      await db.query(
        "UPDATE public.email_inbound_messages SET received_at = now() - interval '337 hours' WHERE resend_email_id = $1",
        [message],
      );
      await expect(expireSupportMail(client)).resolves.toBe(1);
      await expect(custody(message)).resolves.toMatchObject({
        state: "expired",
        emptied: true,
        original_limit: true,
        sender: "unknown@example.invalid",
        recipients: [],
        subject: null,
        words: null,
        payload: {},
      });
      await expect(expireSupportMail(client)).resolves.toBe(0);
    }

    const conversationsOf = async (message: string) => {
      const { rows } = await db.query(
        `select s.tenant_id, s.body::text as body, s.direction
           from public.support_messages as s
           join public.email_inbound_messages as m on m.id = s.inbound_email_id
          where m.resend_email_id = $1`,
        [message],
      );

      return readRows(rows);
    };

    const due = async (part: "read_again" | "originals") => {
      const answer = await committed(db, () =>
        serverOk(db, "mail_receiving_due", [ENVIRONMENT, 25]),
      );

      return readRows([answer[part]].flat()).filter(
        (row) => row.tenant_id === id.TA,
      );
    };

    const change = async (name: string) =>
      await committed(db, () => changeReceiving(db, id, name));

    const inboxHas = async (address: string) =>
      await db.query(
        "update public.support_inboxes set inbound_address = $2 where tenant_id = $1 and id = 'inbox'",
        [id.TA, address],
      );

    const setStatus = async (status: "active" | "suspended") =>
      await db.query(
        "update public.tenants set status = $2 where id = any($1::uuid[])",
        [[id.TA, id.TB], status],
      );

    const handOverAgain = async (row: string, message: string) =>
      await handOver(
        createFakeSupabaseClient(databaseTransport),
        readText(id.TA),
        row,
        message,
      );

    const askAgain = async (row: unknown, kind: "body" | "attachments") => {
      const answer = await committed(db, () =>
        asPerson(
          db,
          id,
          "ADMIN",
          "select public.support_request_inbound_retry($1, $2, $3) as answer",
          [id.TA, row, kind],
        ),
      );

      const { rows } = await db.query(
        `select id from public.workflow_dispatch_requests
          where subject_id = $1 and context ->> 'retryKind' = $2`,
        [row, kind],
      );

      expect(answer).toMatchObject({ message: "" });

      return {
        dispatchRequestId: idOf(rows[0]),
        context: { retryKind: kind },
      };
    };

    beforeAll(async () => {
      vi.stubEnv("RESEND_ENCRYPTION_KEY", "fixture-encryption");
      vi.stubEnv("VERCEL_ENV", "");
      vi.stubEnv("VERCEL_TARGET_ENV", "");
      await db.connect();
      await qualify(db, MAIL_SERVER);
      await qualify(db, MAIL_SERVER, "sender_domain");
    });

    beforeEach(async () => {
      id = newIds();
      organizations.push(id);
      used.length = 0;
      vi.spyOn(serverEnv, "RESEND_RECEIVING_ENABLED", "get").mockReturnValue(
        true,
      );
      dispatch.mockReset().mockResolvedValue({
        dispatched: true,
        eventIds: ["accepted"],
        error: null,
      });
      Object.assign(answers, usualAnswers());

      for (const level of ["error", "warn"] as const) {
        vi.spyOn(console, level).mockReturnValue();
      }

      vi.stubGlobal(
        "fetch",
        async (input: string | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          const { origin, pathname, searchParams } = new URL(request.url);

          if (origin === "https://raw.example.test") {
            return answers.original(pathname.slice(1));
          }

          if (origin !== "https://api.resend.com") {
            return await databaseTransport(input, init);
          }

          const [message, files] = pathname.split("/").slice(3);
          const key = request.headers.get("authorization");
          used.push(key);

          if (message === undefined) {
            return answers.list(searchParams.get("after"), key);
          }

          return files === undefined
            ? answers.mail(message)
            : answers.files(message);
        },
      );
      await committed(db, () => openReceiving(db, id, { ADMIN: SIGNING_KEY }));
      await inboxHas(own());
    });

    afterEach(async () => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      await setStatus("suspended");

      if (transportFailures.length > 0) {
        throw new AggregateError(
          transportFailures.splice(0),
          "Unexpected requests to the database",
        );
      }
    });

    afterAll(async () => {
      vi.unstubAllEnvs();
      await removeReceiving(db, organizations);
      await db.end();
    });

    it("turns a message into a conversation, and keeps where it came in and whose domain sent it", async () => {
      answers.files = () => filesOf("a_1", "a_2");
      const message = await arrive();

      await expect(work()).resolves.toMatchObject({
        body: { status: "available", attempts: 1 },
        attachments: { status: "already_available", count: 2 },
        routing: { status: "routed" },
      });
      await expect(rowOf(message)).resolves.toMatchObject({
        status: "available",
        error: null,
        attempts: 1,
        words: "May I ask something?",
        kind: "human",
        message_id: `<${message}@person.example>`,
        files_status: "available",
        files: 2,
      });
      await expect(evidenceOf(message)).resolves.toEqual({
        address: own(),
        reason: null,
        sender: "person.example",
        sender_reason: null,
      });
      await expect(conversationsOf(message)).resolves.toEqual([
        {
          tenant_id: id.TA,
          direction: "inbound",
          body: theirWords,
        },
      ]);
      expect(used).toEqual([RECEIVING_KEY, RECEIVING_KEY]);
    });

    it("keeps a message for an address that no inbox has, although the older rule names an inbox", async () => {
      await inboxHas(`help@${domainOf(id.TA)}`);
      const message = await arrive();

      await expect(work()).resolves.toMatchObject({
        body: { status: "available", attempts: 1 },
        routing: { status: "kept", conversationId: null, messageId: null },
      });
      await expect(evidenceOf(message)).resolves.toMatchObject({
        address: own(),
        reason: null,
      });
      await expect(conversationsOf(message)).resolves.toEqual([]);
    });

    it("turns a message that has only files into a conversation too", async () => {
      answers.mail = (message) =>
        mailOf(message, {
          text: null,
          html: null,
          attachments: [{ id: "a_1" }],
        });
      answers.files = () => filesOf("a_1");
      const message = await arrive();

      await expect(work()).resolves.toMatchObject({
        body: { status: "available" },
        routing: { status: "routed" },
      });
      await expect(rowOf(message)).resolves.toMatchObject({
        status: "available",
        words: "",
        files: 1,
      });
      await expect(conversationsOf(message)).resolves.toHaveLength(1);
    });

    it("keeps the longest ids a mail server may write", async () => {
      const longest = () =>
        `<${randomBytes(498).toString("hex")}>`.slice(0, 998);

      const [mine, before, first] = [longest(), longest(), longest()];

      answers.original = () =>
        originalFor(
          own(),
          `Message-ID: ${mine}`,
          `In-Reply-To: ${before}`,
          `References: ${first}\r\n ${before}`,
        );
      const message = await arrive();
      await work();

      await expect(rowOf(message)).resolves.toMatchObject({
        status: "available",
        message_id: mine,
        in_reply_to: before,
        thread: [first, before],
      });
    });

    it("lets a message wait while an administrator has paused reading, and reads it afterwards", async () => {
      const message = await arrive();
      await change("pause");

      await expect(work()).resolves.toEqual({ ended: "waiting" });
      await expect(rowOf(message)).resolves.toMatchObject({
        status: "pending",
        error: "inbound_receiving_waiting",
        attempts: 1,
        words: null,
      });
      await expect(due("read_again")).resolves.toEqual([]);
      expect(used).toEqual([]);

      await change("resume");
      const [again, ...others] = await due("read_again");
      expect(others).toEqual([]);
      expect(again).toMatchObject({ resend_email_id: message });

      await handOverAgain(idOf(again), message);
      expect(dispatch).toHaveBeenCalledTimes(2);

      await expect(work()).resolves.toMatchObject({
        body: { status: "available", attempts: 2 },
        routing: { status: "routed" },
      });
      await expect(due("read_again")).resolves.toEqual([]);
    });

    it("does not lose a message a person asked for again when the organization is suspended meanwhile", async () => {
      const unlinked = async () =>
        (
          await findInboundMessagesWithoutDispatch(
            createFakeSupabaseClient(databaseTransport),
            1000,
          )
        ).filter((found) => found.tenant_id === id.TA);

      const message = await arrive();
      await change("pause");
      await expect(work()).resolves.toEqual({ ended: "waiting" });

      const { id: row } = await rowOf(message);
      const again = await askAgain(row, "body");
      await setStatus("suspended");
      await expect(work(0, again)).resolves.toEqual({ held: true });
      await expect(unlinked()).resolves.toEqual([]);

      await setStatus("active");
      await change("resume");
      await expect(unlinked()).resolves.toEqual([
        { id: row, tenant_id: id.TA, resend_email_id: message },
      ]);

      await handOverAgain(readText(row), message);
      await expect(work()).resolves.toMatchObject({
        body: { status: "available", attempts: 2 },
        routing: { status: "routed" },
      });
      await expect(unlinked()).resolves.toEqual([]);
    });

    describe("mail sent to the older address", () => {
      const address = () => `help@${domainOf(id.TA)}`;

      async function recovered(message: string) {
        const { rows } = await db.query(
          "SELECT connection_verified_at::text AS verified FROM public.tenant_email_settings WHERE tenant_id = $1",
          [id.TA],
        );

        const stored = await committed(db, () =>
          serverOk(db, "mail_inbound_store", [
            JSON.stringify({
              recovery_tenant_id: id.TA,
              recovery_verified_at: readRow(rows[0]).verified,
              resend_email_id: message,
              event_id: newMessage(),
              from_email: "ana@person.example",
              subject: "A question",
              to_recipients: [address()],
              payload: { recovered: true },
            }),
          ]),
        );

        expect(stored).toMatchObject({ created: true, tenant_id: id.TA });
      }

      const readBody = (row: string) =>
        db.query(
          `UPDATE public.email_inbound_messages
              SET body_retrieval_status = 'available', parsed_text = 'May I ask something?',
                  attachment_retrieval_status = 'none', attachments_retrieved_at = now()
            WHERE id = $1`,
          [row],
        );

      async function keptForRetry(message: string) {
        const client = createFakeSupabaseClient(databaseTransport);
        const row = readText((await rowOf(message)).id);

        await expect(evidenceOf(message)).resolves.toMatchObject({
          reason: "not_received_here",
        });
        await expect(
          db.query(
            "UPDATE public.email_inbound_messages SET received_at = now() - interval '337 hours' WHERE id = $1 AND received_via_connection",
            [row],
          ),
        ).resolves.toMatchObject({ rowCount: 1 });

        const before = await custody(message);
        expect(before).toMatchObject({
          state: null,
          subject: "A question",
          recipients: [address()],
        });
        await expect(expireSupportMail(client)).resolves.toBe(0);
        await expect(custody(message)).resolves.toStrictEqual(before);
        await setStatus("active");

        if (before.words === null) {
          await readBody(row);
        }

        await expect(
          routeReadyInboundEmail(client, {
            tenantId: readText(id.TA),
            inboundEmailRowId: row,
          }),
        ).resolves.toMatchObject({ status: "routed" });
        await expect(conversationsOf(message)).resolves.toEqual([
          { tenant_id: id.TA, direction: "inbound", body: theirWords },
        ]);
      }

      beforeEach(async () => {
        await inboxHas(address());
      });

      it("keeps recovered mail with unreadable text for a retry", async () => {
        const message = newMessage();
        await recovered(message);
        await db.query(
          "UPDATE public.email_inbound_messages SET body_retrieval_status = 'failed', body_retrieval_attempts = 5 WHERE resend_email_id = $1",
          [message],
        );
        await expect(rowOf(message)).resolves.toMatchObject({
          status: "failed",
          words: null,
        });
        await keptForRetry(message);
      });

      it("keeps recovered mail after a review closes", async () => {
        const message = newMessage();
        await recovered(message);

        const row = readText((await rowOf(message)).id);
        await readBody(row);
        await expect(
          db.query(
            "INSERT INTO public.support_inbound_routing_reviews (tenant_id, inbound_email_id, reason, status) VALUES ($1,$2,'ambiguous','resolved')",
            [id.TA, row],
          ),
        ).resolves.toMatchObject({ rowCount: 1 });
        await keptForRetry(message);
      });

      it.each(["stored and recovered", "recent signed"])(
        "skips 10,000 %s messages before looking up individual proofs",
        async (kind) => {
          await db.query("BEGIN");

          try {
            const recent = kind === "recent signed";

            await db.query(
              `INSERT INTO public.email_inbound_messages
                 (tenant_id, resend_email_id, from_email, to_recipients, received_at, received_via_connection)
               SELECT $1, gen_random_uuid()::text, 'ana@person.example', ARRAY[$2::text],
                      CASE WHEN $3 THEN now() ELSE now() - interval '337 hours' END, $3 OR n % 2 = 0
                 FROM generate_series(1, 10000) AS n`,
              [id.TA, address(), recent],
            );

            if (recent) {
              await db.query(
                `INSERT INTO private.mail_receiving_arrivals
                   (tenant_id, inbound_email_id, generation, secret_id)
                 SELECT m.tenant_id, m.id, k.generation, k.id
                   FROM public.email_inbound_messages AS m
                   JOIN private.tenant_resend_secret_revisions AS k
                     ON k.tenant_id = m.tenant_id AND k.purpose = 'signing_secret'
                  WHERE m.tenant_id = $1`,
                [id.TA],
              );
            }

            await expect(
              db.query(
                "SELECT count(*)::int AS signed FROM private.mail_receiving_arrivals WHERE tenant_id = $1",
                [id.TA],
              ),
            ).resolves.toMatchObject({
              rows: [{ signed: recent ? 10_000 : 0 }],
            });
            await db.query(
              "ANALYZE public.email_inbound_messages, private.mail_receiving_arrivals",
            );
            await db.query("SET LOCAL track_functions = 'all'");

            const reads = async () => {
              const { rows } = await db.query(
                "SELECT (seq_tup_read + idx_tup_fetch)::int AS reads FROM pg_stat_xact_user_tables WHERE relid = 'public.email_inbound_messages'::regclass",
              );

              return z.number().parse(readRow(rows[0]).reads);
            };

            const before = await reads();

            const { rows } = await db.query(
              "SELECT public.expire_support_mail(1000) AS erased",
            );

            expect(rows).toEqual([{ erased: 0 }]);
            expect((await reads()) - before).toBeLessThan(100);

            const proofs = await db.query(
              "SELECT coalesce(sum(calls), 0)::int AS calls FROM pg_stat_xact_user_functions WHERE funcname = 'support_mail_evidence'",
            );

            expect(proofs.rows).toEqual([{ calls: 0 }]);
          } finally {
            await db.query("ROLLBACK");
          }
        },
      );

      it("keeps recovered mail when the first dispatch fails", async () => {
        const message = newMessage();
        await recovered(message);

        const row = readText((await rowOf(message)).id);
        await handOverAgain(row, message);
        await readBody(row);

        const { rows } = await db.query(
          "SELECT initial_dispatch_request_id AS request FROM public.email_inbound_messages WHERE id = $1",
          [row],
        );

        await recordInboundProcessingFailure(
          createFakeSupabaseClient(databaseTransport),
          {
            tenantId: readText(id.TA),
            inboundEmailRowId: row,
            dispatchRequestId: readText(readRow(rows[0]).request),
          },
          "inbound_routing_failed",
        );
        await expect(
          db.query(
            "SELECT id FROM public.email_inbound_messages WHERE id = $1 AND routing_failure_dispatch_id = initial_dispatch_request_id",
            [row],
          ),
        ).resolves.toMatchObject({ rowCount: 1 });
        await keptForRetry(message);
      });

      it("keeps recovered mail during suspension", async () => {
        const message = newMessage();
        await setStatus("suspended");
        await recovered(message);
        await expect(rowOf(message)).resolves.toMatchObject({
          status: "pending",
        });
        await keptForRetry(message);
      });

      it("keeps mail that came through the signed account during suspension", async () => {
        await setStatus("suspended");

        const message = await arrive(newMessage(), address());
        expect(dispatch).not.toHaveBeenCalled();
        await keptForRetry(message);
      });
    });

    it("clears a signed message received during suspension", async () => {
      await setStatus("suspended");

      const message = await arrive();

      expect(dispatch).not.toHaveBeenCalled();
      await expiresWithoutRouting(message);
      await setStatus("active");
      await handOverAgain(readText((await rowOf(message)).id), message);
      await work();
      await expect(custody(message)).resolves.toMatchObject({
        state: "expired",
        words: null,
        emptied: true,
      });
    });

    it("clears the words when the organization is suspended after reading", async () => {
      const message = await arrive();
      const send = globalThis.fetch;

      vi.stubGlobal(
        "fetch",
        async (input: string | URL, init?: RequestInit) => {
          const response = await send(input, init);

          if (
            new Request(input, init).url.endsWith(
              "/inbound_email_record_dispatch_reply_body",
            )
          ) {
            await setStatus("suspended");
          }

          return response;
        },
      );
      await expect(work()).resolves.toEqual({ held: true });
      await expect(rowOf(message)).resolves.toMatchObject({
        words: "May I ask something?",
      });
      await expiresWithoutRouting(message);
    });

    it("leaves the first failed signed dispatch for the mail schedule", async () => {
      const message = await arrive();
      const send = globalThis.fetch;

      vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) =>
        new Request(input, init).url.endsWith("/support_take_inbound_mail")
          ? Response.json(
              { code: "55P03", message: "settings busy" },
              { status: 400 },
            )
          : await send(input, init),
      );
      await expect(work(LAST_TRY)).resolves.toBe("inbound_routing_failed");

      const { rows } = await db.query(
        "SELECT id, initial_dispatch_request_id AS request FROM public.email_inbound_messages WHERE resend_email_id = $1",
        [message],
      );

      const row = readRow(rows[0]);
      const client = createFakeSupabaseClient(databaseTransport);

      await recordInboundProcessingFailure(
        client,
        {
          tenantId: id.TA,
          inboundEmailRowId: readText(row.id),
          dispatchRequestId: readText(row.request),
        },
        "inbound_routing_failed",
      );
      await expect(custody(message)).resolves.toMatchObject({
        state: "waiting",
        tries: 0,
        original_limit: true,
      });
      await expect(releaseDueSupportMail(client)).resolves.toMatchObject({
        delivered: 1,
      });
      await expect(conversationsOf(message)).resolves.toHaveLength(1);
    });

    it("says that a message cannot be read any more once receiving was removed", async () => {
      const message = await arrive();
      await change("remove");

      await expect(work()).resolves.toEqual({ ended: "gone" });
      await expect(rowOf(message)).resolves.toMatchObject({
        status: "failed",
        error: "inbound_receiving_key_gone",
        attempts: 1,
      });
      expect(used).toEqual([]);
      await expiresWithoutRouting(message);
    });

    it("stops using a key that Resend refuses, and tells the administrators", async () => {
      answers.mail = () =>
        Response.json(
          { statusCode: 403, name: "invalid_api_key", message: "No" },
          { status: 403 },
        );
      await arrive();

      await expect(work()).resolves.toEqual({ ended: "waiting" });
      await arrive();
      await expect(work()).resolves.toEqual({ ended: "waiting" });

      expect(used).toEqual([RECEIVING_KEY]);
      await expect(
        committed(db, () => receivingStatus(db, id)),
      ).resolves.toMatchObject({
        state: "unproved",
        account: "key_refused",
        waiting_messages: 2,
      });
    });

    it("leaves a message alone that was handed over sealed", async () => {
      const message = await arrive();
      await db.query(
        "update public.email_inbound_messages set withdrawn_at = clock_timestamp() where resend_email_id = $1",
        [message],
      );

      await expect(work()).resolves.toEqual({ ended: "withdrawn" });
      await expect(rowOf(message)).resolves.toMatchObject({
        words: null,
        attempts: 0,
      });
      expect(used).toEqual([]);
    });

    it("keeps the words when the original is away to the last, and asks for the original later", async () => {
      answers.original = () => new Response("", { status: 503 });
      const message = await arrive();

      await expect(work()).resolves.toBe(
        "inbound_body_retrieval_failed: inbound_receiving_original_unread",
      );
      await expect(rowOf(message)).resolves.toMatchObject({
        status: "pending",
        error: "inbound_receiving_original_unread",
        attempts: 1,
        words: null,
      });

      await expect(work(LAST_TRY)).resolves.toMatchObject({
        body: { status: "available", attempts: 2 },
      });
      await expect(evidenceOf(message)).resolves.toMatchObject({
        address: null,
        reason: "not_read",
      });

      await db.query(
        "update private.mail_receiving_origins set recorded_at = recorded_at - interval '20 minutes' where tenant_id = $1",
        [id.TA],
      );
      await expect(due("originals")).resolves.toMatchObject([
        { resend_email_id: message },
      ]);
    });

    it("counts the files once more when a person asks for them", async () => {
      answers.files = () => Response.json({});
      const message = await arrive();
      await work();

      const { id: row, ...failed } = await rowOf(message);
      expect(failed).toMatchObject({
        status: "available",
        files_status: "failed",
        files_error: "inbound_receiving_answer_incomplete",
      });

      answers.files = () => filesOf("a_1");

      await expect(
        work(0, await askAgain(row, "attachments")),
      ).resolves.toMatchObject({
        attachments: { status: "available", count: 1 },
      });
      await expect(rowOf(message)).resolves.toMatchObject({
        files_status: "available",
        files_error: null,
        files: 1,
      });
    });

    describe("the regular job", () => {
      it("finds a message that nobody told about, once, and makes it a conversation", async () => {
        const message = newMessage();
        answers.list = () => listOf(toMe(message));

        await expect(lookRegularly()).resolves.toEqual({
          ...NOTHING_LEFT,
          found: 1,
          lookups: 1,
        });
        await expect(work()).resolves.toMatchObject({
          body: { status: "available", attempts: 1 },
          routing: { status: "routed" },
        });
        await expect(evidenceOf(message)).resolves.toMatchObject({
          address: own(),
          sender: "person.example",
        });

        await arrive(message);
        await expect(lookRegularly()).resolves.toEqual(NOTHING_LEFT);
        await expect(conversationsOf(message)).resolves.toHaveLength(1);
        expect(dispatch).toHaveBeenCalledOnce();
        expect(used).toEqual([RECEIVING_KEY, RECEIVING_KEY, RECEIVING_KEY]);
      });

      it("goes on where it was when Resend was away in between", async () => {
        const [first, second] = [newMessage(), newMessage()];

        answers.list = (after) =>
          after === null
            ? listOf(toMe(first), true)
            : resendSays(503, "service_unavailable");

        await expect(lookRegularly()).resolves.toEqual({
          ...NOTHING_LEFT,
          found: 1,
          complete: false,
        });

        answers.list = (after) => listOf(after === first ? toMe(second) : []);

        await expect(lookRegularly()).resolves.toEqual({
          ...NOTHING_LEFT,
          found: 1,
          lookups: 1,
        });
        await expect(rowOf(second)).resolves.toMatchObject({
          status: "pending",
          attempts: 0,
        });
      });

      it("hands over what waited when an administrator lets reading go on", async () => {
        const message = await arrive();
        await change("pause");
        await expect(work()).resolves.toEqual({ ended: "waiting" });

        await expect(lookRegularly()).resolves.toEqual(NOTHING_LEFT);
        expect(used).toEqual([]);

        await change("resume");
        answers.list = () => listOf(toMe(message));

        await expect(lookRegularly()).resolves.toEqual({
          ...NOTHING_LEFT,
          resumed: 1,
          lookups: 1,
        });
        expect(dispatch).toHaveBeenCalledTimes(2);
        await expect(work()).resolves.toMatchObject({
          body: { status: "available", attempts: 2 },
          routing: { status: "routed" },
        });
      });

      it("reads an original that was away, and says then where the message came in", async () => {
        answers.original = () => new Response("", { status: 503 });
        const message = await arrive();
        await work(LAST_TRY);
        await expect(lookRegularly()).resolves.toMatchObject({ originals: 0 });

        await db.query(
          "update private.mail_receiving_origins set recorded_at = recorded_at - interval '20 minutes' where tenant_id = $1",
          [id.TA],
        );
        answers.original = usualAnswers().original;

        await expect(lookRegularly()).resolves.toEqual({
          ...NOTHING_LEFT,
          originals: 1,
        });
        await expect(evidenceOf(message)).resolves.toEqual({
          address: own(),
          reason: null,
          sender: "person.example",
          sender_reason: null,
        });
        await expect(lookRegularly()).resolves.toEqual(NOTHING_LEFT);
      });

      it("stops using a key that Resend refuses, and leaves the look-up open", async () => {
        answers.list = () => resendSays(403, "invalid_api_key");

        await expect(lookRegularly()).resolves.toEqual({
          ...NOTHING_LEFT,
          complete: false,
        });
        await expect(lookRegularly()).resolves.toEqual(NOTHING_LEFT);
        expect(used).toEqual([RECEIVING_KEY]);

        const {
          state,
          account,
          lookup_since: since,
        } = await committed(db, () => receivingStatus(db, id));

        expect({ state, account }).toEqual({
          state: "unproved",
          account: "key_refused",
        });
        expect(since).not.toBeNull();
      });

      it("asks Resend nothing while the deployment has receiving switched off", async () => {
        const isOn = vi.spyOn(serverEnv, "RESEND_RECEIVING_ENABLED", "get");
        isOn.mockReturnValue(false);
        answers.list = () => listOf(toMe(newMessage()));

        await expect(lookRegularly()).resolves.toEqual({
          ...NOTHING_LEFT,
          complete: false,
        });
        expect(used).toEqual([]);

        isOn.mockReturnValue(true);
        await expect(lookRegularly()).resolves.toMatchObject({
          found: 1,
          lookups: 1,
        });
      });

      it("reads for each organization with its own key, and keeps no message of another one", async () => {
        await committed(db, () =>
          openReceivingFor(db, id, "BRAVO", "another signing fixture"),
        );
        const theirs = `help@in.${domainOf(id.TB)}`;

        const [mine, strange, other] = [
          newMessage(),
          newMessage(),
          newMessage(),
        ];

        answers.list = (_after, key) =>
          listOf(
            key === OTHER_RECEIVING_KEY
              ? [{ message: other, to: theirs }]
              : [...toMe(mine), { message: strange, to: theirs }],
          );

        await expect(lookRegularly()).resolves.toEqual({
          ...NOTHING_LEFT,
          found: 2,
          lookups: 2,
        });

        const { rows } = await db.query(
          `select tenant_id, resend_email_id as message from public.email_inbound_messages
            where resend_email_id = any($1::text[])`,
          [[mine, strange, other]],
        );

        expect(
          new Map(readRows(rows).map((row) => [row.message, row.tenant_id])),
        ).toEqual(
          new Map([
            [mine, id.TA],
            [other, id.TB],
          ]),
        );
        await expect(
          committed(db, () => receivingStatus(db, id)),
        ).resolves.toMatchObject({ held_messages: 1 });
      });
    });
  },
);
