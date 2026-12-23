import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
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
} from "vitest";

import { migrationBody } from "../issue-2674/harness";
import { leftovers, removeTenantsAndLogins } from "./money-proofs-lane-harness";
import {
  ADMIN_URL,
  giftReceipt,
  IN_MIGRATE_JOB,
  mailSide,
} from "./wp8b-3-p3-harness";
import type { MailSide } from "./wp8b-3-p3-harness";
import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

const FORWARD = "supabase/migrations/20270312030000_al556_delivery_facts.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270312030000_al556_delivery_facts.sql";

const DIGEST = "a".repeat(64);

const ALLOWED = {
  allowed: true,
  reason: null,
  suppression_type: null,
  flags: { donor_found: true, do_not_contact: false, do_not_email: false },
  suppressions: [],
  message_type: "transactional",
  rule_version: "2026-12-23",
};

const REFUSED = { ...ALLOWED, allowed: false, reason: "do_not_contact" };

const FACTS =
  "sent delayed delivered failed bounced suppressed complained unknown not_sent";

const REDUCER = `
queued     sent     delayed  delivered failed   bounced  suppressed delivered unknown not_sent
unknown    sent     delayed  delivered failed   bounced  suppressed delivered keep    not_sent
sent       keep     delayed  delivered failed   bounced  suppressed delivered keep    conflict
delayed    keep     keep     delivered failed   bounced  suppressed delivered keep    conflict
delivered  keep     keep     keep      conflict conflict conflict   keep      keep    conflict
failed     keep     keep     conflict  keep     conflict conflict   conflict  keep    conflict
bounced    keep     keep     conflict  conflict keep     conflict   conflict  keep    conflict
suppressed keep     keep     conflict  conflict conflict keep       conflict  keep    conflict
not_sent   conflict conflict conflict  conflict conflict conflict   conflict  keep    keep`;

const PROVIDER_FACTS = new Map([
  ["email.sent", "sent"],
  ["email.delivery_delayed", "delayed"],
  ["email.delivered", "delivered"],
  ["email.failed", "failed"],
  ["email.bounced", "bounced"],
  ["email.suppressed", "suppressed"],
  ["email.complained", "complained"],
]);

const NO_FACT = [
  "email.opened",
  "email.clicked",
  "email.scheduled",
  "email.something_new",
];

const UNTOUCHED = {
  complained_at: null,
  delivery_conflict: null,
  delivery_conflict_at: null,
};

const at = (second: number) => new Date(Date.UTC(2026, 11, 23, 10, 0, second));

type Conflict = { delivery_conflict: string; delivery_conflict_at: unknown };

const conflictWith = (fact: string): Conflict => ({
  delivery_conflict: fact,
  delivery_conflict_at: expect.any(Date),
});

const finalOf = (fact: string) => (fact === "complained" ? "delivered" : fact);

const isFinal = (fact: string) => fact !== "sent" && fact !== "delayed";

function outcomeOf(facts: string[]) {
  const finals = facts.filter(isFinal);
  const [first] = finals;

  if (first === undefined) {
    return {
      status: facts.includes("delayed") ? "delayed" : "sent",
      conflict: null,
    };
  }

  return {
    status: finalOf(first),
    conflict: finals.find((fact) => finalOf(fact) !== finalOf(first)) ?? null,
  };
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-556 later delivery facts reach the mail history",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let a: MailSide;
    let b: MailSide;

    beforeAll(() => db.connect());
    beforeEach(async () => {
      await db.query("BEGIN");
      a = await mailSide(db, "DeliveryA");
      b = await mailSide(db, "DeliveryB");
    });
    afterEach(() => db.query("ROLLBACK"));

    afterAll(() => db.end());

    async function call(sql: string, args: unknown[], on = db) {
      await on.query("SET LOCAL ROLE service_role");
      const { rows } = await on.query(`SELECT ${sql} AS result`, args);
      await on.query("RESET ROLE");

      return readRow(readRow(rows[0]).result);
    }

    async function open(
      side: MailSide,
      purpose = "correction_notice",
      change: Record<string, Json> = {},
    ) {
      const isReceipt = purpose === "receipt";
      const source = isReceipt ? side.gift : randomUUID();

      return readText(
        (
          await call("public.mail_delivery_open($1, $2)", [
            side.tenant,
            JSON.stringify({
              purpose,
              source_kind: isReceipt ? "staged_gift" : "operation_audit_event",
              source_id: source,
              staged_gift_id: isReceipt ? side.gift : null,
              recipient_kind: "donor",
              recipient_id: side.donor,
              submission_key: `${purpose}/${source}`,
              consent: ALLOWED,
              sender_ready: true,
              requested_at: new Date().toISOString(),
              request_digest: DIGEST,
              ...change,
            }),
          ])
        ).id,
      );
    }

    const claim = (
      side: MailSide,
      id: string,
      {
        consent = ALLOWED,
        digest = DIGEST,
        withhold = null,
      }: { consent?: Json; digest?: string; withhold?: string | null } = {},
    ) =>
      call("public.mail_delivery_claim($1, $2, $3, $4, NULL, $5)", [
        side.tenant,
        id,
        digest,
        JSON.stringify(consent),
        withhold,
      ]);

    const settle = (
      side: MailSide,
      id: string,
      outcome: string,
      { message, claimed }: { message?: string; claimed?: unknown } = {},
      on = db,
    ) =>
      call(
        "public.mail_delivery_settle($1, $2, $3, $4, NULL, NULL, $5)",
        [side.tenant, id, outcome, message ?? null, claimed ?? null],
        on,
      );

    async function submitted(
      side: MailSide,
      purpose?: string,
      change?: Record<string, Json>,
    ) {
      const id = await open(side, purpose, change);
      const { claimed_at: claimed } = await claim(side, id);
      expect(claimed).toBeTruthy();

      return { id, claimed, message: `msg_${randomUUID()}` };
    }

    async function accepted(
      side: MailSide,
      purpose?: string,
      change?: Record<string, Json>,
    ) {
      const mail = await submitted(side, purpose, change);
      await settle(side, mail.id, "sent", mail);

      return mail;
    }

    const apply = (
      type: string,
      message: string,
      { second = 0, event = randomUUID() } = {},
      on = db,
    ) =>
      call(
        "public.mail_delivery_apply_event($1)",
        [
          JSON.stringify({
            event_id: event,
            type,
            message_id: message,
            occurred_at: at(second).toISOString(),
            recipients: [],
          }),
        ],
        on,
      );

    async function history(side: MailSide, id?: string) {
      return readRows(
        (
          await db.query(
            `SELECT * FROM public.communication_events
              WHERE tenant_id = $1 AND ($2::uuid IS NULL OR email_send_log_id = $2)
              ORDER BY created_at, id`,
            [side.tenant, id ?? null],
          )
        ).rows,
      );
    }

    async function delivery(side: MailSide, id: string) {
      const rows = await history(side, id);
      expect(rows).toHaveLength(1);
      const row = readRow(rows[0]);

      return {
        status: row.status,
        complained_at: row.complained_at,
        delivery_conflict: row.delivery_conflict,
        delivery_conflict_at: row.delivery_conflict_at,
      };
    }

    async function recordStatus(id: string) {
      const { rows } = await db.query(
        "SELECT status FROM public.email_send_logs WHERE id = $1",
        [id],
      );

      return readRow(rows[0]).status;
    }

    async function evidence(message: string) {
      const { rows } = await db.query(
        `SELECT event_type FROM public.email_events
          WHERE resend_message_id = $1 ORDER BY occurred_at, event_type`,
        [message],
      );

      return readRows(rows).map((row) => row.event_type);
    }

    it("answers every status and fact as the reducer table and its two added outcomes do", async () => {
      const facts = FACTS.split(" ");

      const expected = REDUCER.trim()
        .split("\n")
        .flatMap((line) => {
          const [status, ...answers] = line.split(/\s+/);
          expect(answers).toHaveLength(facts.length);

          return answers.map((answer, i) => ({
            status,
            fact: facts[i],
            answer,
          }));
        });

      const { rows } = await db.query(
        `SELECT p.status, p.fact, private.communication_delivery_step(p.status, p.fact) AS answer
           FROM ROWS FROM (jsonb_to_recordset($1) AS (status text, fact text))
                  WITH ORDINALITY AS p(status, fact, position)
          ORDER BY p.position`,
        [JSON.stringify(expected)],
      );

      expect(expected).toHaveLength(81);
      expect(rows).toEqual(expected);
    });

    it("keeps both facts of every pair of provider events, in either order", async () => {
      for (const [first, one] of PROVIDER_FACTS) {
        for (const [second, two] of PROVIDER_FACTS) {
          const { id, message } = await accepted(a);
          await apply(first, message, { second: 1 });
          await apply(second, message, { second: 2 });

          const { status, conflict } = outcomeOf([one, two]);
          const reported = [one, two].indexOf("complained") + 1;

          await expect(
            delivery(a, id),
            `${first}, then ${second}`,
          ).resolves.toEqual({
            status,
            complained_at: reported > 0 ? at(reported) : null,
            ...(conflict === null
              ? { delivery_conflict: null, delivery_conflict_at: null }
              : conflictWith(conflict)),
          });
        }
      }
    });

    it("moves from sent to delayed to delivered and leaves other mail alone", async () => {
      const mail = await accepted(a);
      const same = await accepted(a);
      const other = await accepted(b);
      const rest = [await history(a, same.id), await history(b)];
      const [before] = await history(a, mail.id);
      expect(before).toMatchObject({ status: "sent" });

      await apply("email.delivery_delayed", mail.message);
      await expect(delivery(a, mail.id)).resolves.toEqual({
        ...UNTOUCHED,
        status: "delayed",
      });
      await apply("email.delivered", mail.message);
      await expect(history(a, mail.id)).resolves.toEqual([
        { ...before, status: "delivered" },
      ]);

      await expect(
        Promise.all([history(a, same.id), history(b, other.id)]),
      ).resolves.toEqual(rest);
    });

    it("opens one case that later facts and repeats do not change", async () => {
      const { id, message } = await accepted(a);
      const bounced = { second: 1, event: randomUUID() };
      await apply("email.bounced", message, bounced);
      await apply("email.delivered", message, { second: 2 });
      const opened = await history(a, id);
      expect(opened).toEqual([
        expect.objectContaining({
          status: "bounced",
          ...conflictWith("delivered"),
        }),
      ]);

      await expect(
        apply("email.bounced", message, bounced),
      ).resolves.toMatchObject({ duplicate: true });
      await apply("email.delivered", message, { second: 3 });
      await apply("email.failed", message, { second: 4 });
      await apply("email.sent", message, { second: 5 });

      await expect(history(a, id)).resolves.toEqual(opened);
      await expect(evidence(message)).resolves.toEqual([
        "email.bounced",
        "email.delivered",
        "email.delivered",
        "email.failed",
        "email.sent",
      ]);
    });

    it("changes nothing when the same event comes twice", async () => {
      const { id, message } = await accepted(a);
      const once = { event: randomUUID() };
      await apply("email.complained", message, once);
      const before = await history(a, id);

      await expect(
        apply("email.complained", message, once),
      ).resolves.toMatchObject({ attached: true, duplicate: true });
      await expect(history(a, id)).resolves.toEqual(before);
      await expect(evidence(message)).resolves.toHaveLength(1);
    });

    it.each([
      [1, 2],
      [2, 1],
    ])(
      "keeps the provider's time of the complaint that Core received first (second %i, then %i)",
      async (first, next) => {
        const { id, message } = await accepted(a);
        await apply("email.complained", message, { second: first });
        await apply("email.complained", message, { second: next });

        await expect(delivery(a, id)).resolves.toEqual({
          ...UNTOUCHED,
          status: "delivered",
          complained_at: at(first),
        });
      },
    );

    it("changes no history row of a mail that has more than one", async () => {
      const mail = await submitted(a);
      await db.query(
        `INSERT INTO public.communication_events
           (tenant_id, recipient_kind, recipient_party_id, direction, channel, kind, status,
            email_send_log_id, visibility, retention_class, actor_kind, idempotency_key, occurred_at)
         SELECT tenant_id, recipient_kind, recipient_party_id, direction, channel, kind, status,
                email_send_log_id, visibility, retention_class, actor_kind,
                idempotency_key || '/second', occurred_at
           FROM public.communication_events WHERE email_send_log_id = $1`,
        [mail.id],
      );
      const before = await history(a, mail.id);
      expect(before).toHaveLength(2);

      await settle(a, mail.id, "sent", mail);
      await expect(history(a, mail.id)).resolves.toEqual(before);
      await apply("email.complained", mail.message);

      await expect(history(a, mail.id)).resolves.toEqual(before);
      await expect(evidence(mail.message)).resolves.toEqual([
        "email.complained",
      ]);
    });

    it.each(["complained_at", "delivery_conflict", "delivery_conflict_at"])(
      "refuses to change %s once it is recorded",
      async (column) => {
        const { id, message } = await accepted(a);
        await apply("email.bounced", message);
        await apply("email.complained", message);

        await expect(
          db.query(
            `UPDATE public.communication_events SET ${column} = NULL WHERE email_send_log_id = $1`,
            [id],
          ),
        ).rejects.toMatchObject({ message: "posted_fact_immutable" });
      },
    );

    it.each(NO_FACT)("records %s without moving the status", async (type) => {
      const { id, message } = await accepted(a);
      const before = await history(a, id);
      await apply(type, message, { second: 1 });
      await expect(history(a, id)).resolves.toEqual(before);

      await apply("email.delivered", message, { second: 2 });
      const delivered = await history(a, id);
      await apply(type, message, { second: 3 });

      await expect(history(a, id)).resolves.toEqual(delivered);
      await expect(delivery(a, id)).resolves.toEqual({
        ...UNTOUCHED,
        status: "delivered",
      });
      await expect(evidence(message)).resolves.toEqual([
        type,
        "email.delivered",
        type,
      ]);
    });

    it("lets a receipt and its history differ after failed and then delivered", async () => {
      const { id, message } = await accepted(a, "receipt");
      await apply("email.failed", message, { second: 1 });
      await expect(recordStatus(id)).resolves.toBe("failed");
      await apply("email.delivered", message, { second: 2 });

      await expect(recordStatus(id)).resolves.toBe("sent");
      await expect(giftReceipt(db, a.gift)).resolves.toMatchObject({
        receipt_status: "sent",
      });
      await expect(delivery(a, id)).resolves.toEqual({
        ...UNTOUCHED,
        status: "failed",
        ...conflictWith("delivered"),
      });
    });

    it("does not read an opened mail as sent again after it failed", async () => {
      const { id, message } = await accepted(a, "receipt");
      await apply("email.failed", message, { second: 1 });
      const before = await history(a, id);
      await apply("email.opened", message, { second: 2 });

      await expect(recordStatus(id)).resolves.toBe("sent");
      await expect(history(a, id)).resolves.toEqual(before);
    });

    it.each<[string, string, Parameters<typeof claim>[2]]>([
      ["suppressed", "a refused consent", { consent: REFUSED }],
      ["not_sent", "a refunded gift", { withhold: "gift_refunded" }],
      ["unknown", "a changed request", { digest: "b".repeat(64) }],
    ])("reads %s after a claim stopped by %s", async (status, _why, change) => {
      const id = await open(a);
      await expect(claim(a, id, change)).resolves.toMatchObject({ status });

      await expect(delivery(a, id)).resolves.toEqual({ ...UNTOUCHED, status });
    });

    it.each(["sent", "failed", "unknown"])(
      "reads %s when the call ends that way",
      async (outcome) => {
        const mail = await submitted(a);
        await expect(delivery(a, mail.id)).resolves.toEqual({
          ...UNTOUCHED,
          status: "queued",
        });
        await settle(a, mail.id, outcome, mail);

        await expect(recordStatus(mail.id)).resolves.toBe(outcome);
        await expect(delivery(a, mail.id)).resolves.toEqual({
          ...UNTOUCHED,
          status: outcome,
        });
      },
    );

    it("stays queued while the answer is uncertain or the record is pending again", async () => {
      const first = await submitted(a, "receipt");
      await settle(a, first.id, "uncertain", first);
      await expect(recordStatus(first.id)).resolves.toBe("submitting");
      await expect(delivery(a, first.id)).resolves.toMatchObject({
        status: "queued",
      });

      await settle(a, first.id, "preflight_failed", first);
      await expect(recordStatus(first.id)).resolves.toBe("pending");
      await expect(delivery(a, first.id)).resolves.toMatchObject({
        status: "queued",
      });

      await claim(a, first.id);
      await settle(a, first.id, "sent", { message: first.message });
      await expect(delivery(a, first.id)).resolves.toEqual({
        ...UNTOUCHED,
        status: "sent",
      });
    });

    it("lets a late answer and its events settle a mail that the sweep called unknown", async () => {
      const mail = await submitted(a);
      await db.query(
        "UPDATE public.email_send_logs SET requested_at = now() - interval '24 hours' WHERE id = $1",
        [mail.id],
      );
      await call(
        "public.mail_delivery_sweep(25, 'receipt', 'staged_gift')",
        [],
      );
      await expect(delivery(a, mail.id)).resolves.toEqual({
        ...UNTOUCHED,
        status: "unknown",
      });

      await settle(a, mail.id, "sent", { message: mail.message });
      await expect(delivery(a, mail.id)).resolves.toMatchObject({
        status: "sent",
      });
      await apply("email.delivered", mail.message);
      await expect(delivery(a, mail.id)).resolves.toEqual({
        ...UNTOUCHED,
        status: "delivered",
      });
    });

    it("opens a case when the provider reports a mail that Core did not send", async () => {
      const id = await open(a);
      await claim(a, id, { withhold: "gift_refunded" });
      const message = `msg_${randomUUID()}`;
      await db.query(
        "UPDATE public.email_send_logs SET resend_message_id = $2 WHERE id = $1",
        [id, message],
      );
      await apply("email.sent", message);

      await expect(delivery(a, id)).resolves.toEqual({
        ...UNTOUCHED,
        status: "not_sent",
        ...conflictWith("sent"),
      });
    });

    it.each(["a test send", "a mail older than the history"])(
      "keeps the evidence and writes no history for %s",
      async (which) => {
        const isTest = which === "a test send";

        const { id, message } = await accepted(
          a,
          isTest ? "test_send" : undefined,
          isTest
            ? {
                source_kind: "test_request",
                recipient_kind: "typed",
              }
            : {},
        );

        if (!isTest) {
          await db.query(
            "DELETE FROM public.communication_events WHERE email_send_log_id = $1",
            [id],
          );
        }

        for (const type of ["email.delivered", "email.bounced"]) {
          await expect(apply(type, message)).resolves.toMatchObject({
            attached: true,
            held: false,
            duplicate: false,
          });
        }

        await expect(evidence(message)).resolves.toHaveLength(2);
        await expect(history(a)).resolves.toEqual([]);
      },
    );

    it("holds an event that comes before the provider's answer, and applies it when it comes again", async () => {
      const mail = await submitted(a);
      const event = { event: randomUUID() };
      await expect(
        apply("email.delivered", mail.message, event),
      ).resolves.toMatchObject({ held: true, cause: "no_record" });

      await settle(a, mail.id, "sent", mail);
      await expect(delivery(a, mail.id)).resolves.toMatchObject({
        status: "sent",
      });

      await expect(
        apply("email.delivered", mail.message, event),
      ).resolves.toMatchObject({ attached: true, duplicate: false });
      await expect(delivery(a, mail.id)).resolves.toMatchObject({
        status: "delivered",
      });
    });

    it("records no event when the history refuses it", async () => {
      const { id, message } = await accepted(a);
      const before = await history(a, id);
      await db.query(
        "ALTER TABLE public.communication_events ADD CONSTRAINT forced_failure CHECK (false) NOT VALID",
      );
      await db.query("SAVEPOINT refused");
      await expect(apply("email.delivered", message)).rejects.toMatchObject({
        constraint: "forced_failure",
      });
      await db.query("ROLLBACK TO SAVEPOINT refused");

      await expect(evidence(message)).resolves.toEqual([]);
      await expect(history(a, id)).resolves.toEqual(before);
    });

    it("keeps the recorded facts through a rollback and works after it is applied again", async () => {
      const { id, message } = await accepted(a);
      await apply("email.bounced", message);
      await apply("email.complained", message);
      const before = await history(a);

      await db.query(migrationBody(ROLLBACK));
      const later = await accepted(a);
      await apply("email.delivered", later.message);
      const failed = await accepted(a, "receipt");
      await apply("email.failed", failed.message, { second: 1 });
      await expect(history(a, id)).resolves.toEqual(before);
      await expect(delivery(a, later.id)).resolves.toMatchObject({
        status: "queued",
      });

      await db.query(migrationBody(FORWARD));
      await expect(history(a, id)).resolves.toEqual(before);
      await apply("email.bounced", later.message);
      await expect(delivery(a, later.id)).resolves.toEqual({
        ...UNTOUCHED,
        status: "bounced",
      });

      await apply("email.opened", failed.message, { second: 2 });
      await expect(recordStatus(failed.id)).resolves.toBe("sent");
      await expect(delivery(a, failed.id)).resolves.toEqual({
        ...UNTOUCHED,
        status: "queued",
      });
    });

    it("lets no request role call the rule or its trigger function", async () => {
      const { rows } = await db.query(
        `SELECT p.proname, r.rolname
           FROM pg_proc p CROSS JOIN pg_roles r
          WHERE p.pronamespace = 'private'::regnamespace
            AND p.proname IN ('communication_delivery_step', 'advance_mail_communication')
            AND r.rolname IN ('anon', 'authenticated', 'service_role', 'tenant_guard')
            AND NOT has_function_privilege(r.oid, p.oid, 'EXECUTE')`,
      );

      expect(rows).toHaveLength(8);
    });

    describe("with two connections", () => {
      const other = new Client({ connectionString: ADMIN_URL });

      beforeAll(() => other.connect());

      afterAll(() => other.end());

      async function committed(work: () => Promise<void>) {
        const made = { tenants: [a.tenant, b.tenant], users: [] };
        await db.query("COMMIT");

        try {
          await work();
        } finally {
          await other.query("ROLLBACK");
          await db.query("ROLLBACK");
          await removeTenantsAndLogins(db, made);
        }

        await expect(leftovers(db, made)).resolves.toEqual({});
      }

      async function pidOf(on: Client) {
        const { rows } = await on.query("SELECT pg_backend_pid() AS pid");

        return readRow(rows[0]).pid;
      }

      const waits = (pid: unknown) =>
        expect
          .poll(async () => {
            const { rows } = await db.query(
              "SELECT cardinality(pg_blocking_pids($1)) AS blockers",
              [pid],
            );

            return readRow(rows[0]).blockers;
          })
          .toBe(1);

      it("keeps both facts when two events for one mail come at the same moment", async () => {
        const { id, message } = await accepted(a);
        await committed(async () => {
          const pid = await pidOf(other);
          await db.query("BEGIN");
          await other.query("BEGIN");
          await apply("email.delivered", message);
          const second = apply("email.bounced", message, {}, other);
          await waits(pid);
          await db.query("COMMIT");
          await second;
          await other.query("COMMIT");

          await expect(delivery(a, id)).resolves.toEqual({
            ...UNTOUCHED,
            status: "delivered",
            ...conflictWith("bounced"),
          });
        });
      });

      it("holds an event during the settle and applies its next delivery", async () => {
        const mail = await submitted(a);
        const event = { event: randomUUID() };
        await committed(async () => {
          await db.query("BEGIN");
          await other.query("BEGIN");
          await settle(a, mail.id, "sent", mail);
          await expect(
            apply("email.delivered", mail.message, event, other),
          ).resolves.toMatchObject({ held: true });
          await other.query("COMMIT");
          await db.query("COMMIT");
          await expect(delivery(a, mail.id)).resolves.toMatchObject({
            status: "sent",
          });

          await other.query("BEGIN");
          await expect(
            apply("email.delivered", mail.message, event, other),
          ).resolves.toMatchObject({ attached: true, duplicate: false });
          await other.query("COMMIT");
          await expect(delivery(a, mail.id)).resolves.toMatchObject({
            status: "delivered",
          });

          const { rows } = await db.query(
            "SELECT id FROM private.mail_event_holds WHERE provider_event_id = $1",
            [event.event],
          );

          expect(rows).toEqual([]);
        });
      });
    });

    it("never adds a history row", async () => {
      const { message } = await accepted(a, "receipt");
      const row = readRowId((await history(a))[0]);

      for (const type of [...PROVIDER_FACTS.keys(), ...NO_FACT]) {
        await apply(type, message);
      }

      await expect(history(a)).resolves.toEqual([
        expect.objectContaining({ id: row }),
      ]);
    });
  },
);
