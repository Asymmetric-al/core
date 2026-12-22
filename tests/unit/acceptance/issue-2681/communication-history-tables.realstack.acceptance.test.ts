import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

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

    async function seed() {
      const { A, B } = await seedTwoTenants(db);

      const side = async (s: Side) => ({
        ...s,
        party: readText((await person(db, s, { donor: true })).party),
        membership: readText((await staff(db, s, "finance")).assignment),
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

    const insert = (table: string, columns: Columns) => {
      const names = Object.keys(columns);

      return attempt(
        db,
        `INSERT INTO public.${table} (${names.join(", ")})
         VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING *`,
        Object.values(columns),
      );
    };

    const event = (columns: Columns) => insert("communication_events", columns);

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
              recipient_kind: "membership",
              recipient_party_id: null,
              recipient_membership_id: A.membership,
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

        const refused: Columns[] = [
          { recipient_party_id: null },
          { recipient_membership_id: A.membership },
          { recipient_conversation_id: A.conversation },
          { recipient_kind: "membership" },
          { recipient_kind: "email_address" },
        ];

        for (const change of refused) {
          await expect(
            event(receipt(A, change)),
            JSON.stringify(change),
          ).resolves.toMatchObject({ ok: false, code: CHECK_VIOLATION });
        }

        await expect(
          event(receipt(A, { recipient_kind: null, recipient_party_id: null })),
        ).resolves.toMatchObject({ ok: false, code: NOT_NULL_VIOLATION });
      }));

    it("refuses two source records and a second event for one source record", () =>
      inTx(db, async () => {
        const { A } = await seed();

        await expect(
          event(
            receipt(A, {
              email_send_log_id: A.mail,
              support_message_id: A.message,
            }),
          ),
        ).resolves.toMatchObject({
          code: CHECK_VIOLATION,
          constraint: "communication_events_one_source_check",
        });

        const sources: Columns[] = [
          { email_send_log_id: A.mail },
          { support_message_id: A.message },
        ];

        for (const source of sources) {
          await recorded(receipt(A, source));
          await expect(event(receipt(A, source))).resolves.toMatchObject({
            ok: false,
            code: UNIQUE_VIOLATION,
          });
        }
      }));

    it("refuses every reference to another organization's record", () =>
      inTx(db, async () => {
        const { A, B } = await seed();

        const refused: Columns[] = [
          { recipient_party_id: B.party },
          {
            recipient_kind: "membership",
            recipient_party_id: null,
            recipient_membership_id: B.membership,
          },
          {
            recipient_kind: "support_conversation",
            recipient_party_id: null,
            recipient_conversation_id: B.conversation,
          },
          { email_send_log_id: B.mail },
          { support_message_id: B.message },
          { actor_kind: "staff", actor_membership_id: B.membership },
          { site_id: randomUUID() },
        ];

        for (const change of refused) {
          await expect(
            event(receipt(A, change)),
            JSON.stringify(change),
          ).resolves.toMatchObject({ ok: false, code: FOREIGN_KEY_VIOLATION });
        }

        const own = await recorded(receipt(A));

        await expect(
          relation({
            tenant_id: B.tenant,
            event_id: own,
            related_type: "gift",
            related_id: randomUUID(),
          }),
        ).resolves.toMatchObject({ ok: false, code: FOREIGN_KEY_VIOLATION });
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
          { ...inbound, status: "recorded" },
        ];

        const refused: Columns[] = [
          { status: "complained" },
          { status: "opened" },
          { status: "mailed" },
          { status: "available" },
          { status: "recorded" },
          { channel: "mail", status: "delivered" },
          { channel: "in_product", status: "sent" },
          { ...inbound, status: "sent" },
        ];

        for (const change of accepted) {
          await expect(
            event(receipt(A, change)),
            JSON.stringify(change),
          ).resolves.toMatchObject({ ok: true });
        }

        for (const change of refused) {
          await expect(
            event(receipt(A, change)),
            JSON.stringify(change),
          ).resolves.toMatchObject({ ok: false, code: CHECK_VIOLATION });
        }
      }));

    it("refuses values outside the closed lists, and holds official documents as official", () =>
      inTx(db, async () => {
        const { A } = await seed();

        const refused: Columns[] = [
          { channel: "mailchimp" },
          { channel: "care" },
          { direction: "sideways" },
          { kind: "test_send" },
          { visibility: "public" },
          { retention_class: "operational" },
          { kind: "acknowledgment", retention_class: "official" },
          { actor_kind: "staff" },
          { actor_kind: "recipient" },
          { reason: "Not a code" },
          { rendered_locale: "english" },
        ];

        for (const change of refused) {
          await expect(
            event(receipt(A, change)),
            JSON.stringify(change),
          ).resolves.toMatchObject({ ok: false, code: CHECK_VIOLATION });
        }

        await expect(
          event(
            receipt(A, {
              actor_kind: "staff",
              actor_membership_id: A.membership,
              reason: "resend",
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

    it("accepts only a versioned consent snapshot, and no address in the snapshot or the key", () =>
      inTx(db, async () => {
        const { A } = await seed();

        await expect(
          event(
            receipt(A, {
              consent_snapshot: '{"snapshot_version": 1, "verdict": "allowed"}',
            }),
          ),
        ).resolves.toMatchObject({ ok: true });

        const refused: Columns[] = [
          { consent_snapshot: "{}" },
          { consent_snapshot: "[1]" },
          { consent_snapshot: "null" },
          { consent_snapshot: '{"snapshot_version": null}' },
          { consent_snapshot: '{"snapshot_version": "1"}' },
          { consent_snapshot: '{"snapshot_version": 0}' },
          {
            consent_snapshot:
              '{"snapshot_version": 1, "to": "person@example.test"}',
          },
          {
            consent_snapshot:
              '{"snapshot_version": 1, "to": "person\\u0040example.test"}',
          },
          { idempotency_key: "person@example.test" },
          { idempotency_key: "" },
        ];

        for (const change of refused) {
          await expect(
            event(receipt(A, change)),
            JSON.stringify(change),
          ).resolves.toMatchObject({ ok: false, code: CHECK_VIOLATION });
        }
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
          "visibility",
          "retention_class",
          "updated_at",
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

    it("shows the guard role only the entered organization's rows once a grant exists", () =>
      inTx(db, async () => {
        const { A, B } = await seed();
        const own = await recorded(receipt(A));
        await recorded(receipt(B));
        await db.query(
          "GRANT SELECT ON public.communication_events TO tenant_guard",
        );
        await role(db, "tenant_guard");
        await db.query("SELECT tenant_guard.enter($1::uuid)", [A.tenant]);

        const { rows } = await db.query(
          "SELECT id FROM public.communication_events",
        );

        expect(rows).toEqual([{ id: own }]);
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
              AND column_name ~ '(address|email|subject|body|title|donor|missionary|care)'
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
