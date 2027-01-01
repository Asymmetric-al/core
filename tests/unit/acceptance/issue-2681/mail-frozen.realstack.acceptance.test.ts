import { createHash, randomBytes, randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import { prepareEmail, sendPreparedEmail } from "@asym/email";
import { Client, DatabaseError } from "pg";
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

import { evaluateEmailConsentRecord } from "../../../../packages/api/src/email/consent";
import { encryptResendApiKey } from "../../../../packages/api/src/email/crypto";
import {
  deliverFrozenMail,
  freezeMail,
  listDueFrozenMail,
} from "../../../../packages/api/src/email/frozen-mail";
import type {
  FreezeMailInput,
  FrozenMail,
  FrozenMailSender,
} from "../../../../packages/api/src/email/frozen-mail";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import { migrationBody } from "../issue-2674/harness";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import {
  RECEIVING_NEWEST_FIRST,
  SAVED_ROUTES,
} from "./support-address-migrations";
import {
  ADMIN_URL,
  holdMailPart,
  IN_MIGRATE_JOB,
  MAIL_PART_WAIT_MS,
  mailSide,
  receiptClient,
  releaseMailPart,
  serviceClient,
} from "./wp8b-3-p3-harness";
import type { MailSide } from "./wp8b-3-p3-harness";

const FORWARD = "supabase/migrations/20270357366540_al2113_frozen_mail.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270357366540_al2113_frozen_mail.sql";

const LATER_MIGRATIONS = [
  "20270357366781_al1743_support_reply.sql",
  ...RECEIVING_NEWEST_FIRST.filter(
    (file) => file !== SAVED_ROUTES,
  ).toReversed(),
];

const RETRIES = "supabase/migrations/20270357366658_al897_frozen_retries.sql";

const UNDO_RETRIES =
  "supabase/migrations/rollback_20270357366658_al897_frozen_retries.sql";

const PURPOSE = "newsletter_test";
const SOURCE = `private.mail_source_${PURPOSE}(uuid, uuid, uuid)`;

const FIXTURE = `
CREATE OR REPLACE FUNCTION private.mail_source_${PURPOSE}(p_tenant_id uuid, p_source_id uuid, p_recipient_id uuid)
RETURNS TABLE(withhold text, recipient_ref text, profile_ref text, email text, group_id uuid)
LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $fixture$
  SELECT NULLIF(g.name, 'ready'), 'donor_' || pg_catalog.md5(d.email), 'name_' || pg_catalog.md5(d.name),
         d.email, NULL::uuid
    FROM public.email_suppression_groups AS g
    JOIN public.donors AS d ON d.tenant_id = g.tenant_id AND d.id = p_recipient_id
   WHERE g.tenant_id = p_tenant_id AND g.id = p_source_id
     FOR SHARE;
$fixture$;`;

const API_KEY = "re_fixture_not_a_key";

const KEPT =
  "recipient_ref, profile_ref, request_sha256, calls, answered, unanswered, last_answer";

type Side = MailSide & { source: string };

type Step = Response | Error;

const md5 = (value: string) => createHash("md5").update(value).digest("hex");

const accepted = (id = `msg_${randomUUID()}`) => Response.json({ id });

const problem = (statusCode: number, name: string, status = statusCode) =>
  Response.json(
    { statusCode, name, message: "The provider said no." },
    { status },
  );

const saysJson = (status: number, body: BodyInit | null) =>
  new Response(body, {
    status,
    headers: { "Content-Type": "application/json" },
  });

const brokenOff = () =>
  new ReadableStream({
    pull: (controller) => {
      controller.error(new TypeError("terminated"));
    },
  });

const noAnswer = () => new Error("socket hang up");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2113 one frozen message leaves in counted calls",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const sides: Side[] = [];
    const users: string[] = [];
    const steps: Step[] = [];
    const calls: { key: string | null; body: string }[] = [];
    const audits: JsonObject[] = [];
    let earlierSource: string | null = null;
    let a: Side;

    const provider = async (_url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        key: new Headers(init?.headers).get("idempotency-key"),
        body: await new Response(init?.body).text(),
      });
      const step = steps.shift() ?? accepted();

      if (step instanceof Error) {
        throw step;
      }

      return step;
    };

    async function rowOf(sql: string, args: unknown[] = [], on = db) {
      return readRow((await on.query(sql, args)).rows[0]);
    }

    async function newSide(label: string): Promise<Side> {
      const side = await mailSide(db, label);

      const source = readRowId(
        await rowOf(
          "INSERT INTO public.email_suppression_groups (tenant_id, name) VALUES ($1, 'ready') RETURNING id",
          [side.tenant],
        ),
      );

      await db.query(
        `INSERT INTO public.tenant_email_settings
           (tenant_id, is_connected, default_from_email, default_from_name, resend_api_key_encrypted)
         VALUES ($1, true, 'news@example.test', 'Hope Mission', $2)`,
        [side.tenant, encryptResendApiKey(API_KEY)],
      );
      const made = { ...side, source };
      sides.push(made);

      return made;
    }

    async function readSender(tenantId: string): Promise<FrozenMailSender> {
      const row = await rowOf(
        `SELECT id, is_connected, default_from_email, default_from_name, reply_to_email, resend_api_key_encrypted
           FROM public.tenant_email_settings WHERE tenant_id = $1`,
        [tenantId],
      );

      const text = (value: unknown) =>
        value === null ? null : readText(value);

      return {
        id: readText(row.id),
        is_connected: row.is_connected === true,
        default_from_email: text(row.default_from_email),
        default_from_name: text(row.default_from_name),
        reply_to_email: text(row.reply_to_email),
        resend_api_key_encrypted: text(row.resend_api_key_encrypted),
      };
    }

    async function freeze(
      side: Side,
      change: Partial<FreezeMailInput> & { text?: string } = {},
    ) {
      const { text = "Hello from the field", ...rest } = change;

      return freezeMail({
        tenantId: side.tenant,
        purpose: PURPOSE,
        sourceId: side.source,
        recipientId: side.donor,
        recipientRef: `donor_${md5(side.email)}`,
        profileRef: `name_${md5(
          readText(
            (
              await rowOf("SELECT name FROM public.donors WHERE id = $1", [
                side.donor,
              ])
            ).name,
          ),
        )}`,
        submissionKey: `${PURPOSE}/${randomUUID()}`,
        sender: await readSender(side.tenant),
        email: prepareEmail({
          from: { email: "news@example.test", name: "Hope Mission" },
          to: { email: side.email },
          subject: "News from the field",
          html: `<p>${text}</p>`,
          text,
          tags: [{ name: "asym_record", value: "1" }],
        }),
        artifactVersion: "update@2",
        rendererVersion: "message@1",
        ...rest,
      });
    }

    async function beginOpen(on: Client, tenant: string, mail: FrozenMail) {
      await on.query("BEGIN");
      await on.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', $1, true)",
        [tenant],
      );
      await on.query("SET LOCAL ROLE tenant_guard");

      const { answer } = await rowOf(
        "SELECT private.mail_open_frozen($1, $2, $3) AS answer",
        [tenant, JSON.stringify(mail.request), JSON.stringify(mail.frozen)],
        on,
      );

      return readRow(answer);
    }

    async function openOn(on: Client, tenant: string, mail: FrozenMail) {
      try {
        const answer = await beginOpen(on, tenant, mail);
        await on.query("COMMIT");

        return answer;
      } catch (error) {
        await on.query("ROLLBACK");
        throw error;
      }
    }

    const open = (tenant: string, mail: FrozenMail) => openOn(db, tenant, mail);

    async function opened(side: Side, change?: Parameters<typeof freeze>[1]) {
      const answer = await open(side.tenant, await freeze(side, change));

      expect(answer).toMatchObject({ created: true, status: "pending" });

      return readRowId(answer);
    }

    async function withTwo<T>(
      work: (
        first: Client,
        second: Client,
        waiting: () => Promise<void>,
      ) => Promise<T>,
    ) {
      const first = new Client({ connectionString: ADMIN_URL });
      const second = new Client({ connectionString: ADMIN_URL });
      await Promise.all([first.connect(), second.connect()]);
      const { pid } = await rowOf("SELECT pg_backend_pid() AS pid", [], second);

      try {
        return await work(first, second, () =>
          expect
            .poll(
              async () =>
                (
                  await rowOf("SELECT cardinality(pg_blocking_pids($1)) AS n", [
                    pid,
                  ])
                ).n,
              { timeout: 20_000 },
            )
            .toBe(1),
        );
      } finally {
        await Promise.all([first.end(), second.end()]);
      }
    }

    const mailClient = createFakeSupabaseClient(async (input, init) => {
      const { pathname } = postgrestRequestUrl(input);

      const name =
        /\/rpc\/(mail_frozen_(?:claim|due|settle|settle_after))$/.exec(
          pathname,
        )?.[1];

      const { data, error } = await serviceClient(ADMIN_URL).rpc(
        readText(name),
        readRow(await new Response(init?.body).json()),
      );

      return error
        ? Response.json(error, { status: 400 })
        : Response.json(data);
    });

    const deliver = (side: Side, recordId: string) =>
      deliverFrozenMail(
        mailClient,
        { tenantId: side.tenant, recordId, purpose: PURPOSE },
        {
          isEnabled: () => true,
          readSender,
          sendPreparedEmail,
          audit: async ({ details }) => {
            audits.push(details);
          },
        },
      );

    const command = (name: string, params: Record<string, Json>) =>
      serviceClient(ADMIN_URL).rpc(name, params);

    async function workerFor(id: string) {
      const row = await rowOf(
        "SELECT environment, key_id, credential_sha256 FROM private.mail_frozen_messages WHERE send_log_id = $1",
        [id],
      );

      return {
        p_environment: readText(row.environment),
        p_key_ids: [readText(row.key_id)],
        p_credential_sha256: readText(row.credential_sha256),
      };
    }

    const claim = async (
      side: Side,
      id: string,
      change: Record<string, Json> = {},
    ) =>
      readRow(
        (
          await command("mail_frozen_claim", {
            p_expected_tenant_id: side.tenant,
            p_id: id,
            ...(await workerFor(id)),
            ...change,
          })
        ).data,
      );

    async function beginClaim(on: Client, side: Side, id: string) {
      const worker = await workerFor(id);
      await on.query("BEGIN");

      const { answer } = await rowOf(
        "SELECT public.mail_frozen_claim($1, $2, $3, $4, $5) AS answer",
        [
          side.tenant,
          id,
          worker.p_environment,
          worker.p_key_ids,
          worker.p_credential_sha256,
        ],
        on,
      );

      return readRow(answer);
    }

    const settle = (
      side: Side,
      id: string,
      call: number,
      answer: string,
      code: string | null,
      messageId: string | null = null,
    ) =>
      command("mail_frozen_settle", {
        p_expected_tenant_id: side.tenant,
        p_id: id,
        p_call: call,
        p_answer: answer,
        p_code: code,
        p_message_id: messageId,
        p_message: null,
      });

    const frozenOf = (id: string) =>
      rowOf(
        `SELECT ${KEPT}, sealed IS NOT NULL AS live, purged_at IS NOT NULL AS purged
           FROM private.mail_frozen_messages WHERE send_log_id = $1`,
        [id],
      );

    const logOf = (id: string) =>
      rowOf(
        `SELECT status, error_code, resend_message_id, retry_count, consent
           FROM public.email_send_logs WHERE id = $1`,
        [id],
      );

    const takeUpAgain = (id: string) =>
      db.query(
        "UPDATE public.email_send_logs SET claimed_at = claimed_at - INTERVAL '11 minutes' WHERE id = $1",
        [id],
      );

    const pastDeadline = (id: string) =>
      db.query(
        `UPDATE private.mail_frozen_messages
            SET created_at = created_at - INTERVAL '24 hours', expires_at = expires_at - INTERVAL '24 hours'
          WHERE send_log_id = $1`,
        [id],
      );

    beforeAll(async () => {
      vi.stubEnv(
        "RESEND_ENCRYPTION_KEY",
        randomBytes(32).toString("base64url"),
      );
      vi.stubEnv("RESEND_ENCRYPTION_KEY_PREVIOUS", "");
      vi.stubEnv("RESEND_API_KEY", "re_of_the_platform");
      await db.connect();
      await holdMailPart(db);

      const { definition } = await rowOf(
        "SELECT pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure($1)) AS definition",
        [SOURCE],
      );

      earlierSource = definition === null ? null : readText(definition);
      await db.query(FIXTURE);

      if (earlierSource === null) {
        await db.query(
          `REVOKE ALL ON FUNCTION ${SOURCE} FROM PUBLIC, anon, authenticated, service_role`,
        );
        await db.query(`GRANT EXECUTE ON FUNCTION ${SOURCE} TO tenant_guard`);
      }
    }, MAIL_PART_WAIT_MS);

    beforeEach(async () => {
      vi.stubGlobal("fetch", provider);
      steps.length = 0;
      calls.length = 0;
      audits.length = 0;
      a = await newSide("FrozenA");
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    afterAll(async () => {
      vi.unstubAllEnvs();

      try {
        await db.query(earlierSource ?? `DROP FUNCTION IF EXISTS ${SOURCE}`);
        await removeTenantsAndLogins(db, {
          tenants: sides.map(({ tenant }) => tenant),
          users,
        });
      } finally {
        await releaseMailPart(db);
        await db.end();
      }
    }, 300_000);

    describe("opening", () => {
      it("keeps the finished message sealed beside its mail record", async () => {
        const id = await opened(a);

        const { text } = await rowOf(
          `SELECT pg_catalog.concat(pg_catalog.to_jsonb(f), pg_catalog.to_jsonb(l)) AS text
             FROM private.mail_frozen_messages AS f
             JOIN public.email_send_logs AS l ON l.id = f.send_log_id
            WHERE l.id = $1`,
          [id],
        );

        for (const secret of [
          a.email,
          "news@example.test",
          "News from the field",
          "Hello from the field",
          API_KEY,
        ]) {
          expect(readText(text)).not.toContain(secret);
        }

        await expect(frozenOf(id)).resolves.toMatchObject({
          calls: 0,
          live: true,
          purged: false,
        });
      });

      it("answers a repeated request with the first record", async () => {
        const mail = await freeze(a);
        const first = await open(a.tenant, mail);
        const again = await open(a.tenant, mail);

        const sealedAgain = await open(
          a.tenant,
          await freeze(a, {
            submissionKey: readText(mail.request.submission_key),
          }),
        );

        for (const answer of [again, sealedAgain]) {
          expect(answer).toMatchObject({
            id: first.id,
            created: false,
            status: "pending",
          });
        }

        await expect(
          rowOf(
            "SELECT count(*)::int AS n FROM private.mail_frozen_messages WHERE tenant_id = $1",
            [a.tenant],
          ),
        ).resolves.toStrictEqual({ n: 1 });
      });

      it("refuses another message under a used key", async () => {
        const mail = await freeze(a);
        await open(a.tenant, mail);
        const submissionKey = readText(mail.request.submission_key);

        const otherText = await freeze(a, { submissionKey, text: "Changed" });

        await expect(open(a.tenant, otherText)).rejects.toMatchObject({
          code: "23505",
          message: "mail_request_conflict",
        });

        await expect(
          open(a.tenant, {
            ...mail,
            request: { ...mail.request, recipient_id: randomUUID() },
          }),
        ).rejects.toMatchObject({ code: "23505" });

        for (const version of [
          "envelope_version",
          "artifact_version",
          "renderer_version",
        ]) {
          await expect(
            open(a.tenant, {
              ...mail,
              frozen: { ...mail.frozen, [version]: "other@9" },
            }),
          ).rejects.toMatchObject({ code: "23505" });
        }
      });

      it("makes one record from two requests at once", async () => {
        const mail = await freeze(a);

        const other = await freeze(a, {
          submissionKey: readText(mail.request.submission_key),
          recipientId: randomUUID(),
        });

        await withTwo(async (first, second, waiting) => {
          const created = await beginOpen(first, a.tenant, mail);
          const repeated = openOn(second, a.tenant, mail);
          await waiting();
          await first.query("COMMIT");

          expect(created).toMatchObject({ created: true });
          await expect(repeated).resolves.toMatchObject({
            id: created.id,
            created: false,
          });
        });

        await expect(open(a.tenant, other)).rejects.toMatchObject({
          code: "23505",
        });
      });

      it.each([
        [
          "the recipient",
          "UPDATE public.donors SET email = 'moved-' || email WHERE tenant_id = $1",
          "source",
        ],
        [
          "the shown name",
          "UPDATE public.donors SET name = 'New name' WHERE tenant_id = $1",
          "source",
        ],
        [
          "the sender",
          "UPDATE public.tenant_email_settings SET default_from_name = 'Other' WHERE tenant_id = $1",
          "sender",
        ],
      ])(
        "refuses a message made before %s changed",
        async (_name, change, detail) => {
          const mail = await freeze(a);
          await db.query(change, [a.tenant]);

          await expect(open(a.tenant, mail)).rejects.toMatchObject({
            code: "40001",
            message: "mail_request_stale",
            detail,
          });
        },
      );

      it("stores nothing for a source that says no", async () => {
        const mail = await freeze(a);
        await db.query(
          "UPDATE public.email_suppression_groups SET name = 'withdrawn' WHERE id = $1",
          [a.source],
        );

        await expect(open(a.tenant, mail)).rejects.toMatchObject({
          code: "55000",
          message: "mail_source_withheld",
          detail: "withdrawn",
        });

        await expect(
          rowOf(
            "SELECT count(*)::int AS n FROM public.email_send_logs WHERE tenant_id = $1",
            [a.tenant],
          ),
        ).resolves.toStrictEqual({ n: 0 });
      });

      it("knows no source for a class that has none yet", async () => {
        const mail = await freeze(a);

        for (const purpose of [
          "receipt",
          "newsletter_reply_check",
          "x; SELECT 1",
        ]) {
          await expect(
            open(a.tenant, { ...mail, request: { ...mail.request, purpose } }),
          ).rejects.toMatchObject({
            code: "55000",
            detail: "source_unsupported",
          });
        }
      });

      it("keeps organizations apart", async () => {
        const b = await newSide("FrozenB");
        const mail = await freeze(a);

        await expect(open(b.tenant, mail)).rejects.toMatchObject({
          code: "55000",
          detail: "source_missing",
        });

        await db.query("BEGIN");
        await db.query(
          "SELECT pg_catalog.set_config('app.current_tenant_id', $1, true)",
          [b.tenant],
        );
        await db.query("SET LOCAL ROLE tenant_guard");

        await expect(
          db.query("SELECT private.mail_open_frozen($1, $2, $3)", [
            a.tenant,
            JSON.stringify(mail.request),
            JSON.stringify(mail.frozen),
          ]),
        ).rejects.toMatchObject({ code: "42501" });
        await db.query("ROLLBACK");
      });

      it("records a restricted recipient and keeps no text", async () => {
        const mail = await freeze(a);
        await db.query(
          "UPDATE public.donors SET do_not_contact = true WHERE id = $1",
          [a.donor],
        );
        const answer = await open(a.tenant, mail);

        expect(answer).toMatchObject({ created: true, status: "suppressed" });
        await expect(
          rowOf(
            "SELECT count(*)::int AS n FROM private.mail_frozen_messages WHERE tenant_id = $1",
            [a.tenant],
          ),
        ).resolves.toStrictEqual({ n: 0 });

        await expect(deliver(a, readRowId(answer))).resolves.toMatchObject({
          status: "suppressed",
          called: false,
        });
        expect(calls).toStrictEqual([]);
      });
    });

    describe("calling the provider", () => {
      it("sends the stored message once and clears it", async () => {
        const id = await opened(a);

        await expect(deliver(a, id)).resolves.toMatchObject({
          status: "sent",
          called: true,
        });
        await expect(deliver(a, id)).resolves.toMatchObject({
          status: "sent",
          called: false,
        });

        expect(calls).toHaveLength(1);
        expect(JSON.parse(calls[0]?.body ?? "")).toMatchObject({
          to: a.email,
          subject: "News from the field",
          text: "Hello from the field",
        });
        await expect(frozenOf(id)).resolves.toMatchObject({
          calls: 1,
          answered: 1,
          unanswered: 0,
          last_answer: "accepted",
          live: false,
          purged: true,
        });
      });

      it("lets one of two workers call", async () => {
        const id = await opened(a);

        await withTwo(async (first, second, waiting) => {
          const taken = await beginClaim(first, a, id);
          const late = beginClaim(second, a, id);
          await waiting();
          await first.query("COMMIT");

          expect(taken).toMatchObject({ claimed: true, call: 1 });
          await expect(late).resolves.toMatchObject({
            claimed: false,
            status: "submitting",
          });
          await second.query("ROLLBACK");
        });

        await expect(frozenOf(id)).resolves.toMatchObject({ calls: 1 });
      });

      it("gives this worker its turn past a full page for other environments and keys", async () => {
        const waiting: string[] = [];

        for (let index = 0; index < 25; index += 1) {
          waiting.push(await opened(a));
        }

        const next = await opened(a);
        const other = await newSide("FrozenB");
        const neighbour = await opened(other);
        const later = await opened(a);

        await db.query(
          `UPDATE private.mail_frozen_messages SET
             environment = CASE WHEN send_log_id = $1 THEN 'other' ELSE environment END,
             key_id = CASE WHEN send_log_id = $1 THEN key_id ELSE 'retired' END
           WHERE send_log_id = ANY($2::uuid[])`,
          [waiting[0], waiting],
        );
        await db.query(
          `UPDATE public.email_send_logs SET requested_at = clock_timestamp() - CASE
             WHEN id = $1 THEN interval '6 minutes'
             WHEN id = $2 THEN interval '5 minutes'
             WHEN id = $3 THEN interval '4 minutes'
             ELSE interval '8 minutes' END
           WHERE id = ANY($4::uuid[])`,
          [next, later, neighbour, [...waiting, next, later, neighbour]],
        );

        const context = await workerFor(next);

        const options = {
          p_limit: 2,
          p_purpose: PURPOSE,
          p_source_kind: PURPOSE,
          p_environment: context.p_environment,
          p_key_ids: context.p_key_ids,
        };

        await expect(
          listDueFrozenMail(mailClient, PURPOSE, PURPOSE, 2),
        ).resolves.toStrictEqual([
          { tenant_id: a.tenant, id: next },
          { tenant_id: other.tenant, id: neighbour },
        ]);
        await expect(
          command("mail_frozen_due", { ...options, p_key_ids: [] }),
        ).resolves.toMatchObject({ data: { rows: [] } });
        await expect(claim(a, next)).resolves.toMatchObject({ claimed: true });
        await expect(
          command("mail_frozen_due", options),
        ).resolves.toMatchObject({
          data: {
            rows: [
              { tenant_id: a.tenant, id: later },
              { tenant_id: other.tenant, id: neighbour },
            ],
          },
        });
      });

      it("leaves a sender on a retired key to the right worker before taking the page", async () => {
        const b = await newSide("FrozenB");
        await db.query(
          "UPDATE public.tenant_email_settings SET resend_api_key_encrypted = 'v2:retired:iv:tag:value' WHERE tenant_id = $1",
          [a.tenant],
        );
        const old = await opened(a);
        const next = await opened(b);
        await db.query(
          `UPDATE public.email_send_logs
              SET requested_at = clock_timestamp() - CASE WHEN id = $1 THEN INTERVAL '5 hours' ELSE INTERVAL '4 hours' END
            WHERE id IN ($1, $2)`,
          [old, next],
        );

        await expect(
          listDueFrozenMail(mailClient, PURPOSE, PURPOSE, 1),
        ).resolves.toStrictEqual([{ id: next, tenant_id: b.tenant }]);

        const worker = await workerFor(old);
        await expect(
          command("mail_frozen_due", {
            p_limit: 1,
            p_environment: worker.p_environment,
            p_key_ids: [...worker.p_key_ids, "retired"],
            p_purpose: PURPOSE,
            p_source_kind: PURPOSE,
          }),
        ).resolves.toMatchObject({
          data: { rows: [{ id: old, tenant_id: a.tenant }] },
        });
        await db.query(
          "UPDATE public.tenant_email_settings SET is_connected = false WHERE tenant_id = $1",
          [a.tenant],
        );
        await expect(
          listDueFrozenMail(mailClient, PURPOSE, PURPOSE, 1),
        ).resolves.toStrictEqual([{ id: old, tenant_id: a.tenant }]);
        await expect(claim(a, old)).resolves.toMatchObject({
          error_code: "sender_changed",
          claimed: false,
        });
        await claim(b, next);
      });

      it("can list another organization's mail while an expired message is locked", async () => {
        const late = await opened(a);
        const other = await newSide("FrozenB");
        const next = await opened(other);
        const worker = await workerFor(next);
        await pastDeadline(late);
        await db.query(
          "UPDATE public.email_send_logs SET requested_at = clock_timestamp() - INTERVAL '6 hours' WHERE id = $1",
          [next],
        );

        await withTwo(async (first, second) => {
          await first.query("BEGIN");
          await first.query(
            "SELECT id FROM public.email_send_logs WHERE id = $1 FOR UPDATE",
            [late],
          );
          await second.query("SET lock_timeout = '750ms'");
          await second.query("SET ROLE service_role");

          const listed = await rowOf(
            "SELECT public.mail_frozen_due(1, $1, $1, $2, $3) AS due",
            [PURPOSE, worker.p_environment, worker.p_key_ids],
            second,
          );

          expect(listed.due).toStrictEqual({
            rows: [{ id: next, tenant_id: other.tenant }],
          });
          await first.query("ROLLBACK");
        });
        await claim(other, next);
      });

      it("leaves the message to a worker that can send it", async () => {
        const id = await opened(a);

        const cases: [Record<string, Json>, string][] = [
          [{ p_environment: "production" }, "other_environment"],
          [{ p_environment: null }, "other_environment"],
          [{ p_key_ids: ["another"] }, "key_not_held"],
          [{ p_key_ids: null }, "key_not_held"],
          [{ p_credential_sha256: null }, "key_not_held"],
        ];

        for (const [change, code] of cases) {
          await expect(claim(a, id, change)).resolves.toMatchObject({
            claimed: false,
            status: "pending",
            error_code: code,
          });
        }

        await expect(logOf(id)).resolves.toMatchObject({
          status: "pending",
          error_code: null,
        });
        await expect(frozenOf(id)).resolves.toMatchObject({
          calls: 0,
          live: true,
        });
        await expect(deliver(a, id)).resolves.toMatchObject({ called: true });
      });

      it("waits with a blank provider key, and never uses the platform's", async () => {
        await db.query(
          "UPDATE public.tenant_email_settings SET resend_api_key_encrypted = $2 WHERE tenant_id = $1",
          [a.tenant, encryptResendApiKey(" ")],
        );
        const id = await opened(a);

        await expect(deliver(a, id)).resolves.toMatchObject({
          status: "pending",
          errorCode: "key_not_held",
          called: false,
        });

        expect(calls).toStrictEqual([]);
        await expect(frozenOf(id)).resolves.toMatchObject({
          calls: 0,
          last_answer: null,
          live: true,
        });
      });

      it("ends as failed under a key that cannot name the message, without a request", async () => {
        const id = await opened(a, {
          submissionKey: `${PURPOSE}/${randomUUID()}\n2`,
        });

        await expect(deliver(a, id)).resolves.toMatchObject({
          status: "failed",
          errorCode: "submission_key_unusable",
        });

        expect(calls).toStrictEqual([]);
        await expect(frozenOf(id)).resolves.toMatchObject({
          last_answer: "submission_key_unusable",
          unanswered: 0,
          live: false,
        });
      });

      it("records the HTTP status beside an answer that contradicts it", async () => {
        const id = await opened(a);
        steps.push(problem(422, "missing_required_field", 500));
        await deliver(a, id);

        await expect(
          rowOf(
            "SELECT error_message FROM public.email_send_logs WHERE id = $1",
            [id],
          ),
        ).resolves.toStrictEqual({
          error_message:
            "HTTP 500: missing_required_field: The provider said no.",
        });
      });

      it("never sends to an address other than the one it checked", async () => {
        const id = await opened(a, {
          email: prepareEmail({
            from: { email: "news@example.test" },
            to: { email: "someone-else@example.test" },
            subject: "News from the field",
            html: "<p>Hello</p>",
            text: "Hello",
            tags: [],
          }),
        });

        await expect(deliver(a, id)).resolves.toMatchObject({
          status: "failed",
          errorCode: "recipient_changed",
          called: false,
        });
        expect(calls).toStrictEqual([]);
        await expect(frozenOf(id)).resolves.toMatchObject({ live: false });
      });

      it("keeps the restrictions it was sent under beside those at the open", async () => {
        const id = await opened(a);
        await db.query(
          "UPDATE public.donors SET do_not_email = true WHERE id = $1",
          [a.donor],
        );
        await deliver(a, id);

        const { consent, status } = await logOf(id);

        expect(status).toBe("sent");
        expect(consent).toMatchObject({
          allowed: true,
          flags: { do_not_email: true },
          at_open: { allowed: true, flags: { do_not_email: false } },
        });
      });

      it("never calls again after a worker that vanished", async () => {
        const id = await opened(a);
        await expect(claim(a, id)).resolves.toMatchObject({
          claimed: true,
          call: 1,
        });

        await expect(deliver(a, id)).resolves.toMatchObject({
          status: "submitting",
          called: false,
        });
        await takeUpAgain(id);
        await expect(deliver(a, id)).resolves.toMatchObject({
          status: "unknown",
          errorCode: "outcome_unknown",
          called: false,
        });

        expect(calls).toStrictEqual([]);
        await expect(frozenOf(id)).resolves.toMatchObject({ live: false });
      });

      it("will not repeat a recorded answer outside the three allowed causes", async () => {
        const id = await opened(a);
        await claim(a, id);
        await settle(a, id, 1, "no_answer", "provider_contract_drift");
        await takeUpAgain(id);

        await expect(deliver(a, id)).resolves.toMatchObject({
          status: "unknown",
          called: false,
        });
        expect(calls).toHaveLength(0);
      });

      it.each([1, 3])(
        "never makes a fourth call with %i unanswered on a pre-existing envelope",
        async (unanswered) => {
          const id = await opened(a);
          await claim(a, id);
          await db.query(
            `UPDATE private.mail_frozen_messages
                SET calls = 3, answered = 3, unanswered = $2, last_answer = 'provider_5xx'
              WHERE send_log_id = $1`,
            [id, unanswered],
          );
          await takeUpAgain(id);

          await expect(deliver(a, id)).resolves.toMatchObject({
            status: "unknown",
            called: false,
          });
          expect(calls).toHaveLength(0);
        },
      );

      it.each([
        [1, 0, "daily_quota_exceeded", "failed", "daily_quota_exceeded"],
        [2, 1, "provider_5xx", "unknown", "outcome_unknown"],
      ] as const)(
        "keeps a previous refusal even after %i calls",
        async (total, unanswered, code, status, errorCode) => {
          const id = await opened(a);
          await claim(a, id);
          await db.query(
            `UPDATE private.mail_frozen_messages
              SET calls = $2, answered = $2, unanswered = $3, last_answer = $4
            WHERE send_log_id = $1`,
            [id, total, unanswered, code],
          );
          await takeUpAgain(id);

          await expect(deliver(a, id)).resolves.toMatchObject({
            status,
            errorCode,
            called: false,
          });
          await expect(frozenOf(id)).resolves.toMatchObject({ live: false });
          expect(calls).toHaveLength(0);
        },
      );

      it("repeats a call without an answer twice, with the same bytes and key", async () => {
        const id = await opened(a);
        steps.push(
          noAnswer(),
          problem(500, "internal_server_error"),
          problem(409, "concurrent_idempotent_requests"),
        );

        await deliver(a, id);
        await expect(logOf(id)).resolves.toMatchObject({
          status: "submitting",
          error_code: "network_or_timeout",
        });
        await takeUpAgain(id);
        await deliver(a, id);
        await takeUpAgain(id);

        await expect(deliver(a, id)).resolves.toMatchObject({
          status: "unknown",
          called: true,
        });
        await takeUpAgain(id);
        await deliver(a, id);

        expect(calls).toHaveLength(3);
        expect(new Set(calls.map(({ key }) => key)).size).toBe(1);
        expect(new Set(calls.map(({ body }) => body)).size).toBe(1);

        await expect(
          settle(a, id, 1, "accepted", null, "msg_late"),
        ).resolves.toMatchObject({
          data: { status: "sent", message_id: "msg_late" },
        });
      });

      it.each([200, 422])(
        "asks again for a %i answer that broke off, with the same bytes and key, and learns the message id",
        async (status) => {
          const id = await opened(a);
          const messageId = `msg_${randomUUID()}`;
          steps.push(saysJson(status, brokenOff()), accepted(messageId));

          await expect(deliver(a, id)).resolves.toMatchObject({
            status: "submitting",
            errorCode: "network_or_timeout",
          });
          await expect(frozenOf(id)).resolves.toMatchObject({
            calls: 1,
            unanswered: 1,
            live: true,
          });
          await takeUpAgain(id);

          await expect(deliver(a, id)).resolves.toMatchObject({
            status: "sent",
            messageId,
          });
          expect(calls).toHaveLength(2);
          expect(calls[1]).toStrictEqual(calls[0]);
        },
      );

      it.each([
        ["rate_limit_exceeded", "rate_limited"],
        ["daily_quota_exceeded", "daily_quota_exceeded"],
        ["monthly_quota_exceeded", "monthly_quota_exceeded"],
      ] as const)(
        "ends this envelope after a definite %s",
        async (reason, code) => {
          const id = await opened(a);
          steps.push(problem(429, reason), accepted());
          await expect(deliver(a, id)).resolves.toMatchObject({
            status: "failed",
            errorCode: code,
          });
          await takeUpAgain(id);
          await expect(deliver(a, id)).resolves.toMatchObject({
            status: "failed",
            called: false,
          });
          await expect(frozenOf(id)).resolves.toMatchObject({
            calls: 1,
            answered: 1,
            unanswered: 0,
            live: false,
          });
          expect(calls).toHaveLength(1);
        },
      );

      it("keeps earlier uncertainty when the second call is rate limited", async () => {
        const id = await opened(a);
        steps.push(noAnswer(), problem(429, "rate_limit_exceeded"), accepted());
        await deliver(a, id);
        await takeUpAgain(id);
        await expect(deliver(a, id)).resolves.toMatchObject({
          status: "unknown",
          errorCode: "refused_after_unanswered",
        });
        await takeUpAgain(id);
        await expect(deliver(a, id)).resolves.toMatchObject({ called: false });
        expect(calls).toHaveLength(2);
      });

      it("fits jitter between the provider wait and the remaining deadline", async () => {
        const id = await opened(a);
        await claim(a, id);
        await db.query(
          "UPDATE private.mail_frozen_messages SET expires_at = clock_timestamp() + INTERVAL '40 seconds' WHERE send_log_id = $1",
          [id],
        );
        await db.query("SELECT setseed(0.5)");
        await db.query(
          "SELECT public.mail_frozen_settle_after($1, $2, 1, 'no_answer', 'provider_5xx', NULL, NULL, 5)",
          [a.tenant, id],
        );
        await expect(logOf(id)).resolves.toMatchObject({
          status: "submitting",
        });
        await expect(
          rowOf(
            `SELECT f.retry_delay_ms >= 5000 AS waited,
                    l.claimed_at + f.retry_delay_ms * INTERVAL '1 millisecond' < f.expires_at AS in_time
               FROM private.mail_frozen_messages AS f
               JOIN public.email_send_logs AS l ON l.id = f.send_log_id
              WHERE l.id = $1`,
            [id],
          ),
        ).resolves.toMatchObject({ waited: true, in_time: true });
      });

      it("waits for Retry-After on this key and still counts every call", async () => {
        const id = await opened(a);
        const wait = problem(500, "application_error");
        wait.headers.set("retry-after", "1800");
        steps.push(
          wait,
          noAnswer(),
          problem(409, "concurrent_idempotent_requests"),
          accepted(),
        );
        await deliver(a, id);
        await takeUpAgain(id);
        const due = () => listDueFrozenMail(mailClient, PURPOSE, PURPOSE, 25);
        await expect(due()).resolves.not.toContainEqual({
          tenant_id: a.tenant,
          id,
        });
        await expect(deliver(a, id)).resolves.toMatchObject({
          status: "submitting",
          called: false,
        });
        await takeUpAgain(id);
        await expect(deliver(a, id)).resolves.toMatchObject({ called: false });
        await takeUpAgain(id);
        await expect(due()).resolves.toContainEqual({
          tenant_id: a.tenant,
          id,
        });
        await expect(deliver(a, id)).resolves.toMatchObject({ called: true });
        await takeUpAgain(id);
        await expect(deliver(a, id)).resolves.toMatchObject({
          status: "unknown",
          called: true,
        });
        await takeUpAgain(id);
        await expect(deliver(a, id)).resolves.toMatchObject({ called: false });
        expect(calls).toHaveLength(3);
        expect(calls[1]).toStrictEqual(calls[0]);
        expect(calls[2]).toStrictEqual(calls[0]);
      });

      it("stops if the provider's wait would pass the earlier deadline", async () => {
        const id = await opened(a, {
          expiresAt: new Date(Date.now() + 3_600_000),
        });

        const wait = problem(409, "concurrent_idempotent_requests");
        wait.headers.set("retry-after", "7200");
        steps.push(wait, accepted());
        await expect(deliver(a, id)).resolves.toMatchObject({
          status: "unknown",
          called: true,
        });
        await expect(frozenOf(id)).resolves.toMatchObject({ live: false });
        expect(calls).toHaveLength(1);
      });

      it("does not believe a refusal after a call without an answer", async () => {
        const id = await opened(a);
        steps.push(noAnswer(), problem(422, "missing_required_field"));
        await deliver(a, id);
        await takeUpAgain(id);

        await expect(deliver(a, id)).resolves.toMatchObject({
          status: "unknown",
          errorCode: "refused_after_unanswered",
        });
        await expect(frozenOf(id)).resolves.toMatchObject({
          last_answer: "missing_required_field",
          live: false,
        });
      });

      it.each<[string, () => Response, string]>([
        [
          "a reused error type",
          () => problem(403, "validation_error"),
          "provider_contract_drift",
        ],
        [
          "an error type that does not belong to a send",
          () => problem(401, "restricted_api_key"),
          "provider_contract_drift",
        ],
        [
          "a known error type at another status",
          () => problem(400, "missing_required_field"),
          "provider_contract_drift",
        ],
        [
          "an unknown error type",
          () => problem(422, "something_new"),
          "unknown_provider_code",
        ],
        [
          "other bytes under its key",
          () => problem(409, "invalid_idempotent_request"),
          "idempotency_payload_conflict",
        ],
        [
          "a page that is not the provider's own answer",
          () =>
            new Response("<h1>Server error</h1>", {
              status: 500,
              headers: { "Content-Type": "text/html" },
            }),
          "malformed_or_missing_provider_code",
        ],
        [
          "an acceptance without a message id",
          () => Response.json({}),
          "malformed_or_missing_provider_code",
        ],
        [
          "an acceptance whose message id has blanks around it",
          () => accepted(" msg_1 "),
          "malformed_or_missing_provider_code",
        ],
        [
          "an acceptance that is a page",
          () => saysJson(200, "<h1>OK</h1>"),
          "malformed_or_missing_provider_code",
        ],
        [
          "an acceptance without content",
          () => saysJson(204, null),
          "malformed_or_missing_provider_code",
        ],
        [
          "an empty server error that says it is JSON",
          () => saysJson(500, ""),
          "malformed_or_missing_provider_code",
        ],
        [
          "an acceptance that gives two message ids",
          () => saysJson(200, '{"id":"msg_A","id":"msg_B"}'),
          "malformed_or_missing_provider_code",
        ],
        [
          "a refusal that gives two statuses",
          () =>
            saysJson(
              422,
              '{"statusCode":500,"statusCode":422,"name":"missing_required_field"}',
            ),
          "malformed_or_missing_provider_code",
        ],
        [
          "an exact refusal under a server error",
          () => problem(422, "missing_required_field", 500),
          "contradictory_provider_evidence",
        ],
        [
          "an exact refusal under a success",
          () => problem(403, "invalid_api_key", 200),
          "contradictory_provider_evidence",
        ],
        [
          "a rate limit under a server error",
          () => problem(429, "rate_limit_exceeded", 500),
          "contradictory_provider_evidence",
        ],
        [
          "a server error under a refused request",
          () => problem(500, "application_error", 422),
          "contradictory_provider_evidence",
        ],
        [
          "an acceptance that also holds an error",
          () =>
            Response.json({ id: "msg_1", error: { name: "validation_error" } }),
          "contradictory_provider_evidence",
        ],
        [
          "a request still running that also holds an idempotency conflict",
          () =>
            saysJson(
              409,
              '{"statusCode":409,"name":"concurrent_idempotent_requests","error":{"statusCode":409,"name":"invalid_idempotent_request"}}',
            ),
          "contradictory_provider_evidence",
        ],
      ])(
        "ends as unknown after %s, and never calls again",
        async (_case, reply, code) => {
          const mail = await freeze(a);
          const id = readRowId(await open(a.tenant, mail));
          steps.push(reply());

          await expect(deliver(a, id)).resolves.toMatchObject({
            status: "unknown",
            errorCode: code,
            called: true,
          });
          await takeUpAgain(id);
          await expect(deliver(a, id)).resolves.toMatchObject({
            status: "unknown",
            errorCode: code,
            called: false,
          });

          await expect(frozenOf(id)).resolves.toMatchObject({
            calls: 1,
            answered: 1,
            unanswered: 0,
            last_answer: code,
            live: false,
            purged: true,
          });
          await expect(open(a.tenant, mail)).resolves.toMatchObject({
            id,
            created: false,
            status: "unknown",
          });

          const submissionKey = readText(mail.request.submission_key);

          await expect(
            open(a.tenant, await freeze(a, { submissionKey, text: "Changed" })),
          ).rejects.toMatchObject({
            code: "23505",
            message: "mail_request_conflict",
          });
          expect(calls).toHaveLength(1);
        },
      );

      it("counts an answer once and only for the open call", async () => {
        const id = await opened(a);
        await claim(a, id);

        for (const [call, answer, code, message] of [
          [0, "no_answer", "network_or_timeout", null],
          [2, "no_answer", "network_or_timeout", null],
        ] as const) {
          await expect(
            settle(a, id, call, answer, code, message),
          ).resolves.toMatchObject({ error: { code: "42501" } });
        }

        for (const [answer, code, message] of [
          ["accepted", null, null],
          ["accepted", "code", "msg_1"],
          ["refused", null, null],
          ["lost", "code", null],
        ] as const) {
          await expect(
            settle(a, id, 1, answer, code, message),
          ).resolves.toMatchObject({ error: { code: "22023" } });
        }

        await settle(a, id, 1, "no_answer", "network_or_timeout");
        await settle(a, id, 1, "no_answer", "network_or_timeout");
        await settle(a, id, 1, "refused", "missing_required_field");
        await expect(frozenOf(id)).resolves.toMatchObject({
          answered: 1,
          unanswered: 1,
          last_answer: "network_or_timeout",
        });
        await expect(logOf(id)).resolves.toMatchObject({
          status: "submitting",
        });
      });
    });

    describe("a change before the call", () => {
      const changes: [string, string, string, string][] = [
        [
          "the source is withdrawn",
          "UPDATE public.email_suppression_groups SET name = 'withdrawn' WHERE tenant_id = $1",
          "not_sent",
          "withdrawn",
        ],
        [
          "the recipient moved",
          "UPDATE public.donors SET email = 'moved-' || email WHERE tenant_id = $1",
          "not_sent",
          "recipient_changed",
        ],
        [
          "the shown name changed",
          "UPDATE public.donors SET name = 'New name' WHERE tenant_id = $1",
          "not_sent",
          "profile_changed",
        ],
        [
          "the recipient asked for no contact",
          "UPDATE public.donors SET do_not_contact = true WHERE tenant_id = $1",
          "suppressed",
          "do_not_contact",
        ],
        [
          "the address bounced",
          `INSERT INTO public.email_suppressions (tenant_id, email, suppression_type)
           SELECT d.tenant_id, public.mail_suppression_key(d.email), 'bounce' FROM public.donors AS d WHERE d.tenant_id = $1`,
          "suppressed",
          "suppressed",
        ],
        [
          "the sender changed its address",
          "UPDATE public.tenant_email_settings SET default_from_email = 'other@example.test' WHERE tenant_id = $1",
          "not_sent",
          "sender_changed",
        ],
        [
          "the sender was disconnected",
          "UPDATE public.tenant_email_settings SET is_connected = false WHERE tenant_id = $1",
          "not_sent",
          "sender_changed",
        ],
        [
          "the provider key was replaced",
          "UPDATE public.tenant_email_settings SET resend_api_key_encrypted = 'v2:other' WHERE tenant_id = $1",
          "not_sent",
          "sender_changed",
        ],
      ];

      it.each(changes)(
        "stops the message when %s",
        async (_name, change, status, code) => {
          const id = await opened(a);
          await db.query(change, [a.tenant]);

          await expect(deliver(a, id)).resolves.toMatchObject({
            status,
            errorCode: code,
            called: false,
          });
          expect(calls).toStrictEqual([]);
          expect(audits).toHaveLength(status === "suppressed" ? 1 : 0);
          await expect(frozenOf(id)).resolves.toMatchObject({
            calls: 0,
            live: false,
          });
        },
      );

      it.each(changes)(
        "does not claim it was never sent after an open call when %s",
        async (_name, change) => {
          const id = await opened(a);
          steps.push(noAnswer());
          await deliver(a, id);
          await takeUpAgain(id);
          await db.query(change, [a.tenant]);

          await expect(deliver(a, id)).resolves.toMatchObject({
            status: "unknown",
            called: false,
          });
          expect(calls).toHaveLength(1);
        },
      );

      it.each(["suspended", "closed"])(
        "withholds new and pending messages for a %s organization",
        async (status) => {
          const id = await opened(a);
          const called = await opened(a);
          await claim(a, called);
          await settle(a, called, 1, "no_answer", "network_or_timeout");
          await takeUpAgain(called);
          await db.query(
            "UPDATE public.tenants SET status = $1 WHERE id = $2",
            [status, a.tenant],
          );

          await expect(opened(a)).rejects.toMatchObject({
            code: "55000",
            detail: "organization_inactive",
          });
          await expect(claim(a, id)).resolves.toMatchObject({
            claimed: false,
            status: "not_sent",
            error_code: "organization_inactive",
          });
          await expect(claim(a, called)).resolves.toMatchObject({
            claimed: false,
            status: "unknown",
            error_code: "organization_inactive",
          });
          expect(calls).toHaveLength(0);
        },
      );

      it("waits for a suspension that began before the claim", async () => {
        const id = await opened(a);
        await withTwo(async (first, second, waiting) => {
          await first.query("BEGIN");
          await first.query(
            "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
            [a.tenant],
          );
          const decision = beginClaim(second, a, id);
          await waiting();
          await first.query("COMMIT");
          await expect(decision).resolves.toMatchObject({
            claimed: false,
            status: "not_sent",
            error_code: "organization_inactive",
          });
          await second.query("COMMIT");
        });
      });

      it("keeps a definite rejection when the source is later withdrawn", async () => {
        const id = await opened(a);
        steps.push(problem(429, "rate_limit_exceeded"));
        await deliver(a, id);
        await takeUpAgain(id);
        await db.query(
          "UPDATE public.email_suppression_groups SET name = 'withdrawn' WHERE id = $1",
          [a.source],
        );

        await expect(deliver(a, id)).resolves.toMatchObject({
          status: "failed",
          errorCode: "rate_limited",
          called: false,
        });
        expect(calls).toHaveLength(1);
      });
    });

    describe("the deadline", () => {
      it("is never later than 23 hours, and may be earlier", async () => {
        const later = await opened(a, {
          expiresAt: new Date(Date.now() + 40 * 3_600_000),
        });

        const sooner = await opened(a, {
          expiresAt: new Date(Date.now() + 3_600_000),
        });

        const minutes = async (id: string) =>
          (
            await rowOf(
              `SELECT round(extract(epoch FROM expires_at - created_at) / 60)::int AS n
                 FROM private.mail_frozen_messages WHERE send_log_id = $1`,
              [id],
            )
          ).n;

        await expect(minutes(later)).resolves.toBe(23 * 60);
        await expect(minutes(sooner)).resolves.toBe(60);
      });

      it("ends a message at its claim", async () => {
        const id = await opened(a);
        await pastDeadline(id);

        await expect(deliver(a, id)).resolves.toMatchObject({
          status: "failed",
          errorCode: "deadline_passed",
          called: false,
        });

        const begun = await opened(a);
        steps.push(noAnswer());
        await deliver(a, begun);
        await takeUpAgain(begun);
        await pastDeadline(begun);

        await expect(deliver(a, begun)).resolves.toMatchObject({
          status: "unknown",
          errorCode: "outcome_unknown",
          called: false,
        });
        expect(calls).toHaveLength(1);
      });

      it.each([
        ["rate_limited", "failed", "rate_limited"],
        ["older_unknown_answer", "unknown", "outcome_unknown"],
      ] as const)(
        "keeps the earlier %s evidence at expiry whether claimed or swept",
        async (answer, status, code) => {
          const byWorker = await opened(a);
          const bySweep = await opened(a);

          for (const id of [byWorker, bySweep]) {
            await claim(a, id);
            await db.query(
              "UPDATE private.mail_frozen_messages SET answered = 1, last_answer = $2 WHERE send_log_id = $1",
              [id, answer],
            );
            await takeUpAgain(id);
            await pastDeadline(id);
          }

          await claim(a, byWorker);
          await db.query(
            "SELECT private.expire_frozen_mail(clock_timestamp())",
          );

          for (const id of [byWorker, bySweep]) {
            await expect(logOf(id)).resolves.toMatchObject({
              status,
              error_code: code,
            });
            await expect(frozenOf(id)).resolves.toMatchObject({ live: false });
          }
        },
      );

      it("keeps the call history when acceptance contradicts a final refusal", async () => {
        const id = await opened(a);
        await claim(a, id);
        await settle(a, id, 1, "held_back", "rate_limited");
        const ended = await frozenOf(id);
        await settle(a, id, 1, "accepted", null, "msg_after_refusal");
        await expect(frozenOf(id)).resolves.toStrictEqual(ended);
        await expect(logOf(id)).resolves.toMatchObject({
          status: "failed",
          error_code: "rate_limited",
          resend_message_id: null,
        });
      });

      it("ends a message nobody picked up, in the sweep", async () => {
        const waiting = await opened(a);
        const late = await opened(a);
        const begun = await opened(a);
        await claim(a, begun);
        await pastDeadline(late);
        await pastDeadline(begun);

        await db.query("BEGIN");
        await db.query("SET LOCAL ROLE service_role");
        await db.query(
          "SELECT public.mail_delivery_sweep(0, 'newsletter', 'newsletter_recipient')",
        );
        await db.query("RESET ROLE");

        const [first, second, third] = [
          await logOf(waiting),
          await logOf(late),
          await logOf(begun),
        ];

        const live = (await frozenOf(late)).live;
        await db.query("ROLLBACK");

        expect(first).toMatchObject({ status: "pending" });
        expect(second).toMatchObject({
          status: "failed",
          error_code: "deadline_passed",
        });
        expect(third).toMatchObject({
          status: "unknown",
          error_code: "outcome_unknown",
        });
        expect(live).toBe(false);
      });

      it("does not call it unsent when a call begins while the sweep waits", async () => {
        const id = await opened(a);

        await withTwo(async (worker, sweep, waiting) => {
          await beginClaim(worker, a, id);
          await sweep.query("BEGIN");

          const swept = sweep.query(
            "SELECT private.expire_frozen_mail(clock_timestamp() + INTERVAL '24 hours')",
          );

          await waiting();
          await worker.query("COMMIT");
          await swept;

          await expect(
            rowOf(
              "SELECT status, error_code FROM public.email_send_logs WHERE id = $1",
              [id],
              sweep,
            ),
          ).resolves.toStrictEqual({
            status: "unknown",
            error_code: "outcome_unknown",
          });
        });
      });
    });

    describe("who may reach it", () => {
      it("answers a stored message only to the claim of its organization", async () => {
        const b = await newSide("FrozenB");
        const id = await opened(a);

        for (const answer of [
          await command("mail_frozen_claim", {
            p_expected_tenant_id: b.tenant,
            p_id: id,
            ...(await workerFor(id)),
          }),
          await settle(b, id, 1, "accepted", null, "msg_1"),
          await command("mail_frozen_settle_after", {
            p_expected_tenant_id: b.tenant,
            p_id: id,
            p_call: 1,
            p_answer: "no_answer",
            p_code: "provider_5xx",
            p_message_id: null,
            p_message: null,
            p_retry_after_seconds: 60,
          }),
        ]) {
          expect(answer).toMatchObject({
            data: null,
            error: { code: "42501", message: "mail_anchor_not_found" },
          });
        }

        await db.query("BEGIN");
        await db.query(
          "SELECT pg_catalog.set_config('app.current_tenant_id', $1, true)",
          [b.tenant],
        );
        await db.query("SET LOCAL ROLE tenant_guard");

        const { rows } = await db.query(
          "SELECT id FROM private.mail_frozen_messages",
        );

        await db.query("ROLLBACK");

        expect(readRows(rows)).toStrictEqual([]);
        await expect(logOf(id)).resolves.toMatchObject({ status: "pending" });
      });

      it.each([
        ["anon", "SELECT public.mail_frozen_claim($1, $2, NULL, NULL, NULL)"],
        [
          "authenticated",
          "SELECT public.mail_frozen_claim($1, $2, NULL, NULL, NULL)",
        ],
        [
          "authenticated",
          "SELECT public.mail_frozen_settle($1, $2, 1, 'accepted', NULL, 'msg_1', NULL)",
        ],
        [
          "authenticated",
          "SELECT public.mail_frozen_settle_after($1, $2, 1, 'no_answer', 'provider_5xx', NULL, NULL, 60)",
        ],
        [
          "anon",
          "SELECT public.mail_frozen_settle_after($1, $2, 1, 'no_answer', 'provider_5xx', NULL, NULL, 60)",
        ],
        [
          "anon",
          "SELECT public.mail_frozen_due(2, $1::text, $2::text, 'local', NULL)",
        ],
        [
          "authenticated",
          "SELECT public.mail_frozen_due(2, $1::text, $2::text, 'local', NULL)",
        ],
        [
          "service_role",
          "SELECT sealed FROM private.mail_frozen_messages WHERE tenant_id = $1 AND send_log_id = $2",
        ],
        [
          "service_role",
          "SELECT private.mail_open_frozen($1, NULL, $2::jsonb)",
        ],
        [
          "service_role",
          "SELECT private.mail_restriction($1, $2::text, false, NULL)",
        ],
        [
          "tenant_guard",
          "UPDATE private.mail_frozen_messages SET sealed = 'x' WHERE tenant_id = $1 AND send_log_id = $2",
        ],
        [
          "tenant_guard",
          "UPDATE private.mail_frozen_messages SET request_sha256 = 'x' WHERE tenant_id = $1 AND send_log_id = $2",
        ],
        [
          "tenant_guard",
          "DELETE FROM private.mail_frozen_messages WHERE tenant_id = $1 AND send_log_id = $2",
        ],
      ])("refuses %s: %s", async (role, sql) => {
        const id = await opened(a);
        await db.query("BEGIN");
        await db.query(`SET LOCAL ROLE ${role}`);

        await expect(db.query(sql, [a.tenant, id])).rejects.toMatchObject({
          code: "42501",
        });
        await db.query("ROLLBACK");
      });

      it("binds each new purpose to its own source and recipient kinds", async () => {
        const id = await opened(a);
        await db.query("BEGIN");

        const admits = async (kinds: string[]) => {
          await db.query("SAVEPOINT kinds");

          try {
            await db.query(
              "UPDATE public.email_send_logs SET purpose = $2, source_kind = $3, recipient_kind = $4 WHERE id = $1",
              [id, ...kinds],
            );

            return true;
          } catch (error) {
            if (!(error instanceof DatabaseError) || error.code !== "23514") {
              throw error;
            }

            return false;
          } finally {
            await db.query("ROLLBACK TO SAVEPOINT kinds");
          }
        };

        const pairs = [
          ["newsletter", "newsletter_recipient", "membership"],
          ["newsletter_test", "newsletter_test", "login"],
          ["newsletter_confirmation", "newsletter_signup", "signup"],
          ["newsletter_reply_check", "newsletter_reply_check", "typed"],
          ["support_reply", "support_reply", "conversation"],
        ];

        const admitted: string[][] = [];

        for (const [purpose = ""] of pairs) {
          for (const [, source = "", recipient = ""] of pairs) {
            const kinds = [purpose, source, recipient];

            if (await admits(kinds)) {
              admitted.push(kinds);
            }
          }
        }

        await expect(
          admits(["receipt", "newsletter_recipient", "membership"]),
        ).resolves.toBe(false);
        await db.query("ROLLBACK");

        expect(admitted).toStrictEqual(pairs);
      });
    });

    describe("restrictions", () => {
      const client = receiptClient(serviceClient(ADMIN_URL), "consent");

      async function giver(email: string, flag: string | null) {
        const party = randomUUID();

        await db.query(
          "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Giver')",
          [party, a.tenant],
        );

        await db.query(
          `INSERT INTO public.donors (tenant_id, party_id, name, email, do_not_email, do_not_contact)
           VALUES ($1, $2, 'Giver', $3, $4, $5)`,
          [
            a.tenant,
            party,
            email,
            flag === "do_not_email",
            flag === "do_not_contact",
          ],
        );

        return party;
      }

      async function linkLogin(email: string, party: string) {
        const user = randomUUID();
        users.push(user);
        await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [
          user,
          email,
        ]);

        await db.query(
          `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
           VALUES ($1, $2, $3, 'account_claim')`,
          [a.tenant, user, party],
        );
      }

      async function group(name: string) {
        return readRowId(
          await rowOf(
            "INSERT INTO public.email_suppression_groups (tenant_id, name) VALUES ($1, $2) RETURNING id",
            [a.tenant, name],
          ),
        );
      }

      const ruleSchema = z.looseObject({
        suppressions: z
          .array(z.looseObject({ id: z.string() }))
          .transform((rows) =>
            rows.toSorted((one, other) => one.id.localeCompare(other.id)),
          ),
      });

      async function restriction(
        email: string,
        marketing: boolean,
        groupId: string | null,
      ) {
        await db.query("BEGIN");

        try {
          await db.query(
            "SELECT pg_catalog.set_config('app.current_tenant_id', $1, true)",
            [a.tenant],
          );

          const { rule } = await rowOf(
            "SELECT private.mail_restriction($1, $2, $3, $4) AS rule",
            [a.tenant, email, marketing, groupId],
          );

          return ruleSchema.parse(rule);
        } finally {
          await db.query("ROLLBACK");
        }
      }

      type List = "news" | "events" | null;

      it.each<
        [
          string,
          {
            flag?: string;
            linked?: string;
            rows?: [string, List][];
            around?: string;
          },
        ]
      >([
        ["nothing", {}],
        [
          "no contact, for an address with hidden white space around it",
          { flag: "do_not_contact", around: "\uFEFF" },
        ],
        ["no email", { flag: "do_not_email" }],
        ["no contact", { flag: "do_not_contact" }],
        [
          "no contact, asked by another giver at the address",
          { linked: "do_not_contact" },
        ],
        ["this list left", { rows: [["unsubscribe", "news"]] }],
        ["another list left", { rows: [["unsubscribe", "events"]] }],
        ["every list left", { rows: [["unsubscribe", null]] }],
        ["a bounce", { rows: [["bounce", null]] }],
        ["a complaint about another list", { rows: [["spam", "events"]] }],
        [
          "a block by staff after leaving this list",
          {
            rows: [
              ["unsubscribe", "news"],
              ["manual", null],
            ],
          },
        ],
        [
          "no email and this list left",
          { flag: "do_not_email", rows: [["unsubscribe", "news"]] },
        ],
      ])(
        "follow the application's rule: %s",
        async (_name, { flag = null, linked, rows = [], around = "" }) => {
          const mark = randomUUID().slice(0, 8);
          const bare = `Restricted-${mark}@Example.test`;
          const email = `${around}${bare}${around}`;
          await giver(bare, flag);

          if (linked) {
            await linkLogin(
              email,
              await giver(`other-${mark}@example.test`, linked),
            );
          }

          const lists = {
            news: await group("News"),
            events: await group("Events"),
          };

          for (const [type, list] of rows) {
            await db.query(
              `INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, group_id)
               VALUES ($1, public.mail_suppression_key($2), $3, $4)`,
              [a.tenant, email, type, list && lists[list]],
            );
          }

          for (const [messageType, groupId] of [
            ["transactional", null],
            ["marketing", lists.news],
            ["marketing", null],
          ] as const) {
            const expected = await evaluateEmailConsentRecord({
              supabaseAdmin: client,
              tenantId: a.tenant,
              email,
              everyDonorAtAddress: true,
              messageType,
              suppressionGroupId: groupId,
            });

            await expect(
              restriction(email, messageType === "marketing", groupId),
            ).resolves.toStrictEqual(ruleSchema.parse(expected));
          }
        },
      );

      it("answers only for the organization of the transaction", async () => {
        await expect(
          rowOf("SELECT private.mail_restriction($1, $2, false, NULL)", [
            a.tenant,
            a.email,
          ]),
        ).rejects.toMatchObject({ code: "42501" });
      });
    });

    describe("taking the migration back", () => {
      const mailFunctions = async () =>
        readRows(
          (
            await db.query(
              `SELECT p.pronamespace::regnamespace || '.' || p.proname AS name, p.prosrc, p.proowner::regrole::text AS owner, p.proacl::text AS acl
                 FROM pg_catalog.pg_proc AS p
                WHERE p.oid IN (
                  'private.record_mail_communication()'::regprocedure,
                  'public.mail_delivery_sweep(integer,text,text)'::regprocedure)
                   OR p.proname ~ '^(mail_frozen|mail_open_frozen|frozen_mail|expire_frozen|purge_frozen|mail_restriction|mail_sender_refs)'
                ORDER BY 1`,
            )
          ).rows,
        );

      it("waits for live messages, then goes down and up again", async () => {
        const id = await opened(a);
        const ongoing = await opened(a);
        await claim(a, ongoing);
        await settle(a, ongoing, 1, "no_answer", "network_or_timeout");
        await db.query("BEGIN");

        try {
          const before = await mailFunctions();
          await db.query("SAVEPOINT calls");
          await expect(
            db.query(migrationBody(UNDO_RETRIES)),
          ).rejects.toMatchObject({
            code: "55000",
            message: "frozen_mail_calls_still_live",
          });
          await db.query("ROLLBACK TO SAVEPOINT calls");
          await db.query(
            "UPDATE public.email_send_logs SET status = 'unknown' WHERE status = 'submitting' AND purpose = $1",
            [PURPOSE],
          );

          for (const later of LATER_MIGRATIONS.toReversed()) {
            await db.query(
              migrationBody(`supabase/migrations/rollback_${later}`),
            );
          }

          await db.query(migrationBody(UNDO_RETRIES));
          await db.query("SAVEPOINT live");
          await expect(db.query(migrationBody(ROLLBACK))).rejects.toMatchObject(
            {
              code: "55000",
              message: "frozen_mail_still_live",
            },
          );
          await db.query("ROLLBACK TO SAVEPOINT live");

          await db.query(
            "UPDATE public.email_send_logs SET status = 'not_sent' WHERE status IN ('pending', 'submitting') AND purpose = $1",
            [PURPOSE],
          );
          await db.query(migrationBody(ROLLBACK));
          const down = await mailFunctions();

          expect(down.map(({ name }) => name)).toStrictEqual([
            "private.record_mail_communication",
            "public.mail_delivery_sweep",
          ]);
          expect(
            down.some(({ prosrc }) =>
              /frozen|newsletter/.test(readText(prosrc)),
            ),
          ).toBe(false);
          await expect(logOf(id)).resolves.toMatchObject({
            status: "not_sent",
          });

          await db.query(migrationBody(FORWARD));
          await db.query(migrationBody(RETRIES));

          for (const later of LATER_MIGRATIONS) {
            await db.query(migrationBody(`supabase/migrations/${later}`));
          }

          await expect(mailFunctions()).resolves.toStrictEqual(before);
        } finally {
          await db.query("ROLLBACK");
        }
      });
    });
  },
);
