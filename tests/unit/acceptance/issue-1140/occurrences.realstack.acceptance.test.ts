import { filesFrom, undoing } from "../issue-1133/field-files";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import {
  callFieldAccounts,
  fieldAccountsFor,
} from "../issue-1133/field-accounts-harness";
import {
  auditsOf,
  catalogOf,
  creationArguments,
} from "../issue-1133/support-assignment-harness";
import { readRow, readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { registerAccessAndConcurrencyTests } from "./occurrences-access";
import { registerBalanceTests } from "./occurrences-balances";
import { registerCoverageTests } from "./occurrences-coverage";
import {
  MONEY_TABLES,
  NONE,
  OCCURRENCES_MIGRATION as MIGRATION,
  POLICIES,
  append,
  atCommit,
  countsOf,
  giftWithLines,
  openAccount,
  received,
  supportOrg,
} from "./occurrences-harness";
import { registerIntegrityTests } from "./occurrences-integrity";

const MIGRATIONS = path.resolve(
  import.meta.dirname,
  "../../../../supabase/migrations",
);

const insideOneTransaction = (file: string) =>
  readFileSync(path.join(MIGRATIONS, file), "utf-8")
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1140 and AL-1143: one balanced occurrence under a field account",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    registerBalanceTests(db);
    registerCoverageTests(db);
    registerIntegrityTests(db);
    registerAccessAndConcurrencyTests(db);

    const policiesOf = async (tenant: string) => {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `SELECT id, legal_entity_id, version::int, method, command_id FROM ${POLICIES}
              WHERE tenant_id = $1 ORDER BY legal_entity_id, version`,
            [tenant],
          )
        ).rows,
      );
    };

    it("gives a legal entity its zero assessment with the first confirmed currency, once", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        await expect(policiesOf(org.tenant)).resolves.toEqual([]);
        const first = creationArguments(org);

        const create = async (args: typeof first) =>
          readRow(
            (
              await callFieldAccounts(
                db,
                org.finance,
                "create_field_support_assignment",
                args,
              )
            ).data,
          ).outcome;

        await expect(create(first)).resolves.toBe("applied");
        await expect(create(first)).resolves.toBe("exact_replay");
        await expect(
          create({
            ...creationArguments(org),
            p_label: "Water project",
            p_currency_version: 1,
            p_confirm_currency: false,
          }),
        ).resolves.toBe("applied");
        const policies = await policiesOf(org.tenant);

        const { rows } = await db.query(
          `SELECT id, effective_from = (
                    SELECT c.effective_from FROM private.field_account_default_currencies AS c
                     WHERE c.legal_entity_id = p.legal_entity_id) AS together
             FROM ${POLICIES} AS p WHERE tenant_id = $1`,
          [org.tenant],
        );

        expect(rows).toHaveLength(1);
        expect(rows).toMatchObject([{ together: true }]);
        expect(policies).toEqual([
          {
            id: readRow(rows[0]).id,
            legal_entity_id: org.entity,
            version: 1,
            method: "no_assessment",
            command_id: first.p_command_id,
          },
        ]);
        const audits = await auditsOf(db, org.tenant);
        expect(audits.map(({ action }) => action)).toEqual([
          "field_account_currency_confirmed",
          "field_support_assignment_created",
          "field_support_assignment_created",
        ]);
        expect(audits[0]?.details).toMatchObject({
          assessment_policy_id: readRow(rows[0]).id,
          assessment_method: "no_assessment",
        });
      });
    });

    it("stops when the assessment is missing or can't be calculated, and never takes it for zero", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const bare = { ...org, entity: await addEntity(db, org.tenant) };
        const without = await giftWithLines(db, bare, [100]);
        await expect(
          atCommit(db, () => append(db, bare, received(org.x, without, 100))),
        ).resolves.toBe("assessment_policy_missing");

        const gift = await giftWithLines(db, org, [100]);

        const secondVersion = async (method: string) =>
          await attempt(
            db,
            `INSERT INTO ${POLICIES} (tenant_id, legal_entity_id, version, method, effective_from, command_id)
             VALUES ($1, $2, 2, $3, now(), gen_random_uuid())`,
            [org.tenant, org.entity, method],
          );

        expect((await secondVersion("percentage")).code).toBe("23514");
        await db.query(
          `ALTER TABLE ${POLICIES} DROP CONSTRAINT field_account_assessment_policies_method_check`,
        );
        expect((await secondVersion("percentage")).ok).toBe(true);
        await expect(
          atCommit(db, () => append(db, org, received(org.x, gift, 100))),
        ).resolves.toBe("assessment_policy_unsupported");
        await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);
      });
    });

    it("leaves the start instant and business time zone unset even after an append", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const gift = await giftWithLines(db, org, [100]);
        await append(db, org, received(org.x, gift, 100));

        const { rows } = await db.query(
          `SELECT boundary, (boundary).started_at, (boundary).cutover_zone
             FROM (SELECT private.field_accounts_started_at($1, $2, 'usd') AS boundary) AS cutover`,
          [org.tenant, org.entity],
        );

        expect(rows).toEqual([
          { boundary: null, started_at: null, cutover_zone: null },
        ]);
        const { service } = fieldAccountsFor(db, org.finance);
        await expect(service.getDoorway({})).resolves.toMatchObject({
          outcome: "found",
          doorway: { status: "not_started" },
        });
        const listed = await service.listSupportAssignments({});
        expect(listed.outcome).toBe("found");
        expect(JSON.stringify(listed)).not.toMatch(
          /amount|balance|minor|occurrence/u,
        );
      });
    });

    it("is written only by settlement and proved opening corrections, and stores no total", async () => {
      await role(db, null);

      const naming = async (pattern: string) =>
        (
          await db.query<{ name: string }>(
            `SELECT p.oid::regproc::text AS name FROM pg_proc AS p
              WHERE p.prosrc ~ $1 ORDER BY p.oid::regproc::text COLLATE "C"`,
            [pattern],
          )
        ).rows.map(({ name }) => name);

      await expect(naming("append_field_account_occurrence")).resolves.toEqual([
        "private.append_field_account_correction",
        "private.settle_field_account_gift",
      ]);
      await expect(
        naming("append_field_account_occurrence|field_accounts_started_at"),
      ).resolves.toEqual([
        "private.append_field_account_correction",
        "private.check_field_account_integrity",
        "private.field_account_close_faults",
        "private.field_account_close_proved",
        "private.field_account_cycle_review",
        "private.field_account_integrity_findings",
        "private.field_account_integrity_objections",
        "private.field_account_late_sources",
        "private.field_account_live_balance",
        "private.field_account_opening_faults",
        "private.field_account_opening_package",
        "private.field_account_opening_sha256",
        "private.field_account_opening_shadow_changes",
        "private.field_account_scope_has_started",
        "private.field_accounts_have_started",
        "private.field_records_of_opening_manifest",
        "private.field_records_of_opening_shadow",
        "private.field_records_of_readiness_review",
        "private.field_support_notice_objection",
        "private.hold_field_account_gifts",
        "private.published_support_account",
        "private.queue_field_account_gifts_since_start",
        "private.settle_field_account_gift",
        "private.unlinked_field_account_gifts",
      ]);
      await expect(
        naming("field_account_(occurrences|entries|coverage)"),
      ).resolves.toEqual([
        "private.accounting_earlier_activity",
        "private.append_field_account_occurrence",
        "private.capture_field_account_ingestion",
        "private.check_field_account_occurrence",
        "private.field_account_after_giving",
        "private.field_account_close_faults",
        "private.field_account_corrected_gift",
        "private.field_account_correction_proof",
        "private.field_account_cycle_review",
        "private.field_account_cycle_unlinked",
        "private.field_account_excluded_designation",
        "private.field_account_gift_gaps",
        "private.field_account_gift_scope",
        "private.field_account_integrity_findings",
        "private.field_account_line_changes",
        "private.field_account_live_balance",
        "private.field_account_misplaced_gifts",
        "private.field_account_occurrence_closed",
        "private.field_account_occurrence_complete",
        "private.field_account_occurrence_fault",
        "private.field_account_open_occurrences",
        "private.field_account_opening_faults",
        "private.field_account_opening_package",
        "private.field_account_settlement",
        "private.field_account_unbalanced",
        "private.field_account_uncounted_gifts",
        "private.field_account_waiting_changes",
        "private.field_records_of_opening_correction",
        "private.field_support_notice_objection",
        "private.published_support_account",
        "private.settle_field_account_gift",
        "private.staff_field_account_corrections",
        "private.staff_field_account_integrity",
      ]);
      await expect(naming("check_field_account_occurrence")).resolves.toEqual([
        "private.append_field_account_occurrence",
        "private.field_account_occurrence_complete",
        "private.field_account_occurrence_fault",
        "private.field_account_occurrence_holds",
      ]);
      await expect(naming("accounting_earlier_activity\\(")).resolves.toEqual([
        "private.native_books_refusal",
        "tenant_guard.read_accounting_books",
      ]);

      const { rows } = await db.query<{ name: string }>(
        `SELECT table_name || '.' || column_name AS name FROM information_schema.columns
          WHERE table_schema = 'private' AND table_name LIKE 'field\\_%'
            AND column_name ~ 'amount|balance|total|percent|rate' ORDER BY 1`,
      );

      expect(rows).toEqual([
        { name: "field_account_entries.amount_minor" },
        { name: "field_account_opening_shadow_lines.amount_minor" },
      ]);
    });

    it("runs the rollback only while nothing was appended, and forward again gives the same catalog and every policy", async () => {
      await inTx(db, async () => {
        for (const file of undoing(
          filesFrom("20270357366785_al1144_live_balance.sql"),
        )) {
          await db.query(insideOneTransaction(file));
        }

        const org = await supportOrg(db);
        const gift = await giftWithLines(db, org, [100]);
        await db.query("SAVEPOINT filled");
        await append(db, org, received(org.x, gift, 100));
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await expect(
          db.query(insideOneTransaction(`rollback_${MIGRATION}`)),
        ).rejects.toMatchObject({ code: "23514" });
        await db.query("ROLLBACK TO SAVEPOINT filled");
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");

        const catalog = await catalogOf(db);
        const policies = await policiesOf(org.tenant);

        const confirmation = (await auditsOf(db, org.tenant)).find(
          ({ action }) => action === "field_account_currency_confirmed",
        );

        expect(confirmation?.details).toMatchObject({
          assessment_policy_id: policies[0]?.id,
          assessment_method: "no_assessment",
        });
        await db.query(insideOneTransaction(`rollback_${MIGRATION}`));

        const { rows } = await db.query(
          "SELECT to_regclass(name) AS found FROM unnest($1::text[]) AS name",
          [[...MONEY_TABLES, POLICIES]],
        );

        expect(rows.every(({ found }) => found === null)).toBe(true);
        const before = await oneEntityTenant(db);
        await openAccount(db, before, "Opened before the migration");
        await db.query(insideOneTransaction(MIGRATION));
        await expect(catalogOf(db)).resolves.toEqual(catalog);
        await expect(policiesOf(org.tenant)).resolves.toEqual(policies);
        await expect(policiesOf(before.tenant)).resolves.toMatchObject([
          {
            legal_entity_id: before.entity,
            version: 1,
            method: "no_assessment",
          },
        ]);
      });
    });
  },
);
