import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import { peopleOrg } from "../issue-1133/people-harness";
import { setting, source } from "../issue-1144/support-sources-harness";
import {
  changedReview,
  cyclesFor,
  monthStart,
  openedSince,
  startEntity,
} from "../issue-1148/support-cycle-harness";
import {
  approvedExpense,
  handedOver,
  longOpenOrg,
  paying,
  recorded,
} from "../issue-1212/claim-payment-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  administrator,
  denied,
  entityOf,
  kindOf,
  listOf,
  takingPart,
} from "./records-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1217 what a person sees of the records", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("puts every Phase 21 table under exactly one kind of record", async () => {
    const { rows } = await db.query(
      `SELECT c.oid::regclass::text AS name,
              (SELECT array_agg(p.purpose) FROM private.field_records_purposes AS p
                WHERE c.oid::regclass::text = ANY (p.tables)) AS purposes
         FROM pg_class AS c
        WHERE c.relkind = 'r'
          AND c.relnamespace IN ('private'::regnamespace, 'authz'::regnamespace)
          AND c.relname ~ '^(field_|expense_|approved_expense_|reimbursement_|external_payment_|assignment_support_)'
        ORDER BY 1`,
    );

    const codeOwned = new Set([
      "private.field_records_purposes",
      "private.field_records_schedules",
    ]);

    expect(rows.length).toBeGreaterThan(30);
    expect(
      z
        .array(
          z.object({
            name: z.string(),
            purposes: z.array(z.string()).nullable(),
          }),
        )
        .parse(rows)
        .filter(({ name, purposes }) =>
          codeOwned.has(name) ? purposes !== null : purposes?.length !== 1,
        ),
    ).toEqual([]);
  });

  it("finds the records of a kind by its name, so a new kind is one row and one function", () =>
    inTx(db, async () => {
      const { rows } = await db.query(
        `SELECT p.purpose, f.name
           FROM private.field_records_purposes AS p
           FULL JOIN (
             SELECT q.proname AS name FROM pg_proc AS q
              WHERE q.pronamespace = 'private'::regnamespace
                AND q.proname LIKE 'field\\_records\\_of\\_%') AS f
             ON f.name = 'field_records_of_' || p.purpose
          WHERE p.purpose IS NULL OR f.name IS NULL`,
      );

      expect(rows).toEqual([]);

      const org = await peopleOrg(db);
      await role(db, null);
      await db.query(
        `INSERT INTO private.field_records_purposes
           (purpose, family, starts_from, read_capability, tables, refers_to)
         VALUES ('later_kind', 'support', 'replaced', 'field_accounts.view',
                 ARRAY['private.later'], '{}')`,
      );
      await db.query(
        `CREATE FUNCTION private.field_records_of_later_kind(p_tenant_id UUID, p_legal_entity_id UUID)
         RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
         AS $$
           SELECT a.id::text, a.created_at, NULL::timestamptz, TRUE, NULL::text, ARRAY[a.id],
                  '{}'::uuid[], 1::bigint, 'usd', NULL::text
             FROM private.field_support_assignments AS a
            WHERE a.tenant_id = p_tenant_id AND a.legal_entity_id = p_legal_entity_id;
         $$`,
      );

      await expect(
        kindOf(db, org.finance, "later_kind"),
      ).resolves.toMatchObject({
        family: "support",
        total: 2,
        causes: { no_reviewed_schedule: 2 },
      });

      const { records } = await listOf(
        db,
        org.finance,
        org.entity,
        "later_kind",
      );

      expect(records.map(({ key }) => key).toSorted()).toEqual(
        [org.x, org.y].toSorted(),
      );
    }));

  it("has no schedule of its own, so every record needs review and none is past its period", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      const { worker } = await takingPart(db, org, org.x);

      await expect(
        fieldAccountsFor(db, org.finance).service.setSupportSources(
          setting(org.entity, org.x, [source("missionary", worker)]),
        ),
      ).resolves.toMatchObject({ outcome: "applied" });

      const { kinds, jurisdiction, name } = await entityOf(db, org.finance);

      expect({ jurisdiction, name }).toEqual({
        jurisdiction: "US",
        name: "Quiet Org Inc.",
      });

      const filled = kinds.flatMap((kind) =>
        kind.readable && kind.total > 0 ? [kind] : [],
      );

      expect(
        filled.map(({ purpose, total, causes, states }) => ({
          purpose,
          total,
          causes,
          states,
        })),
      ).toEqual(
        [
          { purpose: "support_access", total: 1 },
          { purpose: "support_assignment", total: 2 },
          { purpose: "support_cycle", total: 3 },
          { purpose: "support_participant", total: 1 },
          { purpose: "support_rule", total: 2 },
          { purpose: "support_source", total: 1 },
        ].map((kind) => ({
          ...kind,
          causes: { no_reviewed_schedule: kind.total },
          states: { needs_review: kind.total },
        })),
      );
    }));

  it("leaves records about protected and unreviewed people out of an ordinary copy, and names neither", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      const protectedWorker = await takingPart(db, org, org.y, "high_risk");
      await takingPart(db, org, org.x);

      await expect(
        kindOf(db, org.finance, "support_assignment"),
      ).resolves.toMatchObject({
        coverage: {
          included_exact: 1,
          restricted_separate_package_required: 1,
        },
        withheld: { protected_person: 1 },
      });

      const { records } = await listOf(
        db,
        org.finance,
        org.entity,
        "support_assignment",
      );

      expect(
        records.map(({ key, coverage, withheld, labels }) => ({
          key,
          coverage,
          withheld,
          labels,
        })),
      ).toEqual(
        expect.arrayContaining([
          {
            key: org.x,
            coverage: "included_exact",
            withheld: null,
            labels: ["Assignment X"],
          },
          {
            key: org.y,
            coverage: "restricted_separate_package_required",
            withheld: "protected_person",
            labels: [],
          },
        ]),
      );

      await role(db, null);
      await db.query(
        `UPDATE public.parties SET security_level = 'standard', security_level_source = 'unreviewed_default'
          WHERE id = $1`,
        [protectedWorker.party],
      );

      await expect(
        kindOf(db, org.finance, "support_assignment"),
      ).resolves.toMatchObject({
        withheld: { protection_level_not_reviewed: 1 },
      });
    }));

  it("gives the protected person as the reason when a record is also about somebody whom nobody has reviewed", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      const unreviewed = await takingPart(db, org, org.y);
      await takingPart(db, org, org.y, "high_risk");
      await role(db, null);
      await db.query(
        "UPDATE public.parties SET security_level_source = 'unreviewed_default' WHERE id = $1",
        [unreviewed.party],
      );

      const withheldFrom = async (purpose: string) => {
        const { withheld } = await kindOf(db, org.finance, purpose);

        return withheld;
      };

      await expect(withheldFrom("support_assignment")).resolves.toEqual({
        protected_person: 1,
      });
      await expect(withheldFrom("support_participant")).resolves.toEqual({
        protected_person: 2,
      });
    }));

  it("leaves the close of a cycle out of an ordinary copy when it lists money owed for the Field Account of a protected person, or for an unknown one", () =>
    inTx(db, async () => {
      const org = await longOpenOrg(db);
      const from = monthStart(3);
      await openedSince(db, org.tenant, from);
      await startEntity(db, org, { from });
      const cycles = cyclesFor(db, org);
      const partner = await takingPart(db, org, org.x);
      const { amountId } = await approvedExpense(db, org);
      await role(db, null);
      await db.query(
        "ALTER TABLE private.reimbursement_obligations DISABLE TRIGGER reimbursement_obligations_no_mutate",
      );
      await db.query(
        "UPDATE private.reimbursement_obligations SET recorded_at = $2::date WHERE id = $1",
        [amountId, from],
      );
      await db.query(
        "ALTER TABLE private.reimbursement_obligations ENABLE ALWAYS TRIGGER reimbursement_obligations_no_mutate",
      );
      await cycles.closeNext();
      await handedOver(db, org, [amountId]);
      await recorded(db, org.finance, paying(org, { [amountId]: 13_742 }));
      await cycles.closeNext();
      await changedReview(
        db,
        `r.review := jsonb_set(r.review, '{open_positions}', '[{"field_account_id": null, "amount_minor": "5"}]')`,
      );
      await cycles.closeNext();

      const withheldBy = async () => {
        const { records } = await listOf(
          db,
          org.finance,
          org.entity,
          "support_cycle",
        );

        return Object.fromEntries(
          records.flatMap(({ key, withheld }) =>
            key.split(":").length === 2 ? [[key, withheld]] : [],
          ),
        );
      };

      const free = {
        "usd:1": null,
        "usd:2": null,
        "usd:3": "protection_level_not_reviewed",
        "usd:open": null,
      };

      await expect(withheldBy()).resolves.toEqual(free);

      for (const { party } of [org.claimant, partner]) {
        await role(db, null);
        await db.query(
          `UPDATE public.parties
              SET public_alias = 'Kofi',
                  security_level = CASE WHEN id = $2 THEN 'high_risk' ELSE 'standard' END
            WHERE tenant_id = $1`,
          [org.tenant, party],
        );

        await expect(withheldBy()).resolves.toEqual({
          ...free,
          "usd:1": "protected_person",
        });
      }
    }));

  it("says which kinds the person may not read and gives no count of them", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      const admin = await administrator(db, org);
      const { kinds } = await entityOf(db, admin);

      expect(
        kinds
          .filter(({ readable }) => !readable)
          .sort((a, b) => a.purpose.localeCompare(b.purpose)),
      ).toEqual([
        { purpose: "expense_claim", family: "expenses", readable: false },
        { purpose: "expense_program", family: "expenses", readable: false },
        {
          purpose: "field_account_start",
          family: "decisions",
          readable: false,
        },
        { purpose: "integrity_case", family: "support", readable: false },
        { purpose: "integrity_work", family: "working", readable: false },
        { purpose: "opening_correction", family: "support", readable: false },
        { purpose: "opening_manifest", family: "support", readable: false },
        { purpose: "opening_shadow", family: "decisions", readable: false },
        {
          purpose: "opening_shadow_work",
          family: "working",
          readable: false,
        },
        { purpose: "readiness_review", family: "decisions", readable: false },
        {
          purpose: "reimbursement_package",
          family: "handoffs",
          readable: false,
        },
        {
          purpose: "reimbursement_payment",
          family: "expenses",
          readable: false,
        },
        { purpose: "support_cadence", family: "support", readable: false },
        { purpose: "support_cycle", family: "support", readable: false },
        {
          purpose: "support_publication",
          family: "decisions",
          readable: false,
        },
      ]);

      for (const purpose of [
        "expense_claim",
        "integrity_case",
        "integrity_work",
      ]) {
        await expect(
          fieldAccountsFor(db, admin).service.readFieldRecordList({
            legalEntityId: org.entity,
            purpose,
          }),
        ).resolves.toEqual(denied);
      }
    }));

  it("answers a wrong organization, Legal Entity, kind or role as if nothing were there", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      const other = await oneEntityTenant(db);
      const ungranted = await addEntity(db, org.tenant);
      const { service } = fieldAccountsFor(db, org.finance);
      const list = { legalEntityId: org.entity, purpose: "support_assignment" };

      for (const wrong of [
        { ...list, legalEntityId: other.entity },
        { ...list, legalEntityId: ungranted },
        { ...list, legalEntityId: randomUUID() },
        { ...list, purpose: "general_ledger" },
        { ...list, tenantId: other.tenant },
        { ...list, before: randomUUID() },
      ]) {
        await expect(service.readFieldRecordList(wrong)).resolves.toEqual(
          denied,
        );
      }

      const mobilizer = fieldAccountsFor(
        db,
        await staff(db, org, "mobilizer"),
      ).service;

      await expect(mobilizer.readFieldRecords()).resolves.toEqual(denied);
      await expect(mobilizer.readFieldRecordList(list)).resolves.toEqual(
        denied,
      );
      await expect(
        fieldAccountsFor(db, org.finance, {
          tenantId: other.tenant,
        }).service.readFieldRecords(),
      ).resolves.toEqual(denied);
    }));
});
