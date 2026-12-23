import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readColumn } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  asRoleInTx,
  caller,
  eveOrg,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/eve-human-commands-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies its database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("Eve GitHub approval consumption", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("reports only the matching approval consumed by this allowed decision", () =>
    inTx(db, async () => {
      const tenant = await eveOrg(db, "GitHub policy");
      const other = await eveOrg(db, "other GitHub policy");
      const actor = await caller(db, tenant, "admin");
      const approvalId = randomUUID();
      const target = "github_operation:fixture";
      await db.query(`UPDATE public.eve_governance_state
        SET release_enabled = true, emergency_off = false, policy_status = 'ready',
            kill_switch_state = kill_switch_state ||
              '{"all_automation":false,"production_writes":false,"github_actions":false,"force_approval":false}'::jsonb
        WHERE id = 'global'`);
      await db.query(`UPDATE public.eve_approval_policies SET operational_mode = 'allow'
        WHERE trust_zone = 'engineering'`);
      await db.query(
        `INSERT INTO public.eve_action_approvals
           (id, tenant_id, action_id, target_key, trust_zone, approval_level, status,
            requested_by_profile_id, decided_by_profile_id)
         VALUES ($1, $2, 'engineering.github_operation.write', $3, 'engineering', 'zone',
                 'approved', $4, $4)`,
        [approvalId, tenant, target, actor.user],
      );

      async function consult(id: string | null) {
        const answer = await asRoleInTx(
          db,
          "service_role",
          `SELECT public.consult_eve_approval_budget_policy(
            'engineering.github_operation.write', $1, $2, $3, $4,
            'fixture[bot]', $5, 'super_admin', $6, 'github_sender', 'github:42'
          ) AS policy`,
          [target, id, randomUUID(), randomUUID(), actor.user, tenant],
        );

        expect(answer.ok, answer.message).toBe(true);

        return readColumn(answer.rows[0], "policy");
      }

      const ordinary = await consult(null);
      expect(ordinary).toMatchObject({ decision: "allow" });
      expect(ordinary).not.toHaveProperty("consumedApprovalId");

      for (const [column, value] of [
        ["tenant_id", other],
        ["action_id", "engineering.review_artifact.write"],
        ["target_key", "github_operation:other"],
        ["status", "pending"],
        ["status", "denied"],
        ["expires_at", "now"],
        ["used_at", "now"],
      ] as const) {
        await db.query("SAVEPOINT different_approval");
        await db.query(
          `UPDATE public.eve_action_approvals SET ${column} = $1 WHERE id = $2`,
          [value, approvalId],
        );
        const policy = await consult(approvalId);
        expect(policy, column).not.toHaveProperty("consumedApprovalId");
        await db.query("ROLLBACK TO SAVEPOINT different_approval");
      }

      await db.query("SAVEPOINT exhausted_budget");
      await db.query(`UPDATE public.eve_operational_budgets SET max_requests = 0
        WHERE scope_type = 'expensive_feature' AND scope_id = 'github-operator'`);
      const paused = await consult(approvalId);
      expect(paused).toMatchObject({
        decision: "pause",
        reason: "budget_exhausted",
      });
      expect(paused).not.toHaveProperty("consumedApprovalId");
      await db.query("ROLLBACK TO SAVEPOINT exhausted_budget");

      await expect(consult(approvalId)).resolves.toMatchObject({
        decision: "allow",
        consumedApprovalId: approvalId,
      });
      const reused = await consult(approvalId);
      expect(reused).not.toHaveProperty("consumedApprovalId");
    }));
});
