import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import { GET } from "../../../../packages/api/src/admin/accounting";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  inTx,
  launch,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import { readRows } from "../issue-2681/postgres-result";
import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import {
  addEntity,
  callDoorway,
  callerOf,
  oneEntityTenant,
  serviceFor,
} from "./accounting-doorway-harness";
import {
  FAMILIES,
  FAMILY_NAMES,
  admissionOf,
  admissions,
  allDarkBut,
  declare,
  hoursFromNow,
  rowCounts,
  seedTodaysRecords,
  trailOf,
  tryDeclare,
  withCommittedReadyFamily,
} from "./accounting-source-readiness-harness";
import type {
  CommittedFixtures,
  Declaration,
  Family,
} from "./accounting-source-readiness-harness";

const TRAIL = "private.accounting_source_readiness_changes";

const committed: CommittedFixtures = { tenants: [], users: [] };

async function shownTo(db: Client, who: Staff) {
  const answer = await serviceFor(db, who).service.getReadyForAccounting({});

  if (answer.outcome !== "found") {
    throw new Error(`Expected the doorway, got ${answer.outcome}`);
  }

  return Object.fromEntries(
    answer.doorway.sources.map(({ source, status }) => [source, status]),
  );
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1042: source families stay dark on their own, on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    let signedIn: Staff | null = null;

    const caller = staffRequests("caller-token", async (url, request) => {
      if (!signedIn) {
        throw new Error("Select a staff member first");
      }

      const who = signedIn;

      return await staffRpc(
        url,
        request,
        who.user,
        who.tenant,
        async (name, args) => await callDoorway(db, who, name, args),
      );
    });

    beforeAll(() => db.connect());

    afterAll(async () => {
      try {
        await removeTenantsAndLogins(db, committed);
        assert.deepEqual(await leftovers(db, committed), {});
        assert.deepEqual((await foreignKeyOrphans(db)).orphans, []);
      } finally {
        await db.end();
      }
    });

    it("starts with no readiness record in any organization", async () => {
      await inTx(db, async () => {
        await role(db, null);
        expect((await db.query(`SELECT 1 FROM ${TRAIL}`)).rowCount).toBe(0);
      });
    });

    it("keeps the doorway working with every producer absent, and shows that no family is ready", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        await expect(shownTo(db, org.finance)).resolves.toEqual(allDarkBut());
        await expect(admissions(db, org)).resolves.toEqual(allDarkBut());
        await expect(
          serviceFor(db, org.finance).service.startSetup({
            expectedRevision: 0,
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({ outcome: "applied" });
      });
    });

    it.each(FAMILY_NAMES)(
      "lets only %s through when it alone is ready",
      async (family) => {
        await inTx(db, async () => {
          const org = await oneEntityTenant(db);
          await declare(db, org, family);
          const only = allDarkBut({ [family]: "ready" });
          await expect(shownTo(db, org.finance)).resolves.toEqual(only);
          await expect(admissions(db, org)).resolves.toEqual(only);

          for (const occurrence of FAMILIES[family].occurrences) {
            await expect(
              admissionOf(db, org, { family, occurrence }),
              occurrence,
            ).resolves.toBe("ready");
          }
        });
      },
    );

    it.each<[string, Declaration]>([
      ["disabled", { enabled: false, reason: "fault_found" }],
      ["contract_unsupported", { version: 2, reason: "contract_changed" }],
      ["entity_not_attributed", { attributed: false }],
      [
        "evidence_stale",
        { provedAt: hoursFromNow(-48), validUntil: hoursFromNow(-24) },
      ],
    ])(
      "answers %s for each family alone, writes nothing, and leaves the ready ones usable",
      async (reason, given) => {
        await inTx(db, async () => {
          const org = await oneEntityTenant(db);

          for (const family of FAMILY_NAMES) {
            await declare(db, org, family);
          }

          for (const family of FAMILY_NAMES) {
            await declare(db, org, family, { expectedRevision: 1, ...given });

            const answer = {
              posted_contributions: "ready",
              credit_adjustments: "ready",
              deposit_groups: "ready",
              expense_handoffs: "ready",
              [family]: reason,
            };

            const before = await rowCounts(db);
            await expect(admissions(db, org)).resolves.toEqual(answer);
            await expect(rowCounts(db)).resolves.toEqual(before);
            await expect(shownTo(db, org.finance)).resolves.toEqual(answer);

            await declare(db, org, family, {
              expectedRevision: 2,
              reason: "evidence_renewed",
            });
            await expect(admissionOf(db, org, { family })).resolves.toBe(
              "ready",
            );
          }
        });
      },
    );

    it("goes dark by itself when the evidence runs out", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        await declare(db, org, "deposit_groups", {
          validUntil: new Date(Date.now() + 1500).toISOString(),
        });
        await expect(
          admissionOf(db, org, { family: "deposit_groups" }),
        ).resolves.toBe("ready");
        await db.query("SELECT pg_sleep(1.6)");
        await expect(
          admissionOf(db, org, { family: "deposit_groups" }),
        ).resolves.toBe("evidence_stale");
      });
    });

    it("refuses every unknown family, occurrence and version, with every family ready and nothing written", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);

        for (const family of FAMILY_NAMES) {
          await declare(db, org, family);
        }

        const before = await rowCounts(db);

        for (const family of [
          null,
          "",
          "other",
          "generic",
          "POSTED_CONTRIBUTIONS",
          "support_reallocation",
          "organization_support_cost",
          "noncash_disposition",
          "compensation_handoff",
          "giving_reconciliation_runs",
          "contribution_operation_batches",
          "' OR 1=1 --",
        ]) {
          await expect(
            admissionOf(db, org, { family }),
            String(family),
          ).resolves.toBe("source_family_unknown");
        }

        for (const occurrence of [
          null,
          "",
          "other",
          "claimant_repayment_requirement",
          "reimbursement_handoff_package",
          "posted_contribution",
          "phase21_d16.expense_advance_return@2",
        ]) {
          await expect(
            admissionOf(db, org, { family: "expense_handoffs", occurrence }),
            String(occurrence),
          ).resolves.toBe("occurrence_unknown");
        }

        for (const version of [null, 0, 2]) {
          await expect(
            admissionOf(db, org, { family: "posted_contributions", version }),
            String(version),
          ).resolves.toBe("contract_unsupported");
        }

        await expect(rowCounts(db)).resolves.toEqual(before);
      });
    });

    it("lets a producer offer some occurrence types and keeps the rest dark", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        await declare(db, org, "expense_handoffs", {
          occurrences: ["reimbursement_obligation_approved"],
        });
        await expect(shownTo(db, org.finance)).resolves.toEqual(
          allDarkBut({ expense_handoffs: "partly_ready" }),
        );

        for (const occurrence of FAMILIES.expense_handoffs.occurrences) {
          await expect(
            admissionOf(db, org, { family: "expense_handoffs", occurrence }),
            occurrence,
          ).resolves.toBe(
            occurrence === "reimbursement_obligation_approved"
              ? "ready"
              : "occurrence_not_offered",
          );
        }

        await declare(db, org, "expense_handoffs", {
          expectedRevision: 1,
          occurrences: FAMILIES.expense_handoffs.occurrences.map(
            () => "reimbursement_obligation_approved",
          ),
        });
        await expect(shownTo(db, org.finance)).resolves.toEqual(
          allDarkBut({ expense_handoffs: "partly_ready" }),
        );
      });
    });

    it("gives one organization's or one entity's readiness to no other", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const other = await oneEntityTenant(db);
        await serviceFor(db, org.finance).service.startSetup({
          expectedRevision: 0,
          commandId: randomUUID(),
        });

        const second = {
          tenant: org.tenant,
          entity: await addEntity(db, org.tenant),
        };

        await declare(db, second, "deposit_groups");
        await expect(admissions(db, org)).resolves.toEqual(allDarkBut());
        await expect(admissions(db, other)).resolves.toEqual(allDarkBut());
        await expect(admissions(db, second)).resolves.toEqual(
          allDarkBut({ deposit_groups: "ready" }),
        );
        await expect(shownTo(db, org.finance)).resolves.toEqual(allDarkBut());
        await expect(
          serviceFor(db, org.finance).service.getReadyForAccounting({
            legalEntityId: second.entity,
          }),
        ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });

        await expect(
          admissions(db, { tenant: other.tenant, entity: second.entity }),
        ).resolves.toEqual(allDarkBut());

        const crossed = await tryDeclare(
          db,
          { tenant: other.tenant, entity: second.entity },
          "deposit_groups",
        );

        expect(crossed.code).toBe("23503");
      });
    });

    it("shows the guard no other organization's record, even when asked for it by name", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const other = await oneEntityTenant(db);
        await declare(db, other, "deposit_groups");
        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);
        await role(db, "tenant_guard");

        const { rows } = await db.query(
          "SELECT private.accounting_source_admission($1, $2, 'deposit_groups', 1, 'frozen_deposit_group') AS r",
          [other.tenant, other.entity],
        );

        expect(rows).toEqual([{ r: "not_recorded" }]);
        expect((await db.query(`SELECT 1 FROM ${TRAIL}`)).rowCount).toBe(0);
      });
    });

    it("tells the guard which environment this is, without any reach into the platform's schema", async () => {
      await inTx(db, async () => {
        const { rows } = await db.query(
          `SELECT has_schema_privilege('tenant_guard', 'platform', 'USAGE') AS schema,
                  has_table_privilege('tenant_guard', 'platform.environment',
                    'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                    OR has_any_column_privilege('tenant_guard', 'platform.environment',
                         'SELECT, INSERT, UPDATE, REFERENCES') AS marker,
                  (SELECT count(*)::int FROM pg_proc AS p
                    WHERE p.pronamespace = 'platform'::regnamespace
                      AND has_function_privilege('tenant_guard', p.oid, 'EXECUTE')) AS functions,
                  (SELECT count(*)::int FROM pg_policy AS p
                    WHERE p.polrelid = 'platform.environment'::regclass) AS policies`,
        );

        expect(rows).toEqual([
          { schema: false, marker: false, functions: 0, policies: 0 },
        ]);
        await role(db, "tenant_guard");
        await expect(
          db.query("SELECT private.accounting_environment() AS kind"),
        ).resolves.toMatchObject({ rows: [{ kind: "disposable" }] });
      });

      for (const name of ["anon", "authenticated", "service_role"]) {
        const { rows } = await db.query(
          "SELECT has_function_privilege($1, 'private.accounting_environment()', 'EXECUTE') AS may",
          [name],
        );

        expect(rows, name).toEqual([{ may: false }]);
      }
    });

    it("does not count a record made in another environment", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        await declare(db, org, "deposit_groups");
        await db.query("UPDATE platform.environment SET kind = 'production'");
        await expect(admissions(db, org)).resolves.toEqual(allDarkBut());
        await declare(db, org, "deposit_groups", { expectedRevision: 1 });
        await expect(admissions(db, org)).resolves.toEqual(
          allDarkBut({ deposit_groups: "ready" }),
        );
      });
    });

    it("never takes today's gifts, posted entries, receipts, reconciliation runs or batches as a source", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        await expect(seedTodaysRecords(db, org)).resolves.toBe(5);
        await expect(shownTo(db, org.finance)).resolves.toEqual(allDarkBut());
        await expect(admissions(db, org)).resolves.toEqual(allDarkBut());
        await expect(trailOf(db, org)).resolves.toEqual([]);
      });
    });

    it("keeps every change in order, with what made it and why, and refuses a change made from an old revision", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        await expect(declare(db, org, "deposit_groups")).resolves.toEqual({
          outcome: "applied",
          revision: 1,
        });
        await declare(db, org, "deposit_groups", {
          expectedRevision: 1,
          enabled: false,
          evidence: "b".repeat(64),
          reason: "fault_found",
          by: "fixture.incident",
        });

        for (const expectedRevision of [0, 1, 3]) {
          await expect(
            declare(db, org, "deposit_groups", { expectedRevision }),
          ).resolves.toEqual({ outcome: "stale", revision: 2 });
        }

        const same = {
          source_family: "deposit_groups",
          environment: "disposable",
          contract_version: 1,
        };

        await expect(trailOf(db, org)).resolves.toEqual([
          {
            ...same,
            revision: 1,
            is_enabled: true,
            evidence_sha256: "a".repeat(64),
            change_reason: "contract_certified",
            recorded_by: "fixture.source_owner",
          },
          {
            ...same,
            revision: 2,
            is_enabled: false,
            evidence_sha256: "b".repeat(64),
            change_reason: "fault_found",
            recorded_by: "fixture.incident",
          },
        ]);
      });
    });

    it("refuses to change, delete or empty the trail, even for the table owner", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        await declare(db, org, "deposit_groups");

        for (const mode of ["origin", "replica"]) {
          await role(db, null);
          await db.query(`SET LOCAL session_replication_role = ${mode}`);

          for (const sql of [
            `UPDATE ${TRAIL} SET is_enabled = false`,
            `DELETE FROM ${TRAIL}`,
            `TRUNCATE ${TRAIL}`,
          ]) {
            expect((await attempt(db, sql)).code, `${mode}: ${sql}`).toBe(
              "23514",
            );
          }
        }

        await expect(trailOf(db, org)).resolves.toHaveLength(1);
      });
    });

    it.each<[string, Declaration, string]>([
      ["another producer's name", { owner: "contributions" }, "22023"],
      [
        "an occurrence outside the family",
        { occurrences: ["frozen_deposit_group", "other"] },
        "22023",
      ],
      ["no occurrence", { occurrences: [] }, "23514"],
      ["evidence from the future", { provedAt: hoursFromNow(1) }, "22023"],
      [
        "evidence that ends before it starts",
        { validUntil: hoursFromNow(-2) },
        "23514",
      ],
      ["evidence that is not a digest", { evidence: "a gift of $50" }, "23514"],
      ["a reason in free text", { reason: "Ann gave $50" }, "23514"],
      ["no maker", { by: "" }, "23514"],
    ])("refuses a declaration with %s", async (_what, given, code) => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const refused = await tryDeclare(db, org, "deposit_groups", given);
        expect(refused.code).toBe(code);
        await expect(trailOf(db, org)).resolves.toEqual([]);
      });
    });

    it("lets no request role read, write or declare, the service role, an administrator and a guard without an organization included", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        await declare(db, org, "deposit_groups");

        const changes = [
          `UPDATE ${TRAIL} SET is_enabled = true`,
          `DELETE FROM ${TRAIL}`,
        ];

        for (const name of [
          "anon",
          "authenticated",
          "service_role",
          "tenant_guard",
        ]) {
          const declared = await tryDeclare(
            db,
            org,
            "posted_contributions",
            {},
            name,
          );

          expect(declared.code, name).toBe("42501");

          for (const sql of name === "tenant_guard"
            ? changes
            : [
                ...changes,
                `INSERT INTO ${TRAIL} SELECT * FROM ${TRAIL}`,
                `SELECT * FROM ${TRAIL}`,
              ]) {
            await role(db, name);
            expect((await attempt(db, sql)).code, `${name}: ${sql}`).toBe(
              "42501",
            );
          }
        }

        for (const sql of [
          `SELECT * FROM ${TRAIL}`,
          "SELECT private.accounting_source_admission(gen_random_uuid(), gen_random_uuid(), 'deposit_groups', 1, 'frozen_deposit_group')",
          "SELECT * FROM private.accounting_source_readiness(gen_random_uuid(), gen_random_uuid())",
        ]) {
          expect((await asCaller(db, org.finance, sql)).code, sql).toBe(
            "42501",
          );
        }

        await role(db, null);

        const exposed = readRows(
          (
            await db.query(
              `SELECT p.proname FROM pg_proc AS p
                WHERE p.pronamespace IN ('public'::regnamespace, 'tenant_guard'::regnamespace)
                  AND p.prosrc ~ 'record_accounting_source_readiness'`,
            )
          ).rows,
        );

        expect(exposed).toEqual([{ proname: "check_posted_gifts_contract" }]);

        const mayDeclare = readRows(
          (
            await db.query(
              `SELECT a.grantee::regrole::text AS name
                 FROM pg_proc AS p, aclexplode(p.proacl) AS a
                WHERE p.pronamespace = 'private'::regnamespace
                  AND p.proname = 'record_accounting_source_readiness'
                ORDER BY 1`,
            )
          ).rows,
        );

        expect(mayDeclare).toEqual([
          { name: "postgres" },
          { name: "tenant_guard" },
        ]);
        await expect(trailOf(db, org)).resolves.toHaveLength(1);
      });
    });

    it("gives the server route the same answers as the service, with no evidence, version or record detail", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        await declare(db, org, "credit_adjustments");

        signedIn = org.finance;
        caller.select(callerOf(org.finance, "finance"));

        const response = await GET(
          new NextRequest("https://admin.example.test/api/admin/accounting", {
            headers: caller.headers(),
          }),
        );

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toMatchObject({
          doorway: {
            sources: [
              { source: "posted_contributions", status: "not_recorded" },
              { source: "credit_adjustments", status: "ready" },
              { source: "deposit_groups", status: "not_recorded" },
              { source: "expense_handoffs", status: "not_recorded" },
            ],
          },
        });

        const { data } = await callDoorway(
          db,
          org.finance,
          "read_accounting_doorway",
          { p_tenant_id: org.tenant, p_legal_entity_id: null },
        );

        expect(JSON.stringify(data)).not.toMatch(
          /sha256|version|recorded_by|environment|phase|a{64}/u,
        );
      });
    });

    it("makes an admission wait for a change in progress and then follow it", async () => {
      const family: Family = "deposit_groups";
      await withCommittedReadyFamily(
        db,
        committed,
        family,
        async ({ org, s1, s2, pids }) => {
          await declare(s1, org, family, {
            expectedRevision: 1,
            enabled: false,
            reason: "fault_found",
          });
          const waiting = admissionOf(s2, org, { family });
          await expect(blockedBy(db, pids.s2)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toBe("disabled");
        },
      );
    });

    it("follows evidence that was renewed while it waited", async () => {
      const family: Family = "deposit_groups";
      await withCommittedReadyFamily(
        db,
        committed,
        family,
        async ({ org, s1, s2, pids }) => {
          await declare(s1, org, family, {
            expectedRevision: 1,
            enabled: false,
            reason: "fault_found",
          });
          const waiting = admissionOf(s2, org, { family });
          await expect(blockedBy(db, pids.s2)).resolves.toBe(true);
          await declare(s1, org, family, {
            expectedRevision: 2,
            provedAt: new Date().toISOString(),
            reason: "evidence_renewed",
          });
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toBe("ready");
        },
      );
    });

    it("refuses evidence that ran out while it waited", async () => {
      const family: Family = "deposit_groups";
      await withCommittedReadyFamily(
        db,
        committed,
        family,
        async ({ org, s1, s2, pids }) => {
          await declare(s1, org, family, {
            expectedRevision: 1,
            validUntil: new Date(Date.now() + 3000).toISOString(),
            reason: "evidence_renewed",
          });
          const waiting = admissionOf(s2, org, { family });
          await expect(blockedBy(db, pids.s2)).resolves.toBe(true);
          await db.query("SELECT pg_sleep(3.1)");
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toBe("evidence_stale");
        },
      );
    });

    it("refuses to answer an admission outside READ COMMITTED, where it could not follow a change it waited for", async () => {
      await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ");

      try {
        await expect(
          admissionOf(
            db,
            { tenant: randomUUID(), entity: randomUUID() },
            { family: "deposit_groups" },
          ),
        ).rejects.toMatchObject({
          code: "25001",
          message: "read_committed_required",
        });
      } finally {
        await db.query("ROLLBACK");
      }
    });

    it("holds a change back until the work that was let through has ended", async () => {
      const family: Family = "deposit_groups";
      await withCommittedReadyFamily(
        db,
        committed,
        family,
        async ({ org, s1, s2, pids }) => {
          await expect(admissionOf(s2, org, { family })).resolves.toBe("ready");

          const waiting = declare(s1, org, family, {
            expectedRevision: 1,
            enabled: false,
            reason: "fault_found",
          });

          await expect(blockedBy(db, pids.s1)).resolves.toBe(true);
          await launch(s2, "COMMIT");
          await expect(waiting).resolves.toEqual({
            outcome: "applied",
            revision: 2,
          });
        },
      );
    });
  },
);
