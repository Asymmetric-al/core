import { randomUUID } from "node:crypto";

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
import { z } from "zod";

import { migrationBody } from "../issue-2674/harness";
import { postingKit } from "./donor-giving-posting-harness";
import { readRow, readRowId, readText } from "./postgres-result";
import { givingKit } from "./staff-report-kit";
import {
  ADMIN_URL,
  asCaller,
  attempt,
  endClean,
  explainPlan,
  IN_MIGRATE_JOB,
  role,
  seedTwoTenants,
  staff,
  uniqueEmail,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";

import type { Json } from "@asym/database/types";

const FORWARD =
  "supabase/migrations/20270357364630_al561_staff_person_communications.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270357364630_al561_staff_person_communications.sql";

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

const refusedFor = (reason: string) => ({ ...ALLOWED, allowed: false, reason });

const stoppedFor = (reason: string | null) => ({
  ...refusedFor("x"),
  reason,
  snapshot_version: 1,
});

const line = z.strictObject({
  kind: z.string(),
  channel: z.string(),
  occurred_at: z.date(),
  outcome: z.string(),
  stop_reason: z.string().nullable(),
  complained: z.boolean(),
});

const SHOWN_KINDS = [
  "receipt",
  "updated_receipt",
  "correction_notice",
  "account_access",
];

const KINDS_WITHOUT_A_TITLE = [
  "support_message",
  "statement",
  "crm_alert",
  "acknowledgment",
  "notification",
  "receipt_void",
  "statement_supersede",
];

const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

type Giver = Side & { donor: string; email: string };

type Plan = ReturnType<typeof explainPlan>;

const nodes = (plan: Plan): Plan[] => [
  plan,
  ...(plan.Plans ?? []).flatMap(nodes),
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-561 the messages staff see on a person's record",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let a: Giver;
    let b: Giver;
    let finance: Staff;
    let administrator: Staff;
    let fundraiser: Staff;

    const kit = givingKit(db);
    const posting = postingKit(db);

    async function giver(side: Side): Promise<Giver> {
      const donor = await kit.donor(side, { name: "Ada Giver" });
      const email = uniqueEmail();
      await db.query("UPDATE public.donors SET email = $2 WHERE id = $1", [
        donor,
        email,
      ]);

      return { ...side, donor, email };
    }

    beforeAll(() => db.connect());

    beforeEach(async () => {
      await db.query("BEGIN");
      const { A, B } = await seedTwoTenants(db);
      a = await giver(A);
      b = await giver(B);
      finance = await staff(db, a, "finance");
      administrator = await staff(db, a, "admin");
      fundraiser = await staff(db, a, "development");
    });

    afterEach(() => db.query("ROLLBACK"));

    afterAll(() => endClean(db));

    async function stagedGift(
      side: Giver,
      { anonymous = false, donation = true } = {},
    ) {
      await role(db, null);
      await db.query("SET LOCAL session_replication_role = replica");

      const { rows } = await db.query(
        `WITH intake AS (
           INSERT INTO public.donations
             (tenant_id, donor_id, legal_entity_id, payment_account_binding_id, provider_account_ref,
              livemode, amount, currency, intake_format, is_anonymous, status, gift_date)
           SELECT $1, $2, $3, $4, $5, false, 2500, 'usd', 'line_based', $6, 'completed', current_date
            WHERE $7
           RETURNING id
         )
         INSERT INTO public.staged_gifts
           (tenant_id, donor_id, donation_id, legal_entity_id, amount, currency, intake_format, status)
         VALUES ($1, $2, coalesce((SELECT id FROM intake), gen_random_uuid()), $3, 2500, 'usd', 'line_based', 'needs_review')
         RETURNING id`,
        [
          side.tenant,
          side.donor,
          side.entity,
          side.binding,
          side.account,
          anonymous,
          donation,
        ],
      );

      await db.query("SET LOCAL session_replication_role = origin");

      return readRowId(rows[0]);
    }

    const ask = (who: Staff, donor: string, limit: number | null = 50) =>
      asCaller(
        db,
        who,
        "SELECT * FROM public.staff_person_communications($1, $2)",
        [donor, limit],
      );

    async function read(who: Staff, donor = a.donor, limit = 50) {
      const answer = await ask(who, donor, limit);
      expect(answer.ok, answer.message).toBe(true);

      return z.array(line).parse(answer.rows);
    }

    const summary = async (who: Staff, donor = a.donor) =>
      (await read(who, donor)).map((row) =>
        [
          row.kind,
          row.outcome,
          row.stop_reason,
          row.complained ? "complained" : null,
        ]
          .filter(Boolean)
          .join(" "),
      );

    async function call(sql: string, args: unknown[]) {
      await role(db, "service_role");
      const { rows } = await db.query(`SELECT ${sql} AS result`, args);
      await role(db, null);

      return readRow(readRow(rows[0]).result);
    }

    async function open(
      side: Giver,
      purpose: string,
      minutes: number,
      change: Record<string, Json> = {},
      anonymous = false,
      gift?: string,
    ) {
      const isReceipt = purpose === "receipt";

      const source = isReceipt
        ? (gift ?? (await stagedGift(side, { anonymous })))
        : randomUUID();

      const { id } = await call("public.mail_delivery_open($1, $2)", [
        side.tenant,
        JSON.stringify({
          purpose,
          source_kind: isReceipt ? "staged_gift" : "operation_audit_event",
          source_id: source,
          staged_gift_id: isReceipt ? source : null,
          recipient_kind: "donor",
          recipient_id: side.donor,
          submission_key: `${purpose}/${source}`,
          consent: ALLOWED,
          sender_ready: true,
          requested_at: minutesAgo(minutes),
          request_digest: DIGEST,
          ...change,
        }),
      ]);

      return readText(id);
    }

    async function sent(
      side: Giver,
      purpose: string,
      minutes: number,
      facts: string[],
      change?: Record<string, Json>,
      anonymous?: boolean,
    ) {
      const mail = await open(side, purpose, minutes, change, anonymous);
      const message = `msg_${randomUUID()}`;

      const { claimed_at: claimed } = await call(
        "public.mail_delivery_claim($1, $2, $3, $4)",
        [side.tenant, mail, DIGEST, JSON.stringify(ALLOWED)],
      );

      await call(
        "public.mail_delivery_settle($1, $2, 'sent', $3, NULL, NULL, $4)",
        [side.tenant, mail, message, claimed],
      );

      for (const type of facts) {
        await call("public.mail_delivery_apply_event($1)", [
          JSON.stringify({
            event_id: randomUUID(),
            type,
            message_id: message,
            occurred_at: new Date().toISOString(),
            recipients: [],
          }),
        ]);
      }
    }

    async function partyOf(donor: string) {
      const { rows } = await db.query(
        "SELECT party_id FROM public.donors WHERE id = $1",
        [donor],
      );

      return readText(readRow(rows[0]).party_id);
    }

    async function linkedLogin(side: Giver) {
      const who = await staff(db, side, "finance");
      await db.query(
        "INSERT INTO public.profiles (id, user_id, email) VALUES ($1, $1, $2) ON CONFLICT (id) DO NOTHING",
        [who.user, side.email],
      );
      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         VALUES ($1, $2, $3, 'account_claim')`,
        [side.tenant, who.user, await partyOf(side.donor)],
      );

      return who.user;
    }

    async function record(
      values: {
        kind?: string;
        status?: string;
        conflict?: string | null;
        snapshot?: Json;
        minutes?: number;
        gift?: string | null;
      } = {},
    ) {
      const kind = values.kind ?? "account_access";
      await role(db, null);

      const { rows } = await db.query(
        `INSERT INTO public.communication_events
           (tenant_id, recipient_kind, recipient_party_id, direction, channel, kind, status, occurred_at,
            consent_snapshot, delivery_conflict, delivery_conflict_at, retention_class, actor_kind,
            idempotency_key)
         VALUES ($1, 'party', $2, 'outbound', 'email', $3, $4, $5, $6, $7::text,
                 CASE WHEN $7::text IS NOT NULL THEN now() END,
                 CASE WHEN $3 IN ('acknowledgment', 'notification') THEN 'operational' ELSE 'official' END,
                 'system', gen_random_uuid()::text)
         RETURNING id`,
        [
          a.tenant,
          await partyOf(a.donor),
          kind,
          values.status ?? "delivered",
          minutesAgo(values.minutes ?? 1),
          values.snapshot === undefined
            ? null
            : JSON.stringify(values.snapshot),
          values.conflict ?? null,
        ],
      );

      const event = readRowId(rows[0]);

      if (values.gift) {
        await db.query(
          `INSERT INTO public.communication_event_relations (tenant_id, event_id, related_type, related_id)
           VALUES ($1, $2, 'gift', $3)`,
          [a.tenant, event, values.gift],
        );
      }
    }

    async function everyCase({ anonymous = false } = {}) {
      const user = await linkedLogin(a);

      const login = {
        source_kind: "auth_request",
        recipient_kind: "login",
        recipient_id: user,
      };

      await sent(a, "receipt", 9, ["email.delivered"], {}, anonymous);
      await sent(a, "receipt", 8, ["email.bounced"]);
      await open(a, "receipt", 7, { consent: refusedFor("do_not_email") });
      await sent(a, "receipt", 6, ["email.suppressed"]);
      await sent(a, "receipt", 5, ["email.delivered", "email.bounced"]);
      await sent(a, "receipt", 4, ["email.delivered", "email.complained"]);
      await sent(a, "correction_notice", 3, []);
      await sent(a, "auth_recovery", 2, ["email.delivered"], login);
      await open(a, "operator_notification", 1, {
        source_kind: "operator_notification",
        recipient_kind: "profile",
        recipient_id: user,
      });
    }

    const ALL_EIGHT = [
      "account_access delivered",
      "correction_notice sent",
      "receipt delivered complained",
      "receipt conflict",
      "receipt stopped_by_mail_service",
      "receipt stopped_by_core do_not_email",
      "receipt bounced",
      "receipt delivered",
    ];

    it("shows what became of each mail, newest first, and no staff alert", async () => {
      await everyCase();

      await expect(summary(finance)).resolves.toEqual(ALL_EIGHT);
      await expect(summary(fundraiser)).resolves.toEqual(ALL_EIGHT);

      const { rows } = await db.query(
        "SELECT count(*)::int AS stored FROM public.communication_events WHERE tenant_id = $1 AND kind = 'crm_alert'",
        [a.tenant],
      );

      expect(rows).toEqual([{ stored: 1 }]);
    });

    it("leaves out what would name an anonymous giver, except for finance and administrators", async () => {
      await everyCase({ anonymous: true });

      await expect(summary(finance)).resolves.toEqual(ALL_EIGHT);
      await expect(summary(administrator)).resolves.toEqual(ALL_EIGHT);
      await expect(summary(fundraiser)).resolves.toEqual(
        ALL_EIGHT.filter(
          (text, index) =>
            !text.startsWith("correction_notice") &&
            index !== ALL_EIGHT.length - 1,
        ),
      );
    });

    it.each(["receipt", "updated_receipt"])(
      "leaves out a %s whose gift can't be found",
      async (kind) => {
        await record({ kind, gift: await stagedGift(a), status: "sent" });
        await record({ kind, gift: await stagedGift(a, { donation: false }) });
        await record({ kind, gift: randomUUID() });
        await record({ kind });

        await expect(summary(fundraiser)).resolves.toEqual([`${kind} sent`]);
        await expect(read(finance)).resolves.toHaveLength(4);
      },
    );

    it("leaves out a correction notice when an imported gift is anonymous", async () => {
      await record({ kind: "correction_notice" });
      await expect(read(fundraiser)).resolves.toHaveLength(1);

      await kit.gift(a, a.donor, "2026-02-01", [{ cents: 5000 }], {
        anonymous: true,
        imported: true,
      });

      await expect(read(fundraiser)).resolves.toEqual([]);
      await expect(read(finance)).resolves.toHaveLength(1);
    });

    it.each([false, true])(
      "follows a correction of a posted gift that was given with anonymous %s",
      async (given) => {
        const { A, admin } = await posting.world();
        const person = await posting.giver(A);
        a = { ...A, donor: person.id, email: person.email };
        finance = await staff(db, a, "finance");
        fundraiser = await staff(db, a, "development");
        await posting.directCorrections(admin);

        const stage = await posting.stage(A, admin, {
          giver: person,
          anonymous: given,
        });

        await open(a, "receipt", 2, {}, given, stage.stageId);
        await record({ kind: "correction_notice", status: "sent" });
        const { posted_gift_id: gift } = await posting.approve(stage);

        const both = ["correction_notice sent", "receipt queued"];

        const expectShown = async (anonymous: boolean) => {
          await expect(summary(finance)).resolves.toEqual(both);
          await expect(summary(fundraiser)).resolves.toEqual(
            anonymous ? [] : both,
          );
        };

        await expectShown(given);

        for (const anonymous of [!given, given]) {
          await posting.correct(admin, gift, "anonymity_correction", {
            anonymous,
          });
          await expectShown(anonymous);
        }
      },
    );

    it("follows a correction of an imported gift", async () => {
      await record({ kind: "correction_notice" });

      const gift = await kit.gift(a, a.donor, "2026-02-01", [{ cents: 5000 }], {
        imported: true,
      });

      await expect(read(fundraiser)).resolves.toHaveLength(1);

      for (const anonymous of [true, false]) {
        await kit.succeed(a, finance, gift, "anonymity_correction", {
          anonymous,
        });
        await expect(read(fundraiser)).resolves.toHaveLength(anonymous ? 0 : 1);
        await expect(read(finance)).resolves.toHaveLength(1);
      }
    });

    it("applies the limit after leaving lines out", async () => {
      const hidden = await stagedGift(a, { anonymous: true });
      const known = await stagedGift(a);
      await record({ kind: "receipt", gift: hidden, minutes: 1 });
      await record({ kind: "receipt", gift: known, minutes: 2 });

      await expect(read(fundraiser, a.donor, 1)).resolves.toHaveLength(1);
    });

    it.each([
      ["delivered", "bounced", stoppedFor("do_not_email"), "conflict", null],
      [
        "suppressed",
        null,
        stoppedFor("do_not_contact"),
        "stopped_by_core",
        "do_not_contact",
      ],
      [
        "suppressed",
        null,
        stoppedFor("do_not_email"),
        "stopped_by_core",
        "do_not_email",
      ],
      [
        "suppressed",
        null,
        stoppedFor("suppressed"),
        "stopped_by_core",
        "suppressed",
      ],
      ["suppressed", null, stoppedFor("something"), "stopped_by_core", null],
      ["suppressed", null, stoppedFor(null), "stopped_by_core", null],
      [
        "suppressed",
        null,
        { ...stoppedFor("do_not_email"), snapshot_version: 2 },
        "stopped_by_core",
        null,
      ],
      [
        "suppressed",
        null,
        { ...ALLOWED, snapshot_version: 1 },
        "stopped_by_mail_service",
        null,
      ],
      ["suppressed", null, undefined, "stopped", null],
      ["suppressed", null, { snapshot_version: 1 }, "stopped", null],
      ["queued", null, undefined, "queued", null],
      ["sent", null, undefined, "sent", null],
      ["delayed", null, undefined, "delayed", null],
      ["delivered", null, undefined, "delivered", null],
      ["bounced", null, undefined, "bounced", null],
      ["failed", null, undefined, "failed", null],
      ["not_sent", null, undefined, "not_sent", null],
      ["unknown", null, undefined, "unknown", null],
    ])(
      "words status %s with conflict %s and snapshot %j as %s, reason %s",
      async (status, conflict, snapshot, outcome, reason) => {
        await record({ kind: "correction_notice", status, conflict, snapshot });

        await expect(read(finance)).resolves.toEqual([
          expect.objectContaining({ outcome, stop_reason: reason }),
        ]);
      },
    );

    it("never gives a reason for account mail", async () => {
      await record({
        status: "suppressed",
        snapshot: stoppedFor("suppressed"),
      });

      await expect(summary(finance)).resolves.toEqual([
        "account_access stopped_by_core",
      ]);
    });

    it("shows a kind only once it has a title", async () => {
      const { rows } = await db.query(
        `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
          WHERE conname = 'communication_events_kind_check'`,
      );

      const stored = [
        ...readText(readRow(rows[0]).definition).matchAll(/'([a-z_]+)'::text/g),
      ].map((match) => match[1]);

      expect(new Set(stored)).toEqual(
        new Set([...SHOWN_KINDS, ...KINDS_WITHOUT_A_TITLE]),
      );

      for (const kind of stored) {
        await record({ kind });
      }

      expect((await read(finance)).map((row) => row.kind).toSorted()).toEqual(
        SHOWN_KINDS.toSorted(),
      );
    });

    it("answers for another organization's person as for one who does not exist", async () => {
      await sent(b, "correction_notice", 1, []);
      const colleague = await staff(db, b, "finance");

      await expect(summary(colleague, b.donor)).resolves.toEqual([
        "correction_notice sent",
      ]);
      await expect(read(finance, b.donor)).resolves.toEqual([]);
      await expect(read(finance, randomUUID())).resolves.toEqual([]);
    });

    it("does not match a login to a person by address", async () => {
      const { user } = await staff(db, a, "finance");
      await db.query("UPDATE auth.users SET email = $2 WHERE id = $1", [
        user,
        a.email,
      ]);
      await sent(a, "auth_recovery", 1, [], {
        source_kind: "auth_request",
        recipient_kind: "login",
        recipient_id: user,
      });

      const { rows } = await db.query(
        "SELECT recipient_kind FROM public.communication_events WHERE tenant_id = $1",
        [a.tenant],
      );

      expect(rows).toEqual([{ recipient_kind: "login" }]);
      await expect(read(finance)).resolves.toEqual([]);
    });

    it("returns no id, address or stored snapshot", async () => {
      await everyCase();
      const text = JSON.stringify(await read(finance));

      expect(text).toContain("do_not_email");
      expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
      expect(text).not.toContain("@");
      expect(text).not.toMatch(
        /snapshot|allowed|flags|rule_version|message_type|auth_recovery/,
      );
    });

    it("refuses staff without CRM access, donors, workers and visitors", async () => {
      const without = async (who: Staff, change: string) => {
        await role(db, null);
        await db.query(`UPDATE authz.memberships SET ${change} WHERE id = $1`, [
          who.assignment,
        ]);

        return (await ask(who, a.donor)).code;
      };

      await expect(without(fundraiser, "is_active = false")).resolves.toBe(
        "42501",
      );
      await expect(
        without(finance, "role = 'donor', staff_role = NULL"),
      ).resolves.toBe("42501");
      await expect(
        without(
          administrator,
          "role = 'missionary', staff_role = NULL, is_tenant_admin = false",
        ),
      ).resolves.toBe("42501");

      const { rows } = await db.query(
        `SELECT r.name,
                has_function_privilege(r.name, 'public.staff_person_communications(uuid, integer)', 'EXECUTE') AS reader,
                has_function_privilege(r.name, 'private.staff_communication_outcome(text, text, text, jsonb)', 'EXECUTE') AS outcome,
                has_table_privilege(r.name, 'public.communication_events', 'SELECT') AS events,
                has_table_privilege(r.name, 'public.communication_event_relations', 'SELECT') AS relations
           FROM unnest(ARRAY['anon', 'authenticated', 'service_role', 'tenant_guard']) AS r(name)`,
      );

      const closed = {
        reader: false,
        outcome: false,
        events: false,
        relations: false,
      };

      expect(rows).toEqual([
        { name: "anon", ...closed },
        { name: "authenticated", ...closed, reader: true },
        { name: "service_role", ...closed },
        { name: "tenant_guard", ...closed },
      ]);
    });

    it("asks for the CRM capability itself", async () => {
      await db.query(
        `CREATE OR REPLACE FUNCTION authz.assignment_holds(p_capability text)
         RETURNS boolean LANGUAGE sql STABLE SET search_path = ''
         AS $$ SELECT p_capability <> 'admin.crm.manage' $$`,
      );

      expect((await ask(finance, a.donor)).code).toBe("42501");
    });

    it.each([0, 101, null])("refuses a limit of %s", async (limit) => {
      expect((await ask(finance, a.donor, limit)).code).toBe("22023");
    });

    it("stores its policy closed everywhere but on Mission Control, and never editable or exportable", async () => {
      const { rows } = await db.query(
        `SELECT field_key, count(*)::int AS surfaces,
                array_agg(surface) FILTER (WHERE visible) AS visible,
                bool_or(editable OR exportable) AS more
           FROM public.field_policies
          WHERE record_type = 'communication_timeline_staff'
          GROUP BY field_key ORDER BY field_key COLLATE "C"`,
      );

      const shown = { surfaces: 5, visible: ["mission_control"], more: false };

      expect(rows).toEqual([
        { field_key: "channel", ...shown },
        { field_key: "complained", ...shown },
        { field_key: "id", ...shown, visible: null },
        { field_key: "kind", ...shown },
        { field_key: "occurred_at", ...shown },
        { field_key: "outcome", ...shown },
        { field_key: "stop_reason", ...shown },
        { field_key: "tenant_id", ...shown, visible: null },
      ]);
    });

    it("can be rolled back and applied again", async () => {
      const present = async () =>
        readRow(
          (
            await db.query(
              `SELECT to_regprocedure('public.staff_person_communications(uuid,integer)') IS NOT NULL AS reader,
                      to_regprocedure('private.staff_communication_outcome(text,text,text,jsonb)') IS NOT NULL AS outcome,
                      (SELECT count(*)::int FROM public.field_policies
                        WHERE record_type = 'communication_timeline_staff') AS policies`,
            )
          ).rows[0],
        );

      await db.query(migrationBody(ROLLBACK));
      await expect(present()).resolves.toEqual({
        reader: false,
        outcome: false,
        policies: 0,
      });
      await db.query(migrationBody(FORWARD));
      await expect(present()).resolves.toEqual({
        reader: true,
        outcome: true,
        policies: 40,
      });
      expect((await attempt(db, migrationBody(FORWARD))).code).toBe("42723");
    });

    it("reads a long history through the person's index", async () => {
      const party = await partyOf(a.donor);
      const known = await stagedGift(a);
      const hidden = await stagedGift(a, { anonymous: true });
      await db.query(
        `INSERT INTO public.parties (id, tenant_id, display_name)
         SELECT gen_random_uuid(), $1, 'Load' FROM generate_series(1, 200)`,
        [a.tenant],
      );
      await db.query("SET LOCAL session_replication_role = replica");
      await db.query(
        `WITH others AS (
           SELECT id, row_number() OVER () AS place FROM public.parties
            WHERE tenant_id = $1 AND display_name = 'Load'
         ), events AS (
           INSERT INTO public.communication_events
             (tenant_id, recipient_kind, recipient_party_id, direction, channel, kind, status, occurred_at,
              retention_class, actor_kind, idempotency_key)
           SELECT $1, 'party', CASE WHEN n <= 5000 THEN $2::uuid ELSE o.id END, 'outbound', 'email',
                  'receipt', 'delivered', now() - n * interval '1 minute', 'official', 'system', 'load/' || n
             FROM generate_series(1, 100000) AS n
             JOIN others AS o ON o.place = 1 + n % 200
           RETURNING id, tenant_id, idempotency_key
         )
         INSERT INTO public.communication_event_relations (tenant_id, event_id, related_type, related_id)
         SELECT tenant_id, id, 'gift',
                CASE WHEN split_part(idempotency_key, '/', 2)::int BETWEEN 1 AND 4950 THEN $3::uuid ELSE $4::uuid END
           FROM events`,
        [a.tenant, party, hidden, known],
      );
      await db.query("SET LOCAL session_replication_role = origin");
      await db.query(
        "ANALYZE public.communication_events, public.communication_event_relations",
      );

      const plans: Plan[] = [];

      const collect = ({ message }: { message?: string }) => {
        if (message?.includes('"Query Text"')) {
          plans.push(...nodes(explainPlan(message)));
        }
      };

      await db.query(`LOAD 'auto_explain';
        SET LOCAL auto_explain.log_analyze = on; SET LOCAL auto_explain.log_timing = off;
        SET LOCAL auto_explain.log_nested_statements = on; SET LOCAL auto_explain.log_format = 'json';
        SET LOCAL client_min_messages = 'log'; SET LOCAL auto_explain.log_min_duration = 0`);
      db.on("notice", collect);

      try {
        await expect(read(finance, a.donor, 51)).resolves.toHaveLength(51);
      } finally {
        db.off("notice", collect);
        await role(db, null);
        await db.query(
          "SET LOCAL auto_explain.log_min_duration = -1; SET LOCAL client_min_messages = 'notice'",
        );
      }

      const events = plans.filter(
        (plan) => plan["Relation Name"] === "communication_events",
      );

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        "Node Type": "Index Scan",
        "Index Name": "communication_events_party_timeline_idx",
        "Actual Rows": 51,
      });
      expect(
        plans.filter(
          (plan) =>
            plan["Node Type"] === "Seq Scan" &&
            plan["Relation Name"]?.startsWith("communication_event"),
        ),
      ).toEqual([]);

      await expect(read(fundraiser, a.donor, 51)).resolves.toHaveLength(50);

      const elapsed = async (who: Staff) => {
        const runs: number[] = [];

        for (let run = 0; run < 5; run += 1) {
          const started = performance.now();
          await read(who, a.donor, 51);
          runs.push(performance.now() - started);
        }

        return Math.min(...runs);
      };

      await expect(elapsed(finance)).resolves.toBeLessThan(50);
      await expect(elapsed(fundraiser)).resolves.toBeLessThan(2000);
    });
  },
);
