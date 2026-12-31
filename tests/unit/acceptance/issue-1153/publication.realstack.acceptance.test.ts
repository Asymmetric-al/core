import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import { filesFrom } from "../issue-1133/field-files";
import { adding, missionary, peopleOrg } from "../issue-1133/people-harness";
import {
  catalogOf,
  withTwoSessions,
} from "../issue-1133/support-assignment-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";

const selection = (
  legalEntityId: string,
  expectedVersion = 0,
  profile = "activity_only",
) => ({
  legalEntityId,
  expectedVersion,
  profile,
  commandId: randomUUID(),
});

const effectiveTime: unknown = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u);
const denied = { outcome: "not_permitted_or_not_found" };

const migration = (
  prefix: string,
  file = "20270357366789_al1153_support_publication.sql",
) =>
  readFileSync(`supabase/migrations/${prefix}${file}`, "utf-8")
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1161 prospective support publication", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("requires an explicit choice and records a single immutable decision on retry", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      const who = await missionary(db, org);
      const correlationId = randomUUID();
      const { service } = fieldAccountsFor(db, org.finance, { correlationId });
      await service.saveSupportPerson(adding(org.x, who.worker));
      await expect(service.readPublication()).resolves.toEqual({
        outcome: "found",
        legalEntities: [
          {
            id: org.entity,
            name: "Quiet Org Inc.",
            version: 0,
            profile: null,
            effectiveAt: null,
          },
        ],
      });
      const first = selection(org.entity);
      const second = selection(org.entity, 1, "balance_and_activity");
      await expect(service.savePublication(first)).resolves.toMatchObject({
        outcome: "applied",
        version: 1,
        superseded: false,
      });
      await expect(
        service.savePublication({ ...first, profile: second.profile }),
      ).resolves.toEqual({ outcome: "semantic_conflict" });
      await expect(
        service.savePublication(selection(org.entity)),
      ).resolves.toEqual({ outcome: "stale" });
      await expect(service.savePublication(second)).resolves.toMatchObject({
        outcome: "applied",
        version: 2,
      });
      await expect(service.savePublication(first)).resolves.toMatchObject({
        outcome: "exact_replay",
        version: 1,
        superseded: true,
      });
      await expect(service.readPublication()).resolves.toMatchObject({
        legalEntities: [
          {
            version: 2,
            profile: second.profile,
            effectiveAt: effectiveTime,
          },
        ],
      });
      await expect(
        fieldAccountsFor(db, who).service.listOwnSupportAccounts(),
      ).resolves.toMatchObject({
        answer: { accounts: [{ status: "not_started" }] },
      });
      await role(db, null);

      const audit = await db.query(
        `SELECT user_id, details->>'profile' profile, details->>'correlation_id' correlation
        FROM public.audit_logs WHERE tenant_id=$1 AND action='field_account_publication_changed' ORDER BY (details->>'version')::int`,
        [org.tenant],
      );

      expect(audit.rows).toEqual(
        [first, second].map(({ profile }) => ({
          profile,
          correlation: correlationId,
          user_id: org.finance.user,
        })),
      );

      for (const sql of [
        "UPDATE private.field_account_publications SET version=4 WHERE version=1",
        "DELETE FROM private.field_account_publications",
        "TRUNCATE private.field_account_publications",
      ]) {
        await expect(attempt(db, sql)).resolves.toMatchObject({
          ok: false,
          code: "23514",
        });
      }

      for (const later of filesFrom(
        "20270357366790_al1139_reader_proof.sql",
      ).toReversed()) {
        await db.query(migration("rollback_", later));
      }

      await expect(attempt(db, migration("rollback_"))).resolves.toMatchObject({
        ok: false,
        code: "23514",
        message: "publication_already_in_use",
      });
    }));

  it("rejects the wrong scope, fabricated profiles and lost authority even on replay", () =>
    inTx(db, async () => {
      const org = await oneEntityTenant(db);
      const other = await oneEntityTenant(db);
      const manager = fieldAccountsFor(db, org.finance).service;
      const unprivileged = await staff(db, org, "development");
      const command = selection(org.entity);
      await expect(
        manager.savePublication({ ...command, profile: "goal" }),
      ).resolves.toEqual({ outcome: "invalid" });
      await expect(
        manager.savePublication({ ...command, tenantId: other.tenant }),
      ).resolves.toEqual(denied);
      await expect(
        manager.savePublication(selection(other.entity)),
      ).resolves.toEqual(denied);
      await expect(
        fieldAccountsFor(db, unprivileged).service.savePublication(command),
      ).resolves.toEqual(denied);
      await expect(manager.savePublication(command)).resolves.toMatchObject({
        outcome: "applied",
      });
      await role(db, null);
      await db.query(
        "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at=now() WHERE assignment_id=$1",
        [org.finance.assignment],
      );
      await expect(manager.readPublication()).resolves.toEqual(denied);
      await expect(manager.savePublication(command)).resolves.toEqual(denied);
    }));

  it("answers not_found when another caller or another legal entity reuses a command ID", () =>
    inTx(db, async () => {
      const org = await oneEntityTenant(db);
      const secondEntity = await addEntity(db, org.tenant);
      await grantAllEntities(db, org.finance);

      const colleague = await staff(db, org, "finance");
      await role(db, null);
      await db.query(
        `INSERT INTO authz.assignment_legal_entity_grants
          (tenant_id, assignment_id, scope, legal_entity_id)
         VALUES ($1, $2, 'legal_entity', $3)`,
        [colleague.tenant, colleague.assignment, secondEntity],
      );

      const command = selection(org.entity);
      await expect(
        fieldAccountsFor(db, org.finance).service.savePublication(command),
      ).resolves.toMatchObject({ outcome: "applied", version: 1 });

      await expect(
        fieldAccountsFor(db, org.finance).service.savePublication({
          ...command,
          legalEntityId: secondEntity,
        }),
      ).resolves.toEqual(denied);

      await expect(
        fieldAccountsFor(db, colleague).service.savePublication({
          ...command,
          legalEntityId: secondEntity,
        }),
      ).resolves.toEqual(denied);

      await role(db, null);
      await db.query(
        `INSERT INTO authz.assignment_legal_entity_grants
          (tenant_id, assignment_id, scope, legal_entity_id)
         VALUES ($1, $2, 'legal_entity', $3)`,
        [colleague.tenant, colleague.assignment, org.entity],
      );
      await expect(
        fieldAccountsFor(db, colleague).service.savePublication(command),
      ).resolves.toEqual(denied);
    }));

  it("answers not_found when two sessions race the same command ID across different legal entities", async () => {
    await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
      const secondEntity = await addEntity(db, org.tenant);
      await grantAllEntities(db, org.finance);
      const sharedCommandId = randomUUID();

      await expect(
        fieldAccountsFor(s1, org.finance).service.savePublication({
          legalEntityId: org.entity,
          expectedVersion: 0,
          profile: "activity_only",
          commandId: sharedCommandId,
        }),
      ).resolves.toMatchObject({ outcome: "applied", version: 1 });

      const racing = fieldAccountsFor(s2, org.finance).service.savePublication({
        legalEntityId: secondEntity,
        expectedVersion: 0,
        profile: "activity_only",
        commandId: sharedCommandId,
      });

      await expect(blockedBy(db, pid)).resolves.toBe(true);
      await s1.query("COMMIT");
      await expect(racing).resolves.toEqual(denied);
      await s2.query("ROLLBACK");
    });
  });

  it("requires READ COMMITTED isolation for save_field_account_publication", async () => {
    await withTwoSessions(db, async ({ org, s1 }) => {
      await s1.query("ROLLBACK");
      await s1.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      await expect(
        asCaller(
          s1,
          org.finance,
          "SELECT public.save_field_account_publication($1,$2,$3,$4,$5,$6) AS r",
          [
            org.tenant,
            org.entity,
            0,
            "activity_only",
            randomUUID(),
            randomUUID(),
          ],
        ),
      ).resolves.toMatchObject({ ok: false, code: "25001" });
      await s1.query("ROLLBACK");
    });
  });

  it.each([true, false])(
    "serializes simultaneous decisions (same command %s)",
    async (same) => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        const command = selection(org.entity);
        await expect(
          fieldAccountsFor(s1, org.finance).service.savePublication(command),
        ).resolves.toMatchObject({ outcome: "applied" });

        const waiting = fieldAccountsFor(
          s2,
          org.finance,
        ).service.savePublication(
          same ? command : selection(org.entity, 0, "balance_and_activity"),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await s1.query("COMMIT");
        await expect(waiting).resolves.toMatchObject({
          outcome: same ? "exact_replay" : "stale",
        });
      });
    },
  );

  it("refuses to go back while a later migration still reads the published views", () =>
    inTx(db, async () => {
      for (const later of filesFrom(
        "20270357366791_al1139_support_updates.sql",
      ).toReversed()) {
        const before = await catalogOf(db);
        await expect(
          attempt(db, migration("rollback_")),
        ).resolves.toMatchObject({
          ok: false,
          code: "55000",
          message: "later_publication_migrations_applied",
        });
        await expect(catalogOf(db)).resolves.toEqual(before);
        await db.query(migration("rollback_", later));
      }

      await expect(attempt(db, migration("rollback_"))).resolves.toMatchObject({
        ok: true,
      });
    }));

  it("restores the exact earlier reader and permission mapping before use", () =>
    inTx(db, async () => {
      for (const later of filesFrom(
        "20270357366790_al1139_reader_proof.sql",
      ).toReversed()) {
        await db.query(migration("rollback_", later));
      }

      const before = await catalogOf(db);
      await db.query(migration("rollback_"));
      expect(
        (
          await db.query(
            "SELECT to_regclass('private.field_account_publications') t",
          )
        ).rows,
      ).toEqual([{ t: null }]);
      await db.query(migration(""));
      await expect(catalogOf(db)).resolves.toEqual(before);
    }));

  it.each([
    ["rollback", "rollback_"],
    ["forward", ""],
  ] as const)(
    "refuses to replace authz.assignment_capabilities(uuid) when its definition changed (%s)",
    async (direction, prefix) => {
      await inTx(db, async () => {
        await role(db, null);

        for (const later of filesFrom(
          "20270357366790_al1139_reader_proof.sql",
        ).toReversed()) {
          await db.query(migration("rollback_", later));
        }

        if (direction === "forward") {
          await db.query(migration("rollback_"));
        }

        const definition = async () => {
          const { rows } = await db.query(
            "SELECT pg_get_functiondef('authz.assignment_capabilities(uuid)'::regprocedure) AS source",
          );

          return readText(readRow(rows[0]).source);
        };

        const anchor = "('staff_finance', 'contributions.manage_receipts'),";

        const changed = (await definition()).replace(
          anchor,
          `${anchor} ('staff_finance', 'test.extra_capability'),`,
        );

        expect(changed).toContain("test.extra_capability");
        await db.query(changed);
        await db.query("SAVEPOINT before_migration");
        await expect(db.query(migration(prefix))).rejects.toThrow(
          "authz.assignment_capabilities(uuid)",
        );
        await db.query("ROLLBACK TO SAVEPOINT before_migration");
        await expect(definition()).resolves.toBe(changed);
      });
    },
  );
});
