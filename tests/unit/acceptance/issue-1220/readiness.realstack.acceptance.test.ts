import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { adding } from "../issue-1133/people-harness";
import { withTwoSessions } from "../issue-1133/support-assignment-harness";
import {
  savePerson,
  supportRoles,
  withdrawAccess,
} from "../issue-1139/support-roles-harness";
import { committed } from "../issue-1144/support-sources-harness";
import { proofOf, publish } from "../issue-1153/support-publication-harness";
import { plantSchedule } from "../issue-1217/records-harness";
import {
  begun,
  posted,
  prepared,
  scope,
  serviceFor,
  shadowOrg,
  withAccounts,
  workedThrough,
} from "../issue-1219/opening-shadow-harness";
import type { OwnScope } from "../issue-1219/opening-shadow-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  blockedBy,
  inTx,
  outcomeOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const db = new Client({ connectionString: ADMIN_URL });

async function compared(org: OwnScope) {
  const opening = await prepared(db, org);
  const shadowId = await begun(db, org, opening);
  await expect(workedThrough(db, org, shadowId)).resolves.toMatchObject({
    outcome: "finished",
  });

  return [
    org.tenant,
    org.entity,
    "usd",
    opening.manifestId,
    shadowId,
    0,
    randomUUID(),
  ];
}

const seal = async (org: OwnScope, args: (string | number)[]) =>
  outcomeOf(
    await asCaller(
      db,
      org.finance,
      "SELECT public.prepare_field_account_readiness($1,$2,$3,$4,$5,$6,$7,gen_random_uuid()) AS r",
      args,
    ),
  );

async function reprove(org: OwnScope, id: string, digest: string) {
  await role(db, null);
  await db.query("SELECT set_config('app.current_tenant_id',$1,true)", [
    org.tenant,
  ]);

  const { rows } = await db.query(
    `SELECT private.field_account_readiness_faults($1,$2,'usd',$3,$4,$5,$6) AS production,
            private.field_account_rehearsal_faults($1,$2,'usd',$3,$4,$5,$6) AS rehearsal`,
    [
      org.tenant,
      org.entity,
      id,
      digest,
      org.finance.user,
      org.finance.assignment,
    ],
  );

  return readRow(rows[0]);
}

async function withSchedules() {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT purpose FROM private.field_records_purposes
      WHERE purpose NOT IN ('expense_program','expense_claim','reimbursement_payment',
                            'reimbursement_package','support_publication','support_notice_choice')`,
  );

  for (const row of rows) {
    await plantSchedule(db, readText(readRow(row).purpose));
  }
}

describe.skipIf(!ADMIN_URL)("AL-1220 first start review", () => {
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("seals only this entity’s publication proof and keeps it off the Finance response", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const other = await addEntity(db, org.tenant);
      await grantAllEntities(db, org.finance);
      await withSchedules();
      await plantSchedule(db, "support_publication");
      await publish(db, org.finance, org.entity, "activity_only");
      const args = await compared(org);
      const saved = await seal(org, args);
      const id = readText(saved.readinessId);
      const digest = readText(saved.readinessSha256);
      const proof = readText((await proofOf(db, org)).proof_sha256);

      const { rows } = await db.query(
        `SELECT content::jsonb #>> '{evidence,publicationSha256}' AS proof
           FROM private.field_account_readiness_manifests
          WHERE tenant_id = $1 AND id = $2`,
        [org.tenant, id],
      );

      expect(rows).toEqual([{ proof }]);
      await publish(db, org.finance, other, "hidden");
      await expect(reprove(org, id, digest)).resolves.toMatchObject({
        rehearsal: [],
      });
      const view = await serviceFor(db, org.finance).readReadiness(scope(org));
      expect(view).toMatchObject({
        publication: { profile: "activity_only", version: 1 },
        optional: ["support_publication"],
        changes: [],
      });
      expect(JSON.stringify(view)).not.toContain(proof);
      await publish(db, org.finance, org.entity, "balance_and_activity");
      await expect(reprove(org, id, digest)).resolves.toMatchObject({
        rehearsal: ["publication_changed"],
      });
    }));

  it("records one review when two sessions save the same comparison", async () => {
    await withTwoSessions(db, async ({ org: base, s1, s2, pid }) => {
      const { org, command } = await committed(db, async () => {
        const own = await withAccounts(db, base);
        const opening = await prepared(db, own);
        const shadowId = await begun(db, own, opening);
        await workedThrough(db, own, shadowId);

        return {
          org: own,
          command: scope(own, {
            manifestId: opening.manifestId,
            shadowId,
            expectedVersion: 0,
            commandId: randomUUID(),
          }),
        };
      });

      const first = await serviceFor(s1, org.finance).prepareReadiness(command);
      expect(first).toMatchObject({ outcome: "applied", version: 1 });
      const second = serviceFor(s2, org.finance).prepareReadiness(command);
      await expect(blockedBy(db, pid)).resolves.toBe(true);
      await s1.query("COMMIT");
      await expect(second).resolves.toEqual({
        ...first,
        outcome: "exact_replay",
      });
      await expect(
        serviceFor(s2, org.finance).prepareReadiness({
          ...command,
          commandId: randomUUID(),
        }),
      ).resolves.toEqual({ outcome: "stale" });

      const { rows } = await db.query(
        "SELECT count(*)::int AS count FROM public.audit_logs WHERE tenant_id=$1 AND action='field_account_readiness_prepared'",
        [org.tenant],
      );

      expect(rows).toEqual([{ count: 1 }]);
    });
  });

  it("keeps a complete rehearsal apart from production and detects a new source after review", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      await withSchedules();
      const args = await compared(org);
      const result = await seal(org, args);
      expect(result).toMatchObject({ outcome: "applied", version: 1 });
      const id = readText(result.readinessId);
      const digest = readText(result.readinessSha256);
      const proof = await reprove(org, id, digest);
      expect(proof.production).toContain("production_shadow_missing");
      expect(proof.production).toContain("release_evidence_missing");
      expect(proof.rehearsal).toEqual([]);
      await posted(db, org, [{ amount: 900, fund: org.water }]);
      const next = await reprove(org, id, digest);
      expect(next.rehearsal).toContain("sources_changed");
    }));

  it("shows a missing records review and never upgrades a practice comparison", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const args = await compared(org);
      const result = await seal(org, args);
      const id = readText(result.readinessId);
      const digest = readText(result.readinessSha256);
      await expect(reprove(org, id, digest)).resolves.toMatchObject({
        rehearsal: ["no_reviewed_schedule"],
      });
      await withSchedules();
      await expect(reprove(org, id, digest)).resolves.toMatchObject({
        rehearsal: ["records_rules_changed"],
      });
      await db.query("UPDATE platform.environment SET kind = 'production'");
      const moved = await reprove(org, id, digest);
      expect(moved.production).toContain("environment_changed");
      expect(moved.production).toContain("production_shadow_missing");
      expect(moved.rehearsal).toEqual(["rehearsal_unavailable"]);
    }));

  it("binds the reviewed opening and assignment, converges on replay and rejects a guessed digest", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const args = await compared(org);
      const result = await seal(org, args);
      const id = readText(result.readinessId);
      const digest = readText(result.readinessSha256);
      await expect(seal(org, args)).resolves.toMatchObject({
        ...result,
        outcome: "exact_replay",
      });
      await expect(seal(org, args.with(5, 1))).resolves.toEqual({
        outcome: "semantic_conflict",
      });
      await expect(seal(org, args.with(6, randomUUID()))).resolves.toEqual({
        outcome: "stale",
      });
      await expect(reprove(org, id, "0".repeat(64))).resolves.toMatchObject({
        rehearsal: ["review_not_current"],
      });
      await db.query(
        "UPDATE authz.memberships SET is_active=false WHERE id=$1",
        [org.finance.assignment],
      );
      await expect(reprove(org, id, digest)).resolves.toMatchObject({
        rehearsal: ["authority_changed"],
      });
    }));

  it("requires fresh review when access is withdrawn and given again to the same reader", () =>
    inTx(db, async () => {
      const org = await supportRoles(db);
      await withSchedules();
      const args = await compared(org);
      const result = await seal(org, args);
      const id = readText(result.readinessId);
      const digest = readText(result.readinessSha256);
      const view = () => serviceFor(db, org.finance).readReadiness(scope(org));
      const before = await view();
      await withdrawAccess(db, org.finance, org.x, org.reader);
      await savePerson(
        db,
        org.finance,
        adding(org.x, org.reader.worker, { associate: false }),
      );
      await expect(reprove(org, id, digest)).resolves.toMatchObject({
        rehearsal: ["readers_changed"],
      });
      const after = await view();

      for (const answer of [before, after]) {
        expect(answer).toMatchObject({
          readers: { takingPart: 3, withAccess: 2, nobodyCanOpen: 0 },
        });
        expect(JSON.stringify(answer)).not.toContain(org.reader.user);
        expect(JSON.stringify(answer)).not.toContain("readersSha256");
      }

      const fresh = await seal(org, args.with(5, 1).with(6, randomUUID()));
      await expect(
        reprove(
          org,
          readText(fresh.readinessId),
          readText(fresh.readinessSha256),
        ),
      ).resolves.toMatchObject({ rehearsal: [] });
    }));
});
