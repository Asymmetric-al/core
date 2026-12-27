import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { HARD_SUPPRESSIONS_RULE_VERSION } from "../../../../packages/api/src/email/consent";
import type { EmailConsentRecord } from "../../../../packages/api/src/email/consent";
import { migrationBody } from "../issue-2674/harness";
import {
  ADMIN_URL,
  attempt,
  IN_MIGRATE_JOB,
  inTx,
  person,
  role,
  seedTwoTenants,
  staff,
} from "./wp8a-rest1-harness";
import type { Side } from "./wp8a-rest1-harness";
import { readRowId, readText } from "../../../fixtures/pg-results";

const FORWARD =
  "supabase/migrations/20270268110000_al553_communication_history_tables.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270268110000_al553_communication_history_tables.sql";

const TABLES = ["communication_events", "communication_event_relations"];

const CHECK_VIOLATION = "23514";
const FOREIGN_KEY_VIOLATION = "23503";
const NOT_NULL_VIOLATION = "23502";
const UNIQUE_VIOLATION = "23505";
const PERMISSION_DENIED = "42501";

type Columns = Record<string, string | number | null>;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-553 communication history tables",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function mailRecord(side: Side) {
      return readRowId(
        (
          await db.query(
            `INSERT INTO public.email_send_logs (tenant_id, idempotency_key, correlation_id)
             VALUES ($1, gen_random_uuid()::text, gen_random_uuid()::text) RETURNING id`,
            [side.tenant],
          )
        ).rows[0],
      );
    }

    async function supportThread(side: Side) {
      const inbox = randomUUID();
      const conversation = randomUUID();
      const message = randomUUID();
      await db.query(
        `INSERT INTO public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name)
         VALUES ($1, $2, 'Help', $2 || '@inbox.example.test', 'help@example.test', 'Help')`,
        [side.tenant, inbox],
      );
      await db.query(
        `INSERT INTO public.support_conversations (tenant_id, id, inbox_id, subject, external_contact_email)
         VALUES ($1, $2, $3, 'A question', 'writer@example.test')`,
        [side.tenant, conversation, inbox],
      );
      await db.query(
        `INSERT INTO public.support_messages (tenant_id, id, conversation_id, type, direction, author, body)
         VALUES ($1, $2, $3, 'email', 'inbound', '{}', '{}')`,
        [side.tenant, message, conversation],
      );

      return { conversation, message };
    }

    async function staffMember(side: Side) {
      const { user, assignment } = await staff(db, side, "finance");

      return { login: user, membership: assignment };
    }

    async function seed() {
      const { A, B } = await seedTwoTenants(db);

      const side = async (s: Side) => ({
        ...s,
        party: readText((await person(db, s, { donor: true })).party),
        ...(await staffMember(s)),
        site: readRowId(
          (
            await db.query(
              "INSERT INTO public.sites (tenant_id, name) VALUES ($1, 'Second site') RETURNING id",
              [s.tenant],
            )
          ).rows[0],
        ),
        mail: await mailRecord(s),
        ...(await supportThread(s)),
      });

      const seeded = { A: await side(A), B: await side(B) };
      await role(db, null);

      return seeded;
    }

    type Seeded = Awaited<ReturnType<typeof seed>>["A"];

    const receipt = (side: Seeded, change: Columns = {}) => ({
      tenant_id: side.tenant,
      recipient_kind: "party",
      recipient_party_id: side.party,
      direction: "outbound",
      channel: "email",
      kind: "receipt",
      status: "queued",
      retention_class: "official",
      actor_kind: "system",
      occurred_at: "2026-12-23T10:00:00Z",
      idempotency_key: randomUUID(),
      ...change,
    });

    const insert = (table: string, columns: Columns, returning = "") => {
      const names = Object.keys(columns);

      return attempt(
        db,
        `INSERT INTO public.${table} (${names.join(", ")})
         VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")}) ${returning}`,
        Object.values(columns),
      );
    };

    const event = (columns: Columns) =>
      insert("communication_events", columns, "RETURNING *");

    async function expectRefused(side: Seeded, cases: [Columns, string][]) {
      for (const [change, constraint] of cases) {
        await expect(
          event(receipt(side, change)),
          JSON.stringify(change),
        ).resolves.toMatchObject({ code: CHECK_VIOLATION, constraint });
      }
    }

    async function recorded(columns: Columns) {
      const outcome = await event(columns);
      expect(outcome).toMatchObject({ ok: true });

      return readRowId(outcome.rows[0]);
    }

    const relation = (columns: Columns) =>
      insert("communication_event_relations", columns);

    it("records a message to a Party with staff-only visibility and the organization as its scope owner", () =>
      inTx(db, async () => {
        const { A } = await seed();

        const outcome = await event(
          receipt(A, { email_send_log_id: A.mail, site_id: null }),
        );

        expect(outcome.rows).toEqual([
          expect.objectContaining({
            tenant_id: A.tenant,
            scope_kind: "tenant",
            scope_owner_id: A.tenant,
            recipient_party_id: A.party,
            email_send_log_id: A.mail,
            visibility: "staff_only",
            consent_snapshot: null,
          }),
        ]);
      }));

    it("requires exactly one recipient, matching its kind", () =>
      inTx(db, async () => {
        const { A } = await seed();

        await expect(
          event(
            receipt(A, {
              recipient_kind: "login",
              recipient_party_id: null,
              recipient_user_id: A.login,
              kind: "crm_alert",
              retention_class: "operational",
            }),
          ),
        ).resolves.toMatchObject({ ok: true });
        await expect(
          event(
            receipt(A, {
              recipient_kind: "support_conversation",
              recipient_party_id: null,
              recipient_conversation_id: A.conversation,
              support_message_id: A.message,
              channel: "support",
              kind: "support_message",
              retention_class: "operational",
            }),
          ),
        ).resolves.toMatchObject({ ok: true });

        const one = "communication_events_one_recipient_check";

        await expectRefused(A, [
          [{ recipient_party_id: null }, one],
          [{ recipient_user_id: A.login }, one],
          [{ recipient_conversation_id: A.conversation }, one],
          [{ recipient_kind: "login" }, one],
          [{ recipient_kind: "email_address", recipient_party_id: null }, one],
        ]);

        await db.query(
          `ALTER TABLE public.communication_events DROP CONSTRAINT ${one}`,
        );
        await expectRefused(A, [
          [
            { recipient_kind: "email_address", recipient_party_id: null },
            "communication_events_recipient_kind_check",
          ],
        ]);

        await expect(
          event(receipt(A, { recipient_kind: null, recipient_party_id: null })),
        ).resolves.toMatchObject({ ok: false, code: NOT_NULL_VIOLATION });
      }));

    it("refuses two source records, and lets each person on a shared message have their own row", () =>
      inTx(db, async () => {
        const { A } = await seed();

        await expectRefused(A, [
          [
            { email_send_log_id: A.mail, support_message_id: A.message },
            "communication_events_one_source_check",
          ],
        ]);

        const second = readText((await person(db, A, { donor: true })).party);

        const sources: Columns[] = [
          { email_send_log_id: A.mail },
          { support_message_id: A.message },
        ];

        for (const source of sources) {
          for (const party of [A.party, second]) {
            await expect(
              event(receipt(A, { ...source, recipient_party_id: party })),
            ).resolves.toMatchObject({ ok: true });
          }
        }
      }));

    it("refuses every reference to another organization's record", () =>
      inTx(db, async () => {
        const { A, B } = await seed();

        const refused: Columns[] = [
          { recipient_party_id: B.party },
          {
            recipient_kind: "support_conversation",
            recipient_party_id: null,
            recipient_conversation_id: B.conversation,
          },
          { email_send_log_id: B.mail },
          { support_message_id: B.message },
          { site_id: B.site },
        ];

        for (const change of refused) {
          await expect(
            event(receipt(A, change)),
            JSON.stringify(change),
          ).resolves.toMatchObject({ ok: false, code: FOREIGN_KEY_VIOLATION });
        }

        const own = await recorded(receipt(A, { site_id: A.site }));

        await expect(
          relation({
            tenant_id: B.tenant,
            event_id: own,
            related_type: "gift",
            related_id: randomUUID(),
          }),
        ).resolves.toMatchObject({ ok: false, code: FOREIGN_KEY_VIOLATION });
      }));

    it("refuses a recipient login that is no live member of the organization", () =>
      inTx(db, async () => {
        const { A, B } = await seed();

        const alert = (login: string) =>
          receipt(A, {
            recipient_kind: "login",
            recipient_party_id: null,
            recipient_user_id: login,
            kind: "crm_alert",
            retention_class: "operational",
          });

        await recorded(alert(A.login));
        await expect(event(alert(B.login))).resolves.toMatchObject({
          code: CHECK_VIOLATION,
          message: "communication_recipient_not_member",
        });

        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [A.membership],
        );
        await expect(event(alert(A.login))).resolves.toMatchObject({
          code: CHECK_VIOLATION,
          message: "communication_recipient_not_member",
        });
      }));

    it("lets a membership that history names be deleted, and keeps the row", () =>
      inTx(db, async () => {
        const { A } = await seed();
        await recorded(
          receipt(A, {
            recipient_kind: "login",
            recipient_party_id: null,
            recipient_user_id: A.login,
            actor_kind: "staff",
            actor_user_id: A.login,
            kind: "crm_alert",
            retention_class: "operational",
          }),
        );

        const history = () =>
          db.query("SELECT * FROM public.communication_events");

        const before = await history();

        const deleted = await db.query(
          "DELETE FROM authz.memberships WHERE id = $1",
          [A.membership],
        );

        expect(deleted.rowCount).toBe(1);
        expect((await history()).rows).toEqual(before.rows);
      }));

    it("refuses a row without an organization and a platform row", () =>
      inTx(db, async () => {
        const { A } = await seed();

        await expect(
          event(receipt(A, { tenant_id: null })),
        ).resolves.toMatchObject({ ok: false, code: NOT_NULL_VIOLATION });
        await expect(
          event(receipt(A, { scope_kind: "platform" })),
        ).resolves.toMatchObject({ ok: false, code: CHECK_VIOLATION });
      }));

    it("keeps each status to the channel and direction that can reach it", () =>
      inTx(db, async () => {
        const { A } = await seed();

        const inbound = {
          direction: "inbound",
          channel: "support",
          kind: "support_message",
          retention_class: "operational",
          actor_kind: "recipient",
        };

        const accepted: Columns[] = [
          { status: "delivered" },
          { status: "suppressed" },
          { channel: "mail", status: "mailed" },
          { channel: "in_product", status: "available" },
          { channel: "in_product", direction: "internal", status: "available" },
          { ...inbound, status: "recorded" },
        ];

        for (const change of accepted) {
          await expect(
            event(receipt(A, change)),
            JSON.stringify(change),
          ).resolves.toMatchObject({ ok: true });
        }

        const status = "communication_events_status_check";

        await expectRefused(A, [
          [{ status: "complained" }, status],
          [{ status: "opened" }, status],
          [{ status: "mailed" }, status],
          [{ status: "available" }, status],
          [{ status: "recorded" }, status],
          [{ channel: "mail", status: "delivered" }, status],
          [{ channel: "in_product", status: "sent" }, status],
          [
            {
              channel: "in_product",
              direction: "internal",
              status: "recorded",
            },
            status,
          ],
          [{ ...inbound, status: "sent" }, status],
          [
            {
              channel: "in_product",
              status: "available",
              email_send_log_id: A.mail,
            },
            "communication_events_in_product_check",
          ],
        ]);
      }));

    it("refuses values outside the closed lists, and holds official documents as official", () =>
      inTx(db, async () => {
        const { A } = await seed();

        await expectRefused(A, [
          [{ channel: "mailchimp" }, "communication_events_channel_check"],
          [{ channel: "care" }, "communication_events_channel_check"],
          [
            { direction: "sideways", status: "recorded" },
            "communication_events_direction_check",
          ],
          [{ kind: "test_send" }, "communication_events_kind_check"],
          [{ visibility: "public" }, "communication_events_visibility_check"],
          [
            { kind: "crm_alert", retention_class: "forever" },
            "communication_events_retention_class_check",
          ],
          [
            { retention_class: "operational" },
            "communication_events_retention_check",
          ],
          [
            { kind: "acknowledgment", retention_class: "official" },
            "communication_events_retention_check",
          ],
          [{ actor_kind: "robot" }, "communication_events_actor_kind_check"],
          [{ actor_kind: "staff" }, "communication_events_actor_check"],
          [{ actor_kind: "recipient" }, "communication_events_actor_check"],
          [
            { reason: "member_care_follow_up" },
            "communication_events_reason_check",
          ],
          [{ reason: "test_send" }, "communication_events_reason_check"],
          [
            { rendered_locale: "english" },
            "communication_events_rendered_locale_check",
          ],
        ]);

        await expect(
          event(
            receipt(A, {
              actor_kind: "staff",
              actor_user_id: A.login,
              reason: "receipt",
              rendered_locale: "pt-BR",
            }),
          ),
        ).resolves.toMatchObject({ ok: true });
      }));

    it("refuses a repeated key within an organization and accepts it in another", () =>
      inTx(db, async () => {
        const { A, B } = await seed();
        const key = randomUUID();
        await recorded(receipt(A, { idempotency_key: key }));

        await expect(
          event(receipt(A, { idempotency_key: key })),
        ).resolves.toMatchObject({
          code: UNIQUE_VIOLATION,
          constraint: "communication_events_idempotency_key",
        });
        await expect(
          event(receipt(B, { idempotency_key: key })),
        ).resolves.toMatchObject({ ok: true });
      }));

    it("accepts the gate's consent record with a version, and refuses free text in it", () =>
      inTx(db, async () => {
        const { A } = await seed();

        const verdict: EmailConsentRecord = {
          allowed: false,
          reason: "suppressed",
          suppression_type: "hard_bounce",
          flags: {
            donor_found: true,
            do_not_contact: false,
            do_not_email: false,
          },
          suppressions: [{ id: randomUUID(), type: "hard_bounce" }],
          message_type: "transactional",
          rule_version: HARD_SUPPRESSIONS_RULE_VERSION,
        };

        const snapshot = { snapshot_version: 1, ...verdict, at_open: verdict };

        await expect(
          event(receipt(A, { consent_snapshot: JSON.stringify(snapshot) })),
        ).resolves.toMatchObject({ ok: true });

        const refused = [
          {},
          [1],
          null,
          { snapshot_version: null },
          { snapshot_version: "1" },
          { snapshot_version: 0 },
          { snapshot_version: 1.5 },
          { snapshot_version: 1, note: "burnout counselling" },
          { snapshot_version: 1, to: "person@example.test" },
          { snapshot_version: 1, call: "+15550100" },
          { snapshot_version: 1, flags: { seen: [{ note: "in care" }] } },
          { snapshot_version: 1, "Jane Miller": true },
          { snapshot_version: 1, flags: [{ "Jane Miller": true }] },
        ];

        await expectRefused(
          A,
          refused.map((value) => [
            { consent_snapshot: JSON.stringify(value) },
            "communication_events_consent_check",
          ]),
        );
      }));

    it("accepts the gateway's keys and refuses sentences, addresses and phone numbers", () =>
      inTx(db, async () => {
        const { A } = await seed();
        const id = randomUUID();

        for (const key of [
          `auth/${A.tenant}/${id}/auth_recovery`,
          `receipt-reissue/${id}/resend/${id}`,
          `receipt-reissue/${id}/after/${id}`,
          "a".repeat(256),
        ]) {
          await expect(
            event(receipt(A, { idempotency_key: key })),
          ).resolves.toMatchObject({ ok: true });
        }

        await expectRefused(
          A,
          [
            "",
            "burnout counselling booked",
            "person@example.test",
            "+15550100",
            "a".repeat(257),
          ].map((key) => [
            { idempotency_key: key },
            "communication_events_key_check",
          ]),
        );
      }));

    it("keeps what happened fixed while the status can move on", () =>
      inTx(db, async () => {
        const { A } = await seed();
        const id = await recorded(receipt(A));

        const { rows } = await db.query<{ name: string }>(
          `SELECT attname AS name FROM pg_catalog.pg_attribute
            WHERE attrelid = 'public.communication_events'::regclass
              AND attnum > 0 AND NOT attisdropped AND attgenerated = ''`,
        );

        const changeable = new Set([
          "status",
          "consent_snapshot",
          "occurred_at",
          "visibility",
          "retention_class",
          "updated_at",
          "complained_at",
          "delivery_conflict",
          "delivery_conflict_at",
        ]);

        const fixed = rows
          .map((row) => row.name)
          .filter((name) => !changeable.has(name));

        expect(fixed).toContain("recipient_party_id");

        for (const name of fixed) {
          await expect(
            attempt(
              db,
              `UPDATE public.communication_events SET ${name} = ${name} WHERE id = $1`,
              [id],
            ),
            name,
          ).resolves.toMatchObject({
            code: CHECK_VIOLATION,
            message: "posted_fact_immutable",
          });
        }

        await expect(
          attempt(
            db,
            `UPDATE public.communication_events
                SET status = 'delivered', visibility = 'donor_visible', updated_at = now()
              WHERE id = $1 RETURNING status, visibility`,
            [id],
          ),
        ).resolves.toMatchObject({
          ok: true,
          rows: [{ status: "delivered", visibility: "donor_visible" }],
        });
      }));

    it("lets a late refusal replace the consent and time while queued, and freezes both once it leaves the queue for good", () =>
      inTx(db, async () => {
        const { A } = await seed();

        const id = await recorded(
          receipt(A, {
            consent_snapshot: '{"snapshot_version": 1, "allowed": true}',
          }),
        );

        const refusal = `UPDATE public.communication_events
             SET status = 'suppressed', occurred_at = now(),
                 consent_snapshot = '{"snapshot_version": 1, "allowed": false}'
           WHERE id = $1
          RETURNING status, consent_snapshot`;

        await expect(attempt(db, refusal, [id])).resolves.toMatchObject({
          ok: true,
          rows: [
            {
              status: "suppressed",
              consent_snapshot: { snapshot_version: 1, allowed: false },
            },
          ],
        });

        const post = await recorded(receipt(A, { channel: "mail" }));

        for (const frozen of [id, post]) {
          for (const column of ["consent_snapshot", "occurred_at"]) {
            await expect(
              attempt(
                db,
                `UPDATE public.communication_events SET ${column} = ${column} WHERE id = $1`,
                [frozen],
              ),
              column,
            ).resolves.toMatchObject({ message: "posted_fact_immutable" });
          }
        }

        const requeue =
          "UPDATE public.communication_events SET status = 'queued' WHERE id = $1";

        await expect(attempt(db, requeue, [id])).resolves.toMatchObject({
          code: CHECK_VIOLATION,
          message: "posted_fact_immutable",
        });
        await expect(attempt(db, requeue, [post])).resolves.toMatchObject({
          ok: true,
        });
      }));

    it("relates an event to listed record types once each, and never rewrites a relation", () =>
      inTx(db, async () => {
        const { A } = await seed();
        const id = await recorded(receipt(A));

        const related = (change: Columns = {}) => ({
          tenant_id: A.tenant,
          event_id: id,
          related_type: "gift",
          related_id: A.fund,
          ...change,
        });

        for (const type of [
          "gift",
          "contribution_credit",
          "contribution_tribute",
          "matching_gift_expectancy",
          "fixed_total_pledge",
        ]) {
          await expect(
            relation(related({ related_type: type })),
            type,
          ).resolves.toMatchObject({ ok: true });
        }

        for (const type of [
          "gift_credit",
          "donation_tribute",
          "matching_gift",
          "pledge",
          "care_note",
        ]) {
          await expect(
            relation(related({ related_type: type })),
            type,
          ).resolves.toMatchObject({ ok: false, code: CHECK_VIOLATION });
        }

        await expect(relation(related())).resolves.toMatchObject({
          ok: false,
          code: UNIQUE_VIOLATION,
        });
        await expect(
          relation(related({ event_id: randomUUID() })),
        ).resolves.toMatchObject({ ok: false, code: FOREIGN_KEY_VIOLATION });
        await expect(
          relation(related({ related_type: "fund", related_id: null })),
        ).resolves.toMatchObject({ ok: false, code: NOT_NULL_VIOLATION });
        await expect(
          attempt(
            db,
            "UPDATE public.communication_event_relations SET related_id = gen_random_uuid() WHERE event_id = $1",
            [id],
          ),
        ).resolves.toMatchObject({ message: "posted_fact_immutable" });
      }));

    it("forces row security and gives no request role any right", () =>
      inTx(db, async () => {
        const { rows: security } = await db.query(
          `SELECT relname, relrowsecurity, relforcerowsecurity
             FROM pg_catalog.pg_class
            WHERE oid = ANY (ARRAY['public.communication_events', 'public.communication_event_relations']::regclass[])
            ORDER BY relname DESC`,
        );

        expect(security).toEqual(
          TABLES.map((relname) => ({
            relname,
            relrowsecurity: true,
            relforcerowsecurity: true,
          })),
        );

        for (const table of TABLES) {
          for (const name of [
            "anon",
            "authenticated",
            "service_role",
            "tenant_guard",
          ]) {
            await role(db, name);

            for (const sql of [
              `SELECT count(*) FROM public.${table}`,
              `INSERT INTO public.${table} DEFAULT VALUES`,
              `UPDATE public.${table} SET created_at = now()`,
              `DELETE FROM public.${table}`,
            ]) {
              await expect(
                attempt(db, sql),
                `${name}: ${sql}`,
              ).resolves.toMatchObject({ ok: false, code: PERMISSION_DENIED });
            }

            await role(db, null);
          }
        }
      }));

    it("holds the guard role to the entered organization on both tables once a grant exists", () =>
      inTx(db, async () => {
        const { A, B } = await seed();
        const own = await recorded(receipt(A));
        const other = await recorded(receipt(B));

        const about = (side: Seeded, id: string) => ({
          tenant_id: side.tenant,
          event_id: id,
          related_type: "fund",
          related_id: side.fund,
        });

        await expect(relation(about(A, own))).resolves.toMatchObject({
          ok: true,
        });
        await expect(relation(about(B, other))).resolves.toMatchObject({
          ok: true,
        });
        await db.query(
          `GRANT SELECT, INSERT ON public.communication_events, public.communication_event_relations
             TO tenant_guard`,
        );
        await role(db, "tenant_guard");
        await db.query("SELECT tenant_guard.enter($1::uuid)", [A.tenant]);

        const events = await db.query(
          `SELECT id, support_message_id FROM public.communication_events
            ORDER BY support_message_id NULLS FIRST`,
        );

        const relations = await db.query(
          "SELECT event_id FROM public.communication_event_relations",
        );

        expect(events.rows).toEqual([
          { id: own, support_message_id: null },
          expect.objectContaining({ support_message_id: A.message }),
        ]);
        expect(relations.rows).toEqual([{ event_id: own }]);

        await recorded(
          receipt(A, {
            recipient_kind: "login",
            recipient_party_id: null,
            recipient_user_id: A.login,
          }),
        );

        for (const refused of [
          await insert("communication_events", receipt(B)),
          await relation({ ...about(B, other), related_type: "campaign" }),
        ]) {
          expect(refused.code).toBe(PERMISSION_DENIED);
          expect(refused.message).toContain("row-level security");
        }
      }));

    it("counts a message to an imported person as use, so reversing the import keeps the person", () =>
      inTx(db, async () => {
        const { A } = await seed();

        async function importedParty() {
          const party = readRowId(
            (
              await db.query(
                "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, 'Imported') RETURNING id",
                [A.tenant],
              )
            ).rows[0],
          );

          const batch = randomUUID();
          await db.query("SET LOCAL session_replication_role = replica");
          await db.query(
            `INSERT INTO private.import_batches
               (tenant_id, id, source, request_id, object_key, created_by, actor_id, assignment_id, state)
             VALUES ($1, $2, 'legacy', gen_random_uuid(), $4,
               gen_random_uuid(), gen_random_uuid(), $3, 'uploading')`,
            [
              A.tenant,
              batch,
              A.membership,
              `${A.tenant}/${batch}/input.ndjson`,
            ],
          );
          await db.query(
            `INSERT INTO private.import_bindings
               (tenant_id, source, external_id, kind, row_hash, batch_id, row_no, target_id, party_id)
             VALUES ($1, 'legacy', $4, 'donor', repeat('a', 64), $2, 1, gen_random_uuid(), $3)`,
            [A.tenant, batch, party, party],
          );
          await db.query("SET LOCAL session_replication_role = origin");

          return party;
        }

        const written = await importedParty();
        const named = await importedParty();
        const untouched = await importedParty();
        const id = await recorded(receipt(A, { recipient_party_id: written }));
        await expect(
          relation({
            tenant_id: A.tenant,
            event_id: id,
            related_type: "party",
            related_id: named,
          }),
        ).resolves.toMatchObject({ ok: true });

        const { rows } = await db.query<{ party_id: string }>(
          `SELECT party_id FROM private.import_bindings
            WHERE tenant_id = $1 AND touched_at IS NOT NULL`,
          [A.tenant],
        );

        const touched = rows.map((row) => row.party_id);
        expect(new Set(touched)).toEqual(new Set([written, named]));
        expect(touched).not.toContain(untouched);
      }));

    it("has no address, subject, donor, missionary or care column, and none of the rejected tables", () =>
      inTx(db, async () => {
        const { rows: columns } = await db.query(
          `SELECT table_name, column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = ANY ($1)
              AND column_name ~ '(address|email|membership|subject|body|title|donor|missionary|care)'
              AND column_name <> 'email_send_log_id'`,
          [TABLES],
        );

        expect(columns).toEqual([]);

        const { rows: tables } = await db.query<{ relname: string }>(
          `SELECT relname FROM pg_catalog.pg_class
            WHERE relname LIKE 'communication\\_%' AND relkind IN ('r', 'p')
            ORDER BY relname DESC`,
        );

        expect(tables.map((row) => row.relname)).toEqual(TABLES);
      }));

    it("serves a Party's timeline from its own index, newest first", () =>
      inTx(db, async () => {
        const { rows } = await db.query(
          `SELECT pg_catalog.pg_get_indexdef(
             'public.communication_events_party_timeline_idx'::regclass) AS definition`,
        );

        expect(rows).toEqual([
          {
            definition:
              "CREATE INDEX communication_events_party_timeline_idx ON public.communication_events USING btree (tenant_id, recipient_party_id, occurred_at DESC, id DESC) WHERE (recipient_party_id IS NOT NULL)",
          },
        ]);
      }));

    it("rolls back while empty, applies again, and refuses to roll back over history", () =>
      inTx(db, async () => {
        const { A } = await seed();
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query("DELETE FROM public.communication_event_relations");
        await db.query("DELETE FROM public.communication_events");
        await db.query("SET LOCAL session_replication_role = origin");
        await db.query(migrationBody(ROLLBACK));

        const gone = await db.query(
          `SELECT to_regclass('public.communication_events') AS events,
                  to_regclass('public.communication_event_relations') AS relations,
                  (SELECT count(*)::int FROM public.field_policies WHERE record_type = ANY ($1)) AS policies`,
          [TABLES],
        );

        expect(gone.rows).toEqual([
          { events: null, relations: null, policies: 0 },
        ]);

        await db.query(migrationBody(FORWARD));
        await db.query("RESET search_path");
        await recorded(receipt(A));

        const refused = await attempt(db, migrationBody(ROLLBACK));

        expect(refused.ok).toBe(false);
        expect(refused.message).toContain("Communication history exists");
      }));
  },
);
