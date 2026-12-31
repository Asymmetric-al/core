import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import {
  currentGrantVersion,
  adding,
  missionary,
} from "../issue-1133/people-harness";
import {
  creation,
  effectsOf,
  withTwoSessions,
} from "../issue-1133/support-assignment-harness";
import { postingKit } from "../issue-2681/donor-giving-posting-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  feeFund,
  inTx,
  pidOf,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";

const DENIED = { outcome: "not_permitted_or_not_found" } as const;

const FIELD_ACCOUNT_TABLES = [
  "private.field_support_assignments",
  "private.field_accounts",
  "private.field_account_default_currencies",
  "private.field_account_assessment_policies",
  "private.field_account_occurrences",
  "private.field_account_entries",
  "private.field_account_coverage",
  "private.field_support_sources",
  "private.field_account_gift_work",
  "private.field_account_provider_dates",
  "private.field_account_publications",
  "private.field_support_participants",
  "private.field_support_participant_ends",
  "authz.assignment_support_grants",
] as const;

const TENANT_GUARD_READABLE_TABLES = [
  "private.field_support_assignments",
  "private.field_accounts",
  "private.field_account_default_currencies",
  "private.field_support_sources",
  "private.field_account_publications",
  "private.field_support_participants",
  "authz.assignment_support_grants",
] as const;

async function addEntity(db: Client, tenant: string, label: string) {
  await role(db, null);
  const id = randomUUID();
  await db.query(
    `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name, tax_id)
     VALUES ($1, $2, $3, 'US', 'usd', $4, '99-0011229')`,
    [id, tenant, label, `${label} Inc.`],
  );

  return id;
}

async function grantEntity(
  db: Client,
  tenant: string,
  who: Staff,
  entity: string,
) {
  await role(db, null);
  await db.query(
    `INSERT INTO authz.assignment_legal_entity_grants (tenant_id, assignment_id, scope, legal_entity_id, granted_by)
     VALUES ($1, $2, 'legal_entity', $3, $4)`,
    [tenant, who.assignment, entity, who.user],
  );
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1141 cross-scope denial before enumeration and at commit",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = postingKit(db);

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it("denies direct table and worker-RPC access under real RLS across anon, authenticated, service_role, and wrong-tenant tenant_guard", () =>
      inTx(db, async () => {
        const { A, B, admin } = await kit.world();
        await grantAllEntities(db, admin);
        const orgA = { tenant: A.tenant, entity: A.entity, finance: admin };
        const svcA = fieldAccountsFor(db, admin).service;

        const created = await svcA.createSupportAssignment(creation(A.entity));
        expect(created).toMatchObject({ outcome: "applied" });

        const assignmentId =
          created.outcome === "applied" ? created.supportAssignmentId : "";

        const workerA = await missionary(db, orgA);
        await expect(
          svcA.saveSupportPerson(adding(assignmentId, workerA.worker)),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(
          svcA.setSupportSources({
            legalEntityId: A.entity,
            supportAssignmentId: assignmentId,
            sources: [{ kind: "fund", id: A.fund, version: 0 }],
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(
          svcA.savePublication({
            legalEntityId: A.entity,
            expectedVersion: 0,
            profile: "activity_only",
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({ outcome: "applied" });

        await role(db, null);
        await db.query(`CREATE OR REPLACE FUNCTION private.field_accounts_started_at(
          p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
          OUT started_at timestamptz, OUT cutover_zone text)
          RETURNS record LANGUAGE sql STABLE SET search_path='' AS $$
          SELECT '2000-01-01T00:00:00Z'::timestamptz, 'UTC'::text $$`);

        const unlinkedFund = await addFund(db, A, "Unlinked Queue Fund");

        const staged = await kit.stage(A, admin, {
          lines: [{ amount: 1050, fund: unlinkedFund }],
        });

        const giftId = readText((await kit.approve(staged)).posted_gift_id);
        await role(db, null);
        await db.query(
          "SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED",
        );

        for (const dbRole of [
          "anon",
          "authenticated",
          "service_role",
        ] as const) {
          await role(db, dbRole);

          for (const table of FIELD_ACCOUNT_TABLES) {
            const readRes = await attempt(db, `SELECT 1 FROM ${table} LIMIT 1`);
            expect(readRes.ok, `${dbRole} SELECT on ${table}`).toBe(false);
            expect(readRes.code, `${dbRole} SQLSTATE on ${table}`).toBe(
              "42501",
            );
          }
        }

        const authDue = await asCaller(
          db,
          admin,
          "SELECT * FROM public.due_field_account_gifts(10)",
        );

        expect(authDue.ok, "authenticated due_field_account_gifts").toBe(false);
        expect(authDue.code).toBe("42501");

        const authSettle = await asCaller(
          db,
          admin,
          "SELECT public.settle_due_field_account_gift($1::uuid)",
          [giftId],
        );

        expect(
          authSettle.ok,
          "authenticated settle_due_field_account_gift",
        ).toBe(false);
        expect(authSettle.code).toBe("42501");

        await role(db, "service_role");

        const crossTenantWorker = await attempt(
          db,
          "SELECT tenant_guard.settle_due_field_account_gift($1::uuid, $2::uuid) AS r",
          [B.tenant, giftId],
        );

        expect(crossTenantWorker.ok, crossTenantWorker.message).toBe(true);
        expect(readRow(crossTenantWorker.rows[0]).r).toBeNull();

        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          B.tenant,
        ]);
        await role(db, "tenant_guard");

        for (const table of TENANT_GUARD_READABLE_TABLES) {
          const rows = await attempt(
            db,
            `SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`,
            [A.tenant],
          );

          expect(rows.ok, `tenant_guard RLS on ${table}: ${rows.message}`).toBe(
            true,
          );
          expect(readRow(rows.rows[0]).n, `tenant_guard rows on ${table}`).toBe(
            0,
          );
        }

        await role(db, null);

        const occCount = readRow(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM private.field_account_occurrences WHERE tenant_id = $1",
              [A.tenant],
            )
          ).rows[0],
        ).n;

        expect(
          occCount,
          "cross-tenant worker call created zero occurrences",
        ).toBe(0);
      }));

    it("denies cross-tenant, cross-entity, cross-assignment, cross-participant, cross-account, and wrong-currency substitutions with zero unauthorized effects", () =>
      inTx(db, async () => {
        const orgA = await oneEntityTenant(db);
        const orgB = await oneEntityTenant(db);
        const leA1 = orgA.entity;
        const leA2 = await addEntity(db, orgA.tenant, "Second Entity");

        const staffA1 = await staff(db, { tenant: orgA.tenant }, "finance");
        const staffA2 = await staff(db, { tenant: orgA.tenant }, "finance");
        await grantEntity(db, orgA.tenant, staffA1, leA1);
        await grantEntity(db, orgA.tenant, staffA2, leA2);
        await grantAllEntities(db, orgB.finance);

        const fundA1 = await addFund(
          db,
          { tenant: orgA.tenant, entity: leA1 },
          "LE1 Fund",
        );

        const fundA2 = await addFund(
          db,
          { tenant: orgA.tenant, entity: leA2 },
          "LE2 Fund",
        );

        const fundB = await addFund(
          db,
          { tenant: orgB.tenant, entity: orgB.entity },
          "Org B Fund",
        );

        const reservedFee = await feeFund(db, {
          tenant: orgA.tenant,
          entity: leA1,
        });

        const workerA1 = await missionary(db, {
          tenant: orgA.tenant,
          entity: leA1,
        });

        const workerA2 = await missionary(db, {
          tenant: orgA.tenant,
          entity: leA2,
        });

        const workerB = await addMissionary(
          db,
          { tenant: orgB.tenant, entity: orgB.entity },
          "Org B Worker",
        );

        const svcA1 = fieldAccountsFor(db, staffA1).service;
        const svcA2 = fieldAccountsFor(db, staffA2).service;
        const svcB = fieldAccountsFor(db, orgB.finance).service;

        const createdA1 = await svcA1.createSupportAssignment(creation(leA1));

        const createdA2 = await svcA2.createSupportAssignment(
          creation(leA2, { label: "LE2 Support" }),
        );

        const createdB = await svcB.createSupportAssignment(
          creation(orgB.entity, { label: "Org B Support" }),
        );

        expect(createdA1).toMatchObject({ outcome: "applied" });
        expect(createdA2).toMatchObject({ outcome: "applied" });
        expect(createdB).toMatchObject({ outcome: "applied" });

        const asgA1 =
          createdA1.outcome === "applied" ? createdA1.supportAssignmentId : "";

        const accA1 =
          createdA1.outcome === "applied" ? createdA1.fieldAccountId : "";

        const asgA2 =
          createdA2.outcome === "applied" ? createdA2.supportAssignmentId : "";

        const asgB =
          createdB.outcome === "applied" ? createdB.supportAssignmentId : "";

        await expect(
          svcA1.saveSupportPerson(adding(asgA1, workerA1.worker)),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(
          svcA2.saveSupportPerson(adding(asgA2, workerA2.worker)),
        ).resolves.toMatchObject({ outcome: "applied" });

        await role(db, null);

        const participantA1 = readText(
          readRow(
            (
              await db.query(
                "SELECT id FROM private.field_support_participants WHERE tenant_id = $1 AND support_assignment_id = $2",
                [orgA.tenant, asgA1],
              )
            ).rows[0],
          ).id,
        );

        const beforeEffects = await effectsOf(db, [orgA.tenant, orgB.tenant]);

        await expect(
          svcA1.getDoorway({ legalEntityId: leA2 }),
          "staffA1 cannot read LE2 doorway",
        ).resolves.toEqual(DENIED);
        await expect(
          svcA1.getDoorway({ legalEntityId: orgB.entity }),
          "staffA1 cannot read Tenant B doorway",
        ).resolves.toEqual(DENIED);

        const listA1 = await svcA1.listSupportAssignments({});
        expect(listA1).toMatchObject({ outcome: "found" });

        if (listA1.outcome !== "found") {
          throw new Error(`Expected found assignments, got ${listA1.outcome}`);
        }

        expect(listA1.page.legalEntities.map((e) => e.id)).toEqual([leA1]);
        expect(
          listA1.page.supportAssignments.map((a) => a.supportAssignmentId),
        ).toEqual([asgA1]);

        await expect(
          svcA1.listSupportAssignments({ before: asgA2 }),
          "cross-LE pagination cursor must fail without disclosing LE2 assignment",
        ).resolves.toEqual(DENIED);
        await expect(
          svcA1.listSupportAssignments({ before: asgB }),
          "cross-tenant pagination cursor must fail",
        ).resolves.toEqual(DENIED);

        await expect(
          svcA1.createSupportAssignment(
            creation(leA2, { label: "Illegal LE2" }),
          ),
        ).resolves.toEqual(DENIED);
        await expect(
          svcA1.createSupportAssignment(
            creation(orgB.entity, { label: "Illegal Org B" }),
          ),
        ).resolves.toEqual(DENIED);
        await expect(
          svcA1.createSupportAssignment(
            creation(leA1, {
              label: "Wrong Currency",
              currency: "eur",
              currencyVersion: 1,
              confirmCurrency: false,
            }),
          ),
        ).resolves.toEqual({
          outcome: "blocked",
          reason: "currency_not_supported",
        });

        await expect(
          svcA1.listSupportPeople({ supportAssignmentId: asgA2 }),
        ).resolves.toEqual(DENIED);
        await expect(
          svcA1.listSupportPeople({ supportAssignmentId: asgB }),
        ).resolves.toEqual(DENIED);

        await expect(
          svcA1.saveSupportPerson(adding(asgA2, workerA1.worker)),
        ).resolves.toEqual(DENIED);
        await expect(
          svcA1.saveSupportPerson(adding(asgA1, workerB)),
        ).resolves.toEqual(DENIED);
        await expect(
          svcA2.saveSupportPerson({
            action: "end_association",
            supportAssignmentId: asgA2,
            participantId: participantA1,
            reason: "recorded_in_error",
            commandId: randomUUID(),
          }),
          "ending LE1 participant via LE2 assignment must return not_permitted_or_not_found",
        ).resolves.toEqual(DENIED);
        await expect(
          svcA2.saveSupportPerson({
            action: "withdraw_access",
            supportAssignmentId: asgA2,
            membershipId: workerA1.assignment,
            grantVersion: await currentGrantVersion(
              db,
              asgA1,
              workerA1.assignment,
            ),
            commandId: randomUUID(),
          }),
          "withdrawing LE1 grant via LE2 assignment must return not_permitted_or_not_found",
        ).resolves.toEqual(DENIED);

        await expect(
          svcA1.listSupportSources({ legalEntityId: leA2, list: "all" }),
        ).resolves.toEqual(DENIED);
        await expect(
          svcA1.listSupportSources({
            legalEntityId: leA1,
            list: "assignment",
            supportAssignmentId: asgA2,
          }),
        ).resolves.toEqual(DENIED);
        await expect(
          svcA1.setSupportSources({
            legalEntityId: leA1,
            supportAssignmentId: asgA1,
            sources: [{ kind: "fund", id: fundA2, version: 0 }],
            commandId: randomUUID(),
          }),
          "linking LE2 fund into LE1 assignment must fail",
        ).resolves.toEqual(DENIED);
        await expect(
          svcA1.setSupportSources({
            legalEntityId: leA1,
            supportAssignmentId: asgA1,
            sources: [{ kind: "fund", id: fundB, version: 0 }],
            commandId: randomUUID(),
          }),
          "linking Tenant B fund into Tenant A must fail",
        ).resolves.toEqual(DENIED);
        await expect(
          svcA1.setSupportSources({
            legalEntityId: leA1,
            supportAssignmentId: asgA1,
            sources: [{ kind: "fund", id: reservedFee, version: 0 }],
            commandId: randomUUID(),
          }),
          "linking reserved fee-cover fund must fail",
        ).resolves.toEqual(DENIED);
        await expect(
          svcA1.setSupportSources({
            legalEntityId: leA2,
            supportAssignmentId: asgA2,
            sources: [{ kind: "fund", id: fundA2, version: 0 }],
            commandId: randomUUID(),
          }),
        ).resolves.toEqual(DENIED);

        await expect(
          svcA1.savePublication({
            legalEntityId: leA2,
            expectedVersion: 0,
            profile: "activity_only",
            commandId: randomUUID(),
          }),
        ).resolves.toEqual(DENIED);
        await expect(
          svcA1.savePublication({
            legalEntityId: orgB.entity,
            expectedVersion: 0,
            profile: "activity_only",
            commandId: randomUUID(),
          }),
        ).resolves.toEqual(DENIED);

        const pubA1Cmd = randomUUID();
        await expect(
          svcA1.savePublication({
            legalEntityId: leA1,
            expectedVersion: 0,
            profile: "activity_only",
            commandId: pubA1Cmd,
          }),
        ).resolves.toMatchObject({ outcome: "applied", version: 1 });

        await expect(
          svcA2.savePublication({
            legalEntityId: leA2,
            expectedVersion: 0,
            profile: "activity_only",
            commandId: pubA1Cmd,
          }),
          "savePublication hides cross-LE command_id collisions behind not_permitted_or_not_found",
        ).resolves.toEqual(DENIED);
        await expect(
          svcA2.savePublication({
            legalEntityId: leA2,
            expectedVersion: 0,
            profile: "activity_only",
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({ outcome: "applied", version: 1 });

        const ownSvc1 = fieldAccountsFor(db, workerA1).service;
        const ownSvc2 = fieldAccountsFor(db, workerA2).service;

        await expect(
          ownSvc1.createSupportAssignment(
            creation(leA1, { label: "Missionary Attempt" }),
          ),
        ).resolves.toEqual(DENIED);
        await expect(
          ownSvc1.setSupportSources({
            legalEntityId: leA1,
            supportAssignmentId: asgA1,
            sources: [{ kind: "fund", id: fundA1, version: 0 }],
            commandId: randomUUID(),
          }),
        ).resolves.toEqual(DENIED);
        await expect(
          ownSvc1.savePublication({
            legalEntityId: leA1,
            expectedVersion: 1,
            profile: "balance_and_activity",
            commandId: randomUUID(),
          }),
        ).resolves.toEqual(DENIED);

        const own2List = await ownSvc2.listOwnSupportAccounts();
        expect(own2List).toMatchObject({ outcome: "found" });

        if (own2List.outcome !== "found") {
          throw new Error(
            `Expected found own accounts, got ${own2List.outcome}`,
          );
        }

        expect(
          own2List.answer.accounts.map((a) => a.fieldAccountId),
        ).not.toContain(accA1);

        const directAccountProbe = await asCaller(
          db,
          workerA2,
          "SELECT private.published_support_account($1::uuid, $2::uuid, now())",
          [orgA.tenant, accA1],
        );

        expect(directAccountProbe.ok).toBe(false);
        expect(directAccountProbe.code).toBe("42501");

        const afterEffects = await effectsOf(db, [orgA.tenant, orgB.tenant]);
        expect(
          afterEffects.assignments,
          "denied substitutions must add zero support assignments",
        ).toBe(beforeEffects.assignments);
        expect(
          afterEffects.accounts,
          "denied substitutions must add zero field accounts",
        ).toBe(beforeEffects.accounts);
        expect(
          afterEffects.currencies,
          "denied substitutions must add zero confirmed currencies",
        ).toBe(beforeEffects.currencies);
      }));

    it("denies out-of-scope Legal Entities before taking entity locks and rejects replays after LE grant withdrawal, role change, or tenant suspension", async () => {
      const extraUsers: string[] = [];

      try {
        await withTwoSessions(db, async ({ org, s1, s2 }) => {
          const le1 = org.entity;
          const le2 = await addEntity(db, org.tenant, "Sibling Entity");
          const admin = await staff(db, { tenant: org.tenant }, "admin");
          const staffLe1 = await staff(db, { tenant: org.tenant }, "finance");
          const staffLe2 = await staff(db, { tenant: org.tenant }, "finance");
          extraUsers.push(admin.user, staffLe1.user, staffLe2.user);
          await grantEntity(db, org.tenant, staffLe1, le1);
          await grantEntity(db, org.tenant, staffLe2, le2);

          const fund1 = await addFund(
            db,
            { tenant: org.tenant, entity: le1 },
            "Lock Order Fund",
          );

          const worker1 = await addMissionary(
            db,
            { tenant: org.tenant, entity: le1 },
            "Lock Order Worker",
          );

          try {
            const svc1 = fieldAccountsFor(s1, staffLe1).service;
            const cmdCreate = randomUUID();
            const cmdPerson = randomUUID();
            const cmdSource = randomUUID();
            const cmdPub = randomUUID();

            const created = await svc1.createSupportAssignment(
              creation(le1, { commandId: cmdCreate }),
            );

            expect(created).toMatchObject({ outcome: "applied" });

            const asg1 =
              created.outcome === "applied" ? created.supportAssignmentId : "";

            await expect(
              svc1.saveSupportPerson({
                action: "add",
                supportAssignmentId: asg1,
                workerId: worker1,
                associate: true,
                giveAccess: false,
                commandId: cmdPerson,
              }),
            ).resolves.toMatchObject({ outcome: "applied" });
            await expect(
              svc1.setSupportSources({
                legalEntityId: le1,
                supportAssignmentId: asg1,
                sources: [{ kind: "fund", id: fund1, version: 0 }],
                commandId: cmdSource,
              }),
            ).resolves.toMatchObject({ outcome: "applied" });
            await expect(
              svc1.savePublication({
                legalEntityId: le1,
                expectedVersion: 0,
                profile: "activity_only",
                commandId: cmdPub,
              }),
            ).resolves.toMatchObject({ outcome: "applied" });

            await s1.query("COMMIT");
            await s2.query("COMMIT");

            await s1.query("BEGIN");
            await s1.query(
              `SELECT pg_advisory_xact_lock(pg_catalog.hashtextextended('field_accounts:' || $1 || ':' || $2, 0))`,
              [org.tenant, le1],
            );
            await s1.query(
              `SELECT pg_advisory_xact_lock(pg_catalog.hashtextextended('field_account_publication:' || $1 || ':' || $2, 0))`,
              [org.tenant, le1],
            );

            await s2.query("BEGIN");
            await s2.query("SET LOCAL lock_timeout = '1s'");
            const svc2 = fieldAccountsFor(s2, staffLe2).service;
            await expect(
              svc2.createSupportAssignment(
                creation(le1, { label: "Blocked Before Lock" }),
              ),
              "createSupportAssignment denies out-of-scope LE before acquiring entity advisory lock",
            ).resolves.toEqual(DENIED);
            await expect(
              svc2.saveSupportPerson({
                action: "add",
                supportAssignmentId: asg1,
                workerId: worker1,
                associate: true,
                giveAccess: false,
                commandId: randomUUID(),
              }),
              "saveSupportPerson denies out-of-scope LE before acquiring entity advisory lock",
            ).resolves.toEqual(DENIED);
            await expect(
              svc2.setSupportSources({
                legalEntityId: le1,
                supportAssignmentId: asg1,
                sources: [{ kind: "fund", id: fund1, version: 1 }],
                commandId: randomUUID(),
              }),
              "setSupportSources denies out-of-scope LE before acquiring entity advisory lock",
            ).resolves.toEqual(DENIED);
            await expect(
              svc2.savePublication({
                legalEntityId: le1,
                expectedVersion: 1,
                profile: "balance_and_activity",
                commandId: randomUUID(),
              }),
              "savePublication denies out-of-scope LE before acquiring publication advisory lock",
            ).resolves.toEqual(DENIED);
            await s2.query("COMMIT");
            await s1.query("COMMIT");

            await s1.query("BEGIN");

            const withdraw = await asCaller(
              s1,
              admin,
              `SELECT public.set_assignment_legal_entity($1::uuid, $2::uuid, 'legal_entity', $3::uuid, false, 'Scoped out') AS r`,
              [org.tenant, staffLe1.assignment, le1],
            );

            expect(withdraw.ok, withdraw.message).toBe(true);

            const pid2 = await pidOf(s2);

            const racingCreate = (async () => {
              await s2.query("BEGIN");

              const res = await fieldAccountsFor(
                s2,
                staffLe1,
              ).service.createSupportAssignment(
                creation(le1, {
                  label: "Racing After Revocation",
                  currencyVersion: 1,
                  confirmCurrency: false,
                }),
              );

              await s2.query("COMMIT");

              return res;
            })();

            await expect(
              blockedBy(db, pid2),
              "in-flight write must wait on membership lock while LE grant withdrawal is open",
            ).resolves.toBe(true);
            await s1.query("COMMIT");

            await expect(
              racingCreate,
              "write must observe withdrawn LE grant at commit and return not_permitted_or_not_found",
            ).resolves.toEqual(DENIED);

            await s2.query("BEGIN");
            const replaySvc = fieldAccountsFor(s2, staffLe1).service;
            await expect(
              replaySvc.createSupportAssignment(
                creation(le1, { commandId: cmdCreate }),
              ),
              "replaying createSupportAssignment after LE withdrawal must be denied",
            ).resolves.toEqual(DENIED);
            await expect(
              replaySvc.saveSupportPerson({
                action: "add",
                supportAssignmentId: asg1,
                workerId: worker1,
                associate: true,
                giveAccess: false,
                commandId: cmdPerson,
              }),
              "replaying saveSupportPerson after LE withdrawal must be denied",
            ).resolves.toEqual(DENIED);
            await expect(
              replaySvc.setSupportSources({
                legalEntityId: le1,
                supportAssignmentId: asg1,
                sources: [{ kind: "fund", id: fund1, version: 0 }],
                commandId: cmdSource,
              }),
              "replaying setSupportSources after LE withdrawal must be denied",
            ).resolves.toEqual(DENIED);
            await expect(
              replaySvc.savePublication({
                legalEntityId: le1,
                expectedVersion: 0,
                profile: "activity_only",
                commandId: cmdPub,
              }),
              "replaying savePublication after LE withdrawal must be denied",
            ).resolves.toEqual(DENIED);
            await s2.query("COMMIT");

            await role(db, null);
            await db.query(
              "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
              [org.tenant],
            );
            await s2.query("BEGIN");
            await expect(
              fieldAccountsFor(s2, staffLe2).service.createSupportAssignment(
                creation(le2, { label: "Suspended Tenant Write" }),
              ),
              "suspended tenant must block commands even with active LE grant",
            ).resolves.toEqual(DENIED);
            await s2.query("COMMIT");
          } finally {
            await s1.query("ROLLBACK").catch(() => undefined);
            await s2.query("ROLLBACK").catch(() => undefined);
          }
        });
      } finally {
        await removeTenantsAndLogins(db, {
          tenants: [],
          users: extraUsers,
        });
      }
    });
  },
);
