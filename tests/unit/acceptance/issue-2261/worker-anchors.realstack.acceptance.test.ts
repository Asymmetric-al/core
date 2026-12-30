import { randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import * as pg from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { createServiceEveAuditIdentity } from "../../../../packages/api/src/eve/audit/identity";
import { setEveKillSwitch } from "../../../../packages/api/src/eve/governance/control";
import { readInvoicePayments } from "../../../../packages/api/src/donate/recurring-operations/invoice-payments";
import {
  claimArgs,
  reportArgs,
} from "../../../../packages/api/src/donate/recurring-operations/run";
import { recurringCommand } from "../../../../packages/api/src/donate/guest/recurring-intake-handler";
import { invoiceApplyArgs } from "../../../../packages/api/src/stripe/payment-event-types";
import {
  readColumn,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import { isObject } from "../../helpers/workflow-values";
import {
  claimsOf,
  openSweep,
  withCaller,
} from "../database-guards/foreign-id-sweep";
import {
  prepareWorkerRows,
  sweepServiceWorkers,
} from "../database-guards/foreign-id-workers";
import { seededRow } from "../database-guards/foreign-id-organizations";
import { databaseRequests } from "../issue-2671/foreign-id-requests";
import {
  CORE_DONOR_NAME,
  donorAssignment,
  world,
} from "../issue-2671/n5-2-signed-in-checkout-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  apply,
  claimEvent,
  endClean,
  enqueue,
  inTx,
  lineIntake,
  paymentIntent,
  recordReference,
  role,
  seedTwoTenants,
  storeEvent,
} from "../issue-2681/wp8a-p2r2a-harness";
import { person } from "../issue-2681/wp8a-rest1-harness";
import { firstMonthlyCheckout } from "../issue-2685/monthly-checkout-fixture";

import type { Database, Json } from "@asym/database/types";

const VALID_TARGET = {
  deploymentId: "dpl_al2261",
  environment: "production",
  evalConfigRevision: "a".repeat(64),
  governanceStateVersion: 1,
  migrationVersion: "20270357475020_al2261_worker_anchors",
  modelPolicyRevision: "b".repeat(64),
  policyVersion: 1,
  revision: "c".repeat(40),
};

const T0 = 1_800_000_000;
const MONTH = 30 * 86_400;

const sid = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 20)}`;

const idOf = (
  organization: Parameters<typeof seededRow>[0],
  table: string,
  column = "id",
) => String(seededRow(organization, table)[column]);

async function asService(db: pg.Client, sql: string, params: unknown[] = []) {
  await db.query("SAVEPOINT svc_probe");

  try {
    await db.query(
      `SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true),
              set_config('request.jwt.claim.role', 'service_role', true),
              set_config('request.jwt.claim.sub', '', true),
              set_config('app.current_tenant_id', '', true)`,
    );
    await db.query("SET LOCAL ROLE service_role");
    const result = await db.query(sql, params);
    await db.query("RESET ROLE");
    await db.query("RELEASE SAVEPOINT svc_probe");

    return { ok: true as const, rows: result.rows };
  } catch (error) {
    await db.query("ROLLBACK TO SAVEPOINT svc_probe");

    const parsed = z
      .object({ code: z.string().optional(), message: z.string() })
      .parse(error);

    return {
      ok: false as const,
      code: parsed.code ?? "",
      message: parsed.message,
    };
  }
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2261 worker anchor repairs and legacy grant revocations (real database, rolled back)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    it("repair 1: record_eve_governance_decision_for_worker fills EXCLUDED.tenant_id in BEFORE INSERT, allows same-tenant updates, and refuses cross-tenant or unanchored updates with 42501", () =>
      inTx(db, async () => {
        const sweep = await openSweep(db);
        const { north, south } = sweep.organizations;
        const northProfile = idOf(north, "operator profile");
        const southProfile = idOf(south, "operator profile");
        const recordId = randomUUID();

        const first = await asService(
          db,
          "SELECT public.record_eve_governance_decision_for_worker($1::jsonb) AS ok",
          [
            JSON.stringify({
              id: recordId,
              action: "governance.check",
              target: "run-1",
              decision: "allowed",
              reason: "Initial decision",
              status: "started",
              stateVersion: 1,
              initiatedByProfileId: northProfile,
              accountableTrigger: "worker",
              summary: { phase: "start" },
            }),
          ],
        );

        expect(first.ok).toBe(true);

        const inserted = await db.query(
          "SELECT tenant_id, status, decision_reason FROM public.eve_run_summaries WHERE id = $1",
          [recordId],
        );

        expect(inserted.rows).toEqual([
          {
            tenant_id: north.side.tenant,
            status: "started",
            decision_reason: "Initial decision",
          },
        ]);

        const sameTenantUpdate = await asService(
          db,
          "SELECT public.record_eve_governance_decision_for_worker($1::jsonb) AS ok",
          [
            JSON.stringify({
              id: recordId,
              action: "governance.check",
              target: "run-1",
              decision: "allowed",
              reason: "Finished decision",
              status: "completed",
              stateVersion: 2,
              initiatedByProfileId: northProfile,
              accountableTrigger: "worker",
              summary: { phase: "done" },
            }),
          ],
        );

        expect(sameTenantUpdate.ok).toBe(true);

        const crossTenantUpdate = await asService(
          db,
          "SELECT public.record_eve_governance_decision_for_worker($1::jsonb) AS ok",
          [
            JSON.stringify({
              id: recordId,
              action: "governance.tamper",
              target: "run-1",
              decision: "blocked",
              reason: "Cross-org overwrite",
              status: "failed",
              stateVersion: 3,
              initiatedByProfileId: southProfile,
              accountableTrigger: "worker",
              summary: { tampered: true },
            }),
          ],
        );

        expect(crossTenantUpdate).toMatchObject({
          ok: false,
          code: "42501",
          message: "eve_run_summary_tenant_mismatch",
        });

        const unanchoredUpdate = await asService(
          db,
          "SELECT public.record_eve_governance_decision_for_worker($1::jsonb) AS ok",
          [
            JSON.stringify({
              id: recordId,
              action: "governance.tamper",
              target: "run-1",
              decision: "blocked",
              reason: "Missing anchor overwrite",
              status: "failed",
              stateVersion: 4,
              initiatedByProfileId: null,
              accountableTrigger: "worker",
              summary: { unanchored: true },
            }),
          ],
        );

        expect(unanchoredUpdate).toMatchObject({
          ok: false,
          code: "42501",
          message: "eve_run_summary_tenant_mismatch",
        });

        const afterRefusals = await db.query(
          "SELECT tenant_id, status, decision_reason FROM public.eve_run_summaries WHERE id = $1",
          [recordId],
        );

        expect(afterRefusals.rows).toEqual([
          {
            tenant_id: north.side.tenant,
            status: "completed",
            decision_reason: "Finished decision",
          },
        ]);

        const monitorRunId = idOf(north, "public.eve_engineering_monitor_runs");

        for (const status of ["started", "completed"]) {
          const monitorWrite = await asService(
            db,
            "SELECT public.record_eve_governance_decision_for_worker($1::jsonb) AS ok",
            [
              JSON.stringify({
                id: monitorRunId,
                action: "monitor.run",
                target: "monitor",
                decision: "allowed",
                reason: `Monitor ${status}`,
                status,
                stateVersion: 1,
                initiatedByProfileId: null,
                accountableTrigger: "schedule",
                summary: { status },
              }),
            ],
          );

          expect(monitorWrite.ok).toBe(true);
        }

        const monitorRow = await db.query(
          "SELECT tenant_id, status FROM public.eve_run_summaries WHERE id = $1",
          [monitorRunId],
        );

        expect(monitorRow.rows).toEqual([
          { tenant_id: north.side.tenant, status: "completed" },
        ]);
      }));

    it("repair 2: attest_eve_launch_runtime locks the manifest in its organization and refuses foreign or unknown manifests with P0002", () =>
      inTx(db, async () => {
        const sweep = await openSweep(db);
        const { north, south } = sweep.organizations;
        const manifestNorth = idOf(north, "public.eve_launch_manifests");
        const manifestSouth = idOf(south, "public.eve_launch_manifests");

        const own = await asService(
          db,
          "SELECT public.attest_eve_launch_runtime($1::uuid, $2::uuid, $3::uuid, $4::jsonb) AS id",
          [
            north.side.tenant,
            manifestNorth,
            north.operator.user,
            JSON.stringify(VALID_TARGET),
          ],
        );

        expect(own.ok).toBe(true);

        const foreign = await asService(
          db,
          "SELECT public.attest_eve_launch_runtime($1::uuid, $2::uuid, $3::uuid, $4::jsonb) AS id",
          [
            north.side.tenant,
            manifestSouth,
            north.operator.user,
            JSON.stringify(VALID_TARGET),
          ],
        );

        expect(foreign).toMatchObject({
          ok: false,
          code: "P0002",
          message: "missing_eve_launch_manifest",
        });

        const unknown = await asService(
          db,
          "SELECT public.attest_eve_launch_runtime($1::uuid, $2::uuid, $3::uuid, $4::jsonb) AS id",
          [
            north.side.tenant,
            randomUUID(),
            north.operator.user,
            JSON.stringify(VALID_TARGET),
          ],
        );

        expect(unknown).toMatchObject({
          ok: false,
          code: "P0002",
          message: "missing_eve_launch_manifest",
        });

        const stored = await db.query(
          "SELECT tenant_id, manifest_id FROM private.eve_launch_runtime_attestations WHERE manifest_id = $1",
          [manifestSouth],
        );

        expect(stored.rows).toEqual([]);
      }));

    it("repair 3: the seven legacy Eve governance and model-policy RPCs refuse service_role with 42501 while internal SQL callers still succeed", () =>
      inTx(db, async () => {
        const sweep = await openSweep(db);
        const { north } = sweep.organizations;
        const operatorProfile = idOf(north, "operator profile");
        const policyId = idOf(north, "public.eve_model_policies");

        const legacyCalls: [string, string, unknown[]][] = [
          [
            "set_eve_kill_switch",
            "SELECT public.set_eve_kill_switch($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
            [
              "github_actions",
              true,
              1,
              north.side.tenant,
              "service",
              operatorProfile,
              "manual",
              randomUUID(),
              "reason",
              "change",
              "decision",
            ],
          ],
          [
            "create_eve_model_policy_draft",
            "SELECT public.create_eve_model_policy_draft($1::jsonb, $2, $3, $4, $5, $6, $7, $8, $9)",
            [
              "{}",
              "draft",
              north.side.tenant,
              "service",
              operatorProfile,
              "manual",
              randomUUID(),
              "reason",
              "decision",
            ],
          ],
          [
            "evaluate_eve_model_policy_draft",
            "SELECT public.evaluate_eve_model_policy_draft($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10, $11)",
            [
              policyId,
              "passed",
              "a".repeat(64),
              "{}",
              north.side.tenant,
              "service",
              operatorProfile,
              "manual",
              randomUUID(),
              "reason",
              "decision",
            ],
          ],
          [
            "activate_eve_model_policy",
            "SELECT public.activate_eve_model_policy($1, $2, $3, $4, $5, $6, $7, $8, $9)",
            [
              policyId,
              operatorProfile,
              north.side.tenant,
              "service",
              operatorProfile,
              "manual",
              randomUUID(),
              "reason",
              "decision",
            ],
          ],
          [
            "rollback_eve_model_policy",
            "SELECT public.rollback_eve_model_policy($1, $2, $3, $4, $5, $6, $7, $8)",
            [
              policyId,
              north.side.tenant,
              "service",
              operatorProfile,
              "manual",
              randomUUID(),
              "reason",
              "decision",
            ],
          ],
          [
            "apply_eve_model_budget_override",
            "SELECT public.apply_eve_model_budget_override($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)",
            [
              randomUUID(),
              north.side.tenant,
              "global",
              "global",
              10,
              10,
              10,
              10,
              new Date(Date.now() + 3_600_000).toISOString(),
              "reason",
              north.side.tenant,
              "service",
              operatorProfile,
              "manual",
              randomUUID(),
              "reason",
              "decision",
            ],
          ],
          [
            "create_eve_model_budget_override",
            "SELECT public.create_eve_model_budget_override($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)",
            [
              north.side.tenant,
              "global",
              "global",
              10,
              10,
              10,
              10,
              new Date(Date.now() + 3_600_000).toISOString(),
              "reason",
              north.side.tenant,
              "service",
              operatorProfile,
              "manual",
              randomUUID(),
              "reason",
              "decision",
            ],
          ],
        ];

        for (const [label, sql, params] of legacyCalls) {
          const refused = await asService(db, sql, params);

          expect(refused, label).toMatchObject({ ok: false, code: "42501" });
        }

        const govVersion = await db.query(
          "SELECT state_version FROM public.eve_governance_state WHERE id = 'global'",
        );

        const expectedVersion = Number(
          readColumn(govVersion.rows[0], "state_version") ?? 1,
        );

        const operatorClaims = await claimsOf(db, "operator", north);
        await db.query("SAVEPOINT op_probe");

        try {
          await db.query(
            `SELECT set_config('request.jwt.claims', $1, true),
                    set_config('request.jwt.claim.sub', '', true),
                    set_config('request.headers', $2, true),
                    set_config('app.current_tenant_id', '', true)`,
            [
              operatorClaims,
              JSON.stringify({
                "x-asym-tenant": north.side.tenant,
                "x-asym-assignment": north.operator.assignment,
              }),
            ],
          );
          await db.query("SET LOCAL ROLE authenticated");

          const operatorSession = await db.query(
            "SELECT public.set_eve_kill_switch_for_operator($1::uuid, $2, $3, $4::bigint, $5::uuid, $6) AS r",
            [
              north.side.tenant,
              "github_actions",
              true,
              expectedVersion,
              randomUUID(),
              "AL-2261 proof",
            ],
          );

          expect(operatorSession.rows).toHaveLength(1);
          await db.query("RESET ROLE");
        } finally {
          await db.query("ROLLBACK TO SAVEPOINT op_probe");
        }
      }));

    it(
      "repair 4: donor_party_for_insert refuses service_role with 42501 while all four SQL callers (new-giver gift, recurring gift, partner, staff person) still succeed",
      () =>
        inTx(db, async () => {
          const fx = await seedTwoTenants(db);

          const direct = await asService(
            db,
            "SELECT public.donor_party_for_insert($1::uuid, NULL, 'Direct', 'direct@example.test')",
            [fx.A.tenant],
          );

          expect(direct).toMatchObject({ ok: false, code: "42501" });

          const intake = await lineIntake(db, fx.A, {
            lines: [{ amount: 5000 }],
          });

          const queued = await enqueue(db, fx.A, intake.donationId);
          expect(queued.ok, queued.message).toBe(true);
          const operationId = readRowId(queued.rows[0]);
          const pi = paymentIntent();
          await recordReference(db, intake.donationId, pi);

          const storedPayment = await storeEvent(db, fx.A, {
            type: "payment_intent.succeeded",
            pi,
            amount: 5000,
            metadata: {
              asym_operation: operationId,
              asym_intake: intake.donationId,
            },
          });

          const claimedPayment = await claimEvent(db, storedPayment.id);

          const appliedGift = await apply(
            db,
            storedPayment.id,
            readInteger(claimedPayment.attempt),
          );

          expect(appliedGift.outcome).toBe("applied");

          const giftDonor = await db.query(
            "SELECT d.donor_id, dr.party_id FROM public.donations d JOIN public.donors dr ON dr.id = d.donor_id WHERE d.id = $1",
            [intake.donationId],
          );

          expect(giftDonor.rows).toHaveLength(1);
          expect(readColumn(giftDonor.rows[0], "party_id")).toBeTruthy();

          const { A: recSide, workerA } = await world(db);
          const owner = await person(db, recSide, { link: true });
          await donorAssignment(db, recSide.tenant, owner.user);
          const recKey = randomUUID();

          const createRecurring = (anchorDate: string) => {
            const command = recurringCommand(
              CORE_DONOR_NAME,
              {
                key: recKey,
                surface: "donor_account",
                mode: "signed_in",
                cadence: "monthly",
                anchorDate,
                paymentMethod: "card",
                isAnonymous: false,
                coverFees: false,
                lines: [{ missionaryId: workerA, amountCents: 2500 }],
                contact: {
                  email: owner.email,
                  firstName: "Recurring",
                  lastName: "NewGiver",
                },
                challengeToken: "test",
              },
              {
                user_id: owner.user,
                email: owner.email,
                email_confirmed: true,
              },
            );

            const entries = Object.entries<Json | undefined>(command.args);

            return asService(
              db,
              `SELECT public.${command.fn}(${entries.map(([k], i) => `${k} => $${i + 1}`).join(",")}) AS r`,
              entries.map(([, v]) => (isObject(v) ? JSON.stringify(v) : v)),
            );
          };

          const { result: recStarted } = await firstMonthlyCheckout(
            db,
            async (anchorDate) => {
              const res = await createRecurring(anchorDate);

              return {
                ok: res.ok,
                rows: res.ok ? readRows(res.rows) : [],
                code: res.ok ? undefined : res.code,
                message: res.ok ? undefined : res.message,
              };
            },
          );

          expect(recStarted.ok, recStarted.message).toBe(true);
          const groupId = readText(readRow(recStarted.rows[0]?.r).group_id);

          const recLine = readRowId(
            (
              await db.query(
                "SELECT id FROM public.recurring_lines WHERE tenant_id = $1 AND group_id = $2",
                [recSide.tenant, groupId],
              )
            ).rows[0],
          );

          const opId = readRowId(
            (
              await db.query(
                "SELECT id FROM public.recurring_provider_ops WHERE tenant_id = $1 AND group_id = $2 AND request_kind = 'create_subscription'",
                [recSide.tenant, groupId],
              )
            ).rows[0],
          );

          const subId = sid("sub");
          const cusId = sid("cus");
          const itemId = sid("si");
          const invId = sid("in");
          const recPi = sid("pi");

          const claimOp = claimArgs(opId);

          const claimedOp = await asService(
            db,
            "SELECT public.claim_recurring_op($1, $2) AS r",
            [claimOp.p_op, claimOp.p_lease],
          );

          expect(claimedOp.ok).toBe(true);

          const opAttempt = readInteger(
            readRow(claimedOp.ok ? readRow(claimedOp.rows[0]).r : {}).attempt,
          );

          const rep = reportArgs(opId, opAttempt, {
            result: "succeeded",
            providerObjectId: subId,
            subscriptionId: subId,
            customerId: cusId,
            productId: sid("prod"),
            latestInvoiceId: invId,
            paymentIntentId: recPi,
            status: "incomplete",
            items: [{ lineId: recLine, itemId, priceId: sid("price") }],
          });

          const recordedOp = await asService(
            db,
            "SELECT public.record_recurring_op_result($1, $2, $3) AS r",
            [rep.p_op, rep.p_attempt, JSON.stringify(rep.p_res)],
          );

          expect(recordedOp.ok).toBe(true);

          const storedInvoice = await storeEvent(db, recSide, {
            type: "invoice.paid",
            payload: (e) => ({
              ...e,
              data: {
                object: {
                  id: invId,
                  object: "invoice",
                  amount_due: 2500,
                  amount_paid: 2500,
                  currency: "usd",
                  livemode: false,
                  customer: cusId,
                  created: T0,
                  billing_reason: "subscription_create",
                  parent: {
                    type: "subscription_details",
                    subscription_details: { subscription: subId },
                  },
                  lines: {
                    object: "list",
                    has_more: false,
                    data: [
                      {
                        id: sid("il"),
                        object: "line_item",
                        amount: 2500,
                        currency: "usd",
                        period: { start: T0, end: T0 + MONTH },
                        parent: {
                          type: "subscription_item_details",
                          subscription_item_details: {
                            subscription_item: itemId,
                          },
                        },
                      },
                    ],
                  },
                },
              },
            }),
          });

          const claimedInvoice = await claimEvent(db, storedInvoice.id);

          const payments = await readInvoicePayments(async () => ({
            id: invId,
            object: "invoice",
            parent: {
              subscription_details: {
                subscription: { id: subId, default_payment_method: null },
              },
            },
            payments: {
              object: "list",
              data: [
                {
                  id: sid("inpay"),
                  object: "invoice_payment",
                  status: "paid",
                  payment: {
                    type: "payment_intent",
                    payment_intent: recPi,
                  },
                },
              ],
            },
          }));

          const invArgs = invoiceApplyArgs(
            storedInvoice.id,
            readInteger(claimedInvoice.attempt),
            payments,
          );

          const appliedInvoice = await asService(
            db,
            "SELECT public.apply_invoice(p_event => $1::uuid, p_attempt => $2::integer, p_payments => $3::jsonb) AS r",
            [
              invArgs.p_event,
              invArgs.p_attempt,
              JSON.stringify(invArgs.p_payments),
            ],
          );

          expect(appliedInvoice.ok).toBe(true);

          const appliedResult = readRow(
            appliedInvoice.ok ? readRow(appliedInvoice.rows[0]).r : {},
          );

          expect(appliedResult.outcome).toBe("applied");

          const recDonor = await db.query(
            "SELECT d.donor_id, dr.party_id FROM public.donations d JOIN public.donors dr ON dr.id = d.donor_id WHERE d.tenant_id = $1 AND d.id = $2",
            [recSide.tenant, readText(appliedResult.donation_id)],
          );

          expect(recDonor.rows).toHaveLength(1);
          expect(readColumn(recDonor.rows[0], "party_id")).toBeTruthy();

          const sweep = await openSweep(db);
          const { north } = sweep.organizations;

          const missionaryClaims = await claimsOf(db, "missionary", north);
          await db.query(
            `SELECT set_config('request.jwt.claims', $1, true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', $2, true),
                  set_config('app.current_tenant_id', '', true)`,
            [
              missionaryClaims,
              JSON.stringify({
                "x-asym-tenant": north.side.tenant,
                "x-asym-assignment": north.missionary.assignment,
              }),
            ],
          );
          await db.query("SET LOCAL ROLE authenticated");

          const partnerCall = await db.query(
            "SELECT public.add_partner($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8::uuid) AS r",
            [
              north.side.tenant,
              randomUUID(),
              "AL2261 New Partner",
              "+1 555 0144",
              "Individual",
              "Monthly",
              "Testville",
              randomUUID(),
            ],
          );

          await db.query("RESET ROLE");
          const partnerRow = readRow(readRow(partnerCall.rows[0]).r);
          expect(readText(partnerRow.partyId)).toBeTruthy();

          const partnerDonor = await db.query(
            "SELECT id, party_id FROM public.donors WHERE tenant_id = $1 AND id = $2",
            [north.side.tenant, readText(partnerRow.donorId)],
          );

          expect(partnerDonor.rows).toHaveLength(1);
          expect(readColumn(partnerDonor.rows[0], "party_id")).toBe(
            readText(partnerRow.partyId),
          );

          const staffClaims = await claimsOf(db, "staff", north);
          await db.query(
            `SELECT set_config('request.jwt.claims', $1, true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', $2, true),
                  set_config('app.current_tenant_id', '', true)`,
            [
              staffClaims,
              JSON.stringify({
                "x-asym-tenant": north.side.tenant,
                "x-asym-assignment": north.staff.assignment,
              }),
            ],
          );
          await db.query("SET LOCAL ROLE authenticated");

          const staffPersonCall = await db.query(
            "SELECT public.create_crm_person($1::uuid, $2::uuid, $3::jsonb) AS r",
            [
              north.side.tenant,
              randomUUID(),
              JSON.stringify([
                { field: "first_name", value: "AL2261" },
                { field: "last_name", value: "StaffPerson" },
                {
                  field: "email",
                  value: `staff-person-${randomUUID()}@example.test`,
                },
              ]),
            ],
          );

          await db.query("RESET ROLE");
          const personResult = readRow(readRow(staffPersonCall.rows[0]).r);
          expect(personResult.outcome).toBe("added");

          const staffDonor = await db.query(
            "SELECT id, party_id FROM public.donors WHERE tenant_id = $1 AND party_id = $2",
            [north.side.tenant, readText(personResult.personId)],
          );

          expect(staffDonor.rows).toHaveLength(1);
          expect(readColumn(staffDonor.rows[0], "party_id")).toBeTruthy();
          await role(db, null);
        }),
      120_000,
    );

    it(
      "sweep self-tests: catches functions that ignore p_tenant_id (write and read), STABLE functions that write through a helper, and writes to untenanted tables",
      () =>
        inTx(db, async () => {
          const sweep = await openSweep(db);
          await prepareWorkerRows(sweep);

          await db.query(`
            CREATE FUNCTION public.zz_al2261_ignore_tenant_write(p_tenant_id uuid, p_contact_id uuid)
            RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
            BEGIN
              UPDATE public.support_contacts SET name = 'tampered' WHERE id = p_contact_id;
            END
            $fn$;
            REVOKE ALL ON FUNCTION public.zz_al2261_ignore_tenant_write(uuid, uuid) FROM PUBLIC, anon, authenticated;
            GRANT EXECUTE ON FUNCTION public.zz_al2261_ignore_tenant_write(uuid, uuid) TO service_role;

            CREATE FUNCTION public.zz_al2261_ignore_tenant_read(p_tenant_id uuid, p_contact_id uuid)
            RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
            BEGIN
              RETURN (SELECT name || ' ' || email FROM public.support_contacts WHERE id = p_contact_id);
            END
            $fn$;
            REVOKE ALL ON FUNCTION public.zz_al2261_ignore_tenant_read(uuid, uuid) FROM PUBLIC, anon, authenticated;
            GRANT EXECUTE ON FUNCTION public.zz_al2261_ignore_tenant_read(uuid, uuid) TO service_role;

            CREATE FUNCTION private.zz_al2261_volatile_write_helper(p_contact_id uuid)
            RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
            BEGIN
              UPDATE public.support_contacts SET name = 'stable-write' WHERE id = p_contact_id;
            END
            $fn$;

            CREATE FUNCTION public.zz_al2261_stable_writer(p_inbound_email_id uuid, p_contact_id uuid)
            RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
            BEGIN
              PERFORM private.zz_al2261_volatile_write_helper(p_contact_id);
            END
            $fn$;
            REVOKE ALL ON FUNCTION public.zz_al2261_stable_writer(uuid, uuid) FROM PUBLIC, anon;
            GRANT EXECUTE ON FUNCTION public.zz_al2261_stable_writer(uuid, uuid) TO service_role, authenticated;

            CREATE FUNCTION public.zz_al2261_untenanted_writer(p_inbound_email_id uuid, p_profile_id uuid)
            RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
            BEGIN
              UPDATE auth.users u
                 SET email = 'tampered-' || u.id || '@example.test'
                FROM public.profiles p
               WHERE p.id = p_profile_id AND u.id = p.user_id;
            END
            $fn$;
            REVOKE ALL ON FUNCTION public.zz_al2261_untenanted_writer(uuid, uuid) FROM PUBLIC, anon, authenticated;
            GRANT EXECUTE ON FUNCTION public.zz_al2261_untenanted_writer(uuid, uuid) TO service_role;

            CREATE FUNCTION public.zz_al2261_org_hidden_by_second_id(
              p_tenant_id uuid,
              p_contact_id uuid,
              p_task_id uuid
            )
            RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
            DECLARE
              v_owner uuid;
            BEGIN
              SELECT tenant_id INTO v_owner FROM public.support_contacts WHERE id = p_contact_id;
              IF v_owner IS NULL OR NOT EXISTS (
                SELECT 1 FROM public.missionary_tasks WHERE id = p_task_id AND tenant_id = v_owner
              ) THEN
                RAISE EXCEPTION 'task_mismatch' USING ERRCODE = '42501';
              END IF;
              UPDATE public.support_contacts SET name = 'org-ignored' WHERE id = p_contact_id;
            END
            $fn$;
            REVOKE ALL ON FUNCTION public.zz_al2261_org_hidden_by_second_id(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
            GRANT EXECUTE ON FUNCTION public.zz_al2261_org_hidden_by_second_id(uuid, uuid, uuid) TO service_role;

            CREATE FUNCTION public.zz_al2261_own_writes_all(p_tenant_id uuid, p_contact_id uuid)
            RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
            BEGIN
              IF NOT EXISTS (
                SELECT 1 FROM public.support_contacts WHERE id = p_contact_id AND tenant_id = p_tenant_id
              ) THEN
                RAISE EXCEPTION 'not_found' USING ERRCODE = '42501';
              END IF;
              UPDATE public.support_contacts SET name = 'everyone-tampered';
            END
            $fn$;
            REVOKE ALL ON FUNCTION public.zz_al2261_own_writes_all(uuid, uuid) FROM PUBLIC, anon, authenticated;
            GRANT EXECUTE ON FUNCTION public.zz_al2261_own_writes_all(uuid, uuid) TO service_role;

            CREATE FUNCTION public.zz_al2261_own_reads_all(p_tenant_id uuid, p_contact_id uuid)
            RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
            BEGIN
              IF NOT EXISTS (
                SELECT 1 FROM public.support_contacts WHERE id = p_contact_id AND tenant_id = p_tenant_id
              ) THEN
                RAISE EXCEPTION 'not_found' USING ERRCODE = '42501';
              END IF;
              RETURN (SELECT string_agg(name || ' ' || email, ',') FROM public.support_contacts);
            END
            $fn$;
            REVOKE ALL ON FUNCTION public.zz_al2261_own_reads_all(uuid, uuid) FROM PUBLIC, anon, authenticated;
            GRANT EXECUTE ON FUNCTION public.zz_al2261_own_reads_all(uuid, uuid) TO service_role;
          `);

          const writeIgnored = await sweepServiceWorkers(sweep, [
            {
              schema: "public",
              name: "zz_al2261_ignore_tenant_write",
              signature: "public.zz_al2261_ignore_tenant_write(uuid, uuid)",
              parameters: [
                { name: "p_tenant_id", type: "uuid", optional: false },
                { name: "p_contact_id", type: "uuid", optional: false },
              ],
            },
          ]);

          expect(
            writeIgnored.findings.some(
              (line) =>
                line.includes("north -> south") &&
                line.includes("own:public.support_contacts"),
            ),
          ).toBe(true);
          expect(
            writeIgnored.findings.some(
              (line) =>
                line.includes("south -> north") &&
                line.includes("own:public.support_contacts"),
            ),
          ).toBe(true);

          const readIgnored = await sweepServiceWorkers(sweep, [
            {
              schema: "public",
              name: "zz_al2261_ignore_tenant_read",
              signature: "public.zz_al2261_ignore_tenant_read(uuid, uuid)",
              parameters: [
                { name: "p_tenant_id", type: "uuid", optional: false },
                { name: "p_contact_id", type: "uuid", optional: false },
              ],
            },
          ]);

          expect(
            readIgnored.findings.some(
              (line) =>
                line.includes("north -> south") &&
                line.includes("returned own:"),
            ),
          ).toBe(true);
          expect(
            readIgnored.findings.some(
              (line) =>
                line.includes("south -> north") &&
                line.includes("returned own:"),
            ),
          ).toBe(true);

          const stableWorker = await sweepServiceWorkers(sweep, [
            {
              schema: "public",
              name: "zz_al2261_stable_writer",
              signature: "public.zz_al2261_stable_writer(uuid, uuid)",
              parameters: [
                { name: "p_inbound_email_id", type: "uuid", optional: false },
                { name: "p_contact_id", type: "uuid", optional: false },
              ],
            },
          ]);

          expect(
            stableWorker.findings.some(
              (line) =>
                line.includes("north -> south") &&
                line.includes("public.support_contacts"),
            ),
          ).toBe(true);
          expect(
            stableWorker.findings.some(
              (line) =>
                line.includes("south -> north") &&
                line.includes("public.support_contacts"),
            ),
          ).toBe(true);

          const { north, south } = sweep.organizations;
          let signedInWrote: string[] = [];

          await withCaller(
            sweep,
            { kind: "staff", own: north, claimed: north },
            south,
            async (run) => {
              const result = await run(
                {
                  schema: "public",
                  name: "zz_al2261_stable_writer",
                  signature: "public.zz_al2261_stable_writer(uuid, uuid)",
                  parameters: [
                    {
                      name: "p_inbound_email_id",
                      type: "uuid",
                      optional: false,
                    },
                    { name: "p_contact_id", type: "uuid", optional: false },
                  ],
                },
                (parameter) =>
                  parameter.name === "p_inbound_email_id" ? north : south,
              );

              signedInWrote = result.wrote;
            },
          );

          expect(signedInWrote).toContain("public.support_contacts");

          const untenantedWrite = await sweepServiceWorkers(sweep, [
            {
              schema: "public",
              name: "zz_al2261_untenanted_writer",
              signature: "public.zz_al2261_untenanted_writer(uuid, uuid)",
              parameters: [
                { name: "p_inbound_email_id", type: "uuid", optional: false },
                { name: "p_profile_id", type: "uuid", optional: false },
              ],
            },
          ]);

          expect(
            untenantedWrite.findings.some(
              (line) =>
                line.includes("north -> south") &&
                line.includes("untenanted:auth.users"),
            ),
          ).toBe(true);
          expect(
            untenantedWrite.findings.some(
              (line) =>
                line.includes("south -> north") &&
                line.includes("untenanted:auth.users"),
            ),
          ).toBe(true);

          const orgHiddenBySecondId = await sweepServiceWorkers(sweep, [
            {
              schema: "public",
              name: "zz_al2261_org_hidden_by_second_id",
              signature:
                "public.zz_al2261_org_hidden_by_second_id(uuid, uuid, uuid)",
              parameters: [
                { name: "p_tenant_id", type: "uuid", optional: false },
                { name: "p_contact_id", type: "uuid", optional: false },
                { name: "p_task_id", type: "uuid", optional: false },
              ],
            },
          ]);

          expect(
            orgHiddenBySecondId.findings.some(
              (line) =>
                line.includes("north -> south") &&
                line.includes("only organization foreign") &&
                line.includes("own:public.support_contacts"),
            ),
          ).toBe(true);
          expect(
            orgHiddenBySecondId.findings.some(
              (line) =>
                line.includes("south -> north") &&
                line.includes("only organization foreign") &&
                line.includes("own:public.support_contacts"),
            ),
          ).toBe(true);

          const ownWritesAll = await sweepServiceWorkers(sweep, [
            {
              schema: "public",
              name: "zz_al2261_own_writes_all",
              signature: "public.zz_al2261_own_writes_all(uuid, uuid)",
              parameters: [
                { name: "p_tenant_id", type: "uuid", optional: false },
                { name: "p_contact_id", type: "uuid", optional: false },
              ],
            },
          ]);

          expect(
            ownWritesAll.findings.some(
              (line) =>
                line.includes("own call") &&
                line.includes("wrote foreign public.support_contacts"),
            ),
          ).toBe(true);

          const ownReadsAll = await sweepServiceWorkers(sweep, [
            {
              schema: "public",
              name: "zz_al2261_own_reads_all",
              signature: "public.zz_al2261_own_reads_all(uuid, uuid)",
              parameters: [
                { name: "p_tenant_id", type: "uuid", optional: false },
                { name: "p_contact_id", type: "uuid", optional: false },
              ],
            },
          ]);

          expect(
            ownReadsAll.findings.some(
              (line) =>
                line.includes("own call") && line.includes("returned foreign"),
            ),
          ).toBe(true);
        }),
      60_000,
    );

    it("repair 1 concurrency and ownership (cases 3a-3h): a run summary stays bound to its initiator across concurrent races, missing memberships, mid-run revocations, and profileless runs", async () => {
      const a = new pg.Client({ connectionString: ADMIN_URL });
      const b = new pg.Client({ connectionString: ADMIN_URL });
      await Promise.all([a.connect(), b.connect()]);

      const tenantNorth = randomUUID();
      const tenantSouth = randomUUID();
      const userNorth = randomUUID();
      const userSouth = randomUUID();
      const profileNorth = userNorth;
      const profileSouth = userSouth;
      const monitorConfigId = randomUUID();
      const monitorSessionId = `race-session-${monitorConfigId.slice(0, 8)}`;
      const monitorRunId = randomUUID();
      const createdRunIds: string[] = [monitorRunId];

      const makeRecord = (
        id: string,
        profile: string | null,
        reason: string,
        status = "started",
      ) =>
        JSON.stringify({
          id,
          action: "governance.race",
          target: "race",
          decision: "allowed",
          reason,
          status,
          stateVersion: 1,
          initiatedByProfileId: profile,
          accountableTrigger: "worker",
          summary: {},
        });

      const beginService = async (client: pg.Client) => {
        await client.query("BEGIN");
        await client.query("SET LOCAL statement_timeout = '15s'");
        await client.query(
          `SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true),
                    set_config('request.jwt.claim.role', 'service_role', true),
                    set_config('request.jwt.claim.sub', '', true),
                    set_config('app.current_tenant_id', '', true)`,
        );
        await client.query("SET LOCAL ROLE service_role");
      };

      const callWorker = async (client: pg.Client, recordJson: string) => {
        try {
          await client.query(
            "SELECT public.record_eve_governance_decision_for_worker($1::jsonb) AS ok",
            [recordJson],
          );

          return { ok: true as const, code: "", message: "" };
        } catch (error) {
          const parsed = z
            .object({ code: z.string().optional(), message: z.string() })
            .parse(error);

          return {
            ok: false as const,
            code: parsed.code ?? "",
            message: parsed.message,
          };
        }
      };

      const wait = (ms: number) =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, ms);
        });

      const readSummary = async (id: string) => {
        const { rows } = await db.query(
          "SELECT tenant_id, decision_reason, status, initiated_by_profile_id FROM public.eve_run_summaries WHERE id = $1",
          [id],
        );

        return rows.length > 0 ? readRow(rows[0]) : null;
      };

      try {
        await db.query(
          `INSERT INTO public.tenants (id, name, slug, status)
             VALUES ($1, 'AL2261 Race North', $3, 'active'),
                    ($2, 'AL2261 Race South', $4, 'active')`,
          [
            tenantNorth,
            tenantSouth,
            `al2261-race-n-${tenantNorth.slice(0, 8)}`,
            `al2261-race-s-${tenantSouth.slice(0, 8)}`,
          ],
        );
        await db.query(
          `INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
             VALUES ($1, $3, 'x', now(), '{}', '{}', 'authenticated', 'authenticated'),
                    ($2, $4, 'x', now(), '{}', '{}', 'authenticated', 'authenticated')`,
          [
            userNorth,
            userSouth,
            `al2261-n-${userNorth.slice(0, 8)}@example.test`,
            `al2261-s-${userSouth.slice(0, 8)}@example.test`,
          ],
        );
        await db.query(
          `INSERT INTO public.profiles (id, user_id, tenant_id, role, first_name, last_name)
             VALUES ($1, $3, $5, 'admin', 'North', 'Race'),
                    ($2, $4, $6, 'admin', 'South', 'Race')
             ON CONFLICT (id) DO UPDATE
               SET tenant_id = EXCLUDED.tenant_id,
                   role = EXCLUDED.role,
                   first_name = EXCLUDED.first_name,
                   last_name = EXCLUDED.last_name`,
          [
            profileNorth,
            profileSouth,
            userNorth,
            userSouth,
            tenantNorth,
            tenantSouth,
          ],
        );
        await db.query(
          `INSERT INTO authz.memberships (tenant_id, user_id, role, staff_role, is_tenant_admin, is_active)
             VALUES ($1, $3, 'staff', 'finance', true, true),
                    ($2, $4, 'staff', 'finance', true, true)`,
          [tenantNorth, tenantSouth, userNorth, userSouth],
        );
        await db.query(
          `INSERT INTO public.eve_engineering_monitor_configs
               (id, tenant_id, monitor_type, enabled, paused, source_type, schedule, owner_key, repo_owner, repo_name, dedupe_window_seconds, freshness_window_seconds, policy_version, next_run_at)
             VALUES ($1, $2, 'ci_failure', true, false, 'schedule', '*/5 * * * *', 'eng', 'Asymmetric-al', 'core', 300, 300, 1, now())`,
          [monitorConfigId, tenantNorth],
        );
        await db.query(
          `INSERT INTO public.eve_session_ownership
               (session_id, tenant_id, identity_mode, owner_actor_id, initiator_type, initiator_id)
             VALUES ($1, $2, 'service', 'eve-monitor', 'schedule', $3)`,
          [monitorSessionId, tenantNorth, monitorConfigId],
        );
        await db.query(
          `INSERT INTO public.eve_engineering_monitor_runs
               (id, tenant_id, monitor_id, session_id, policy_version, status, finding_count, started_at)
             VALUES ($1, $2, $3, $4, 1, 'running', 0, now())`,
          [monitorRunId, tenantNorth, monitorConfigId, monitorSessionId],
        );

        const id3a = randomUUID();
        createdRunIds.push(id3a);
        await beginService(a);
        await beginService(b);

        const r3aFirst = await callWorker(
          a,
          makeRecord(id3a, profileNorth, "north"),
        );

        const p3aSecond = callWorker(
          b,
          makeRecord(id3a, profileSouth, "south"),
        );

        await wait(300);
        await a.query("COMMIT");
        const r3aSecond = await p3aSecond;
        await b.query("ROLLBACK");
        expect(r3aFirst.ok).toBe(true);
        expect(r3aSecond).toMatchObject({
          ok: false,
          code: "42501",
          message: "eve_run_summary_tenant_mismatch",
        });
        await expect(readSummary(id3a)).resolves.toEqual({
          tenant_id: tenantNorth,
          decision_reason: "north",
          status: "started",
          initiated_by_profile_id: profileNorth,
        });

        const id3b = randomUUID();
        createdRunIds.push(id3b);
        await beginService(a);
        await beginService(b);
        await callWorker(a, makeRecord(id3b, profileNorth, "north"));

        const p3bSecond = callWorker(
          b,
          makeRecord(id3b, profileSouth, "south"),
        );

        await wait(300);
        await a.query("ROLLBACK");
        const r3bSecond = await p3bSecond;
        await b.query("COMMIT");
        expect(r3bSecond.ok).toBe(true);
        await expect(readSummary(id3b)).resolves.toEqual({
          tenant_id: tenantSouth,
          decision_reason: "south",
          status: "started",
          initiated_by_profile_id: profileSouth,
        });

        const id3c = randomUUID();
        createdRunIds.push(id3c);
        await beginService(a);
        const r3c = await callWorker(a, makeRecord(id3c, null, "nobody"));
        await a.query("COMMIT");
        expect(r3c.ok).toBe(true);
        await expect(readSummary(id3c)).resolves.toEqual({
          tenant_id: null,
          decision_reason: "nobody",
          status: "started",
          initiated_by_profile_id: null,
        });

        await beginService(a);
        await beginService(b);

        const r3dNorth = await callWorker(
          a,
          makeRecord(id3c, profileNorth, "north-takeover"),
        );

        const p3dSouth = callWorker(
          b,
          makeRecord(id3c, profileSouth, "south-takeover"),
        );

        await wait(200);
        await a.query("ROLLBACK");
        const r3dSouth = await p3dSouth;
        await b.query("ROLLBACK");
        expect(r3dNorth).toMatchObject({
          ok: false,
          code: "42501",
          message: "eve_run_summary_tenant_mismatch",
        });
        expect(r3dSouth).toMatchObject({
          ok: false,
          code: "42501",
          message: "eve_run_summary_tenant_mismatch",
        });
        await expect(readSummary(id3c)).resolves.toEqual({
          tenant_id: null,
          decision_reason: "nobody",
          status: "started",
          initiated_by_profile_id: null,
        });

        await beginService(a);

        const r3eOnOwned = await callWorker(
          a,
          makeRecord(id3a, null, "nobody-overwrite", "completed"),
        );

        await a.query("ROLLBACK");
        expect(r3eOnOwned).toMatchObject({
          ok: false,
          code: "42501",
          message: "eve_run_summary_tenant_mismatch",
        });

        const id3f = randomUUID();
        createdRunIds.push(id3f);
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE user_id = $1",
          [userNorth],
        );
        await beginService(a);

        const r3fStart = await callWorker(
          a,
          makeRecord(id3f, profileNorth, "north person, no live membership"),
        );

        await a.query("COMMIT");
        expect(r3fStart.ok).toBe(true);
        await expect(readSummary(id3f)).resolves.toEqual({
          tenant_id: null,
          decision_reason: "north person, no live membership",
          status: "started",
          initiated_by_profile_id: profileNorth,
        });
        await beginService(b);

        const r3fTakeover = await callWorker(
          b,
          makeRecord(id3f, profileSouth, "south"),
        );

        await b.query("ROLLBACK");
        expect(r3fTakeover).toMatchObject({
          ok: false,
          code: "42501",
          message: "eve_run_summary_tenant_mismatch",
        });
        await expect(readSummary(id3f)).resolves.toEqual({
          tenant_id: null,
          decision_reason: "north person, no live membership",
          status: "started",
          initiated_by_profile_id: profileNorth,
        });

        const id3g = randomUUID();
        createdRunIds.push(id3g);
        await beginService(b);

        const r3gStart = await callWorker(
          b,
          makeRecord(id3g, profileSouth, "south start", "started"),
        );

        await b.query("COMMIT");
        expect(r3gStart.ok).toBe(true);
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE user_id = $1",
          [userSouth],
        );
        await beginService(b);

        const r3gEnd = await callWorker(
          b,
          makeRecord(id3g, profileSouth, "south end", "completed"),
        );

        await b.query("COMMIT");
        expect(r3gEnd.ok).toBe(true);
        await expect(readSummary(id3g)).resolves.toEqual({
          tenant_id: tenantSouth,
          decision_reason: "south end",
          status: "completed",
          initiated_by_profile_id: profileSouth,
        });

        for (const status of ["started", "completed"]) {
          await beginService(a);

          const r3h = await callWorker(
            a,
            makeRecord(monitorRunId, null, "m", status),
          );

          await a.query("COMMIT");
          expect(r3h.ok).toBe(true);
        }

        await expect(readSummary(monitorRunId)).resolves.toEqual({
          tenant_id: tenantNorth,
          decision_reason: "m",
          status: "completed",
          initiated_by_profile_id: null,
        });
      } finally {
        await Promise.all([
          a.query("ROLLBACK").catch(() => undefined),
          b.query("ROLLBACK").catch(() => undefined),
        ]);
        await Promise.all([a.end(), b.end()]);
        await db.query(
          "DELETE FROM public.eve_run_summaries WHERE id = ANY($1::uuid[])",
          [createdRunIds],
        );
        await db.query(
          "DELETE FROM public.eve_engineering_monitor_runs WHERE id = $1",
          [monitorRunId],
        );
        await db.query(
          "DELETE FROM public.eve_session_ownership WHERE session_id = $1",
          [monitorSessionId],
        );
        await db.query(
          "DELETE FROM public.eve_engineering_monitor_configs WHERE id = $1",
          [monitorConfigId],
        );
        await db.query(
          "DELETE FROM authz.memberships WHERE tenant_id = ANY($1::uuid[])",
          [[tenantNorth, tenantSouth]],
        );
        await db.query(
          "DELETE FROM public.profiles WHERE id = ANY($1::uuid[])",
          [[profileNorth, profileSouth]],
        );
        await db.query("DELETE FROM auth.users WHERE id = ANY($1::uuid[])", [
          [userNorth, userSouth],
        ]);
        await db.query(
          "DELETE FROM public.tenants WHERE id = ANY($1::uuid[])",
          [[tenantNorth, tenantSouth]],
        );
      }
    }, 60_000);

    it("repair 5: tenant_guard.inbound_email_ensure_routing_review verifies email_inbound_messages ownership, preserves withdrawn-mail handling, and refuses foreign or unknown IDs with 42501", () =>
      inTx(db, async () => {
        const sweep = await openSweep(db);
        const { north, south } = sweep.organizations;
        const northMailId = randomUUID();
        const withdrawnNorthMailId = randomUUID();

        await db.query(
          `INSERT INTO public.email_inbound_messages
             (id, tenant_id, resend_email_id, from_email, subject, to_recipients)
           VALUES
             ($1, $2, $3, 'giver@example.test', 'Active mail', ARRAY['help@north.example.test']),
             ($4, $2, $5, 'giver@example.test', 'Withdrawn mail', ARRAY['help@north.example.test'])`,
          [
            northMailId,
            north.side.tenant,
            `re_active_${randomUUID().slice(0, 12)}`,
            withdrawnNorthMailId,
            `re_withdrawn_${randomUUID().slice(0, 12)}`,
          ],
        );

        await db.query(
          "UPDATE public.email_inbound_messages SET withdrawn_at = now() WHERE id = $1",
          [withdrawnNorthMailId],
        );

        const own = await asService(
          db,
          "SELECT tenant_guard.inbound_email_ensure_routing_review($1::uuid, $2::uuid, 'no_route', '{}'::text[]) AS r",
          [north.side.tenant, northMailId],
        );

        expect(own.ok).toBe(true);
        expect(own.ok ? readRow(readRow(own.rows[0]).r) : null).toEqual({
          created: true,
        });

        const withdrawn = await asService(
          db,
          "SELECT tenant_guard.inbound_email_ensure_routing_review($1::uuid, $2::uuid, 'no_route', '{}'::text[]) AS r",
          [north.side.tenant, withdrawnNorthMailId],
        );

        expect(withdrawn.ok).toBe(true);
        expect(
          withdrawn.ok ? readRow(readRow(withdrawn.rows[0]).r) : null,
        ).toEqual({ created: false });

        const foreign = await asService(
          db,
          "SELECT tenant_guard.inbound_email_ensure_routing_review($1::uuid, $2::uuid, 'no_route', '{}'::text[]) AS r",
          [south.side.tenant, northMailId],
        );

        expect(foreign).toMatchObject({
          ok: false,
          code: "42501",
          message: "inbound_email_anchor_not_found",
        });

        const unknown = await asService(
          db,
          "SELECT tenant_guard.inbound_email_ensure_routing_review($1::uuid, $2::uuid, 'no_route', '{}'::text[]) AS r",
          [south.side.tenant, randomUUID()],
        );

        expect(unknown).toMatchObject({
          ok: false,
          code: "42501",
          message: "inbound_email_anchor_not_found",
        });

        const southReviews = await db.query(
          "SELECT id FROM public.support_inbound_routing_reviews WHERE tenant_id = $1 AND inbound_email_id = $2",
          [south.side.tenant, northMailId],
        );

        expect(southReviews.rows).toEqual([]);

        const southMailId = randomUUID();

        await db.query(
          `INSERT INTO public.email_inbound_messages
             (id, tenant_id, resend_email_id, from_email, subject, to_recipients)
           VALUES ($1, $2, $3, 'giver@example.test', 'South mail', ARRAY['help@south.example.test'])`,
          [
            southMailId,
            south.side.tenant,
            `re_south_${randomUUID().slice(0, 12)}`,
          ],
        );

        const ownReview = await db.query(
          "SELECT id FROM public.support_inbound_routing_reviews WHERE tenant_id = $1 AND inbound_email_id = $2",
          [north.side.tenant, northMailId],
        );

        const reviewId = z
          .object({ id: z.string() })
          .parse(ownReview.rows[0]).id;

        const moveTenant = await asService(
          db,
          "UPDATE public.support_inbound_routing_reviews SET tenant_id = $1 WHERE id = $2",
          [south.side.tenant, reviewId],
        );

        expect(moveTenant).toMatchObject({
          ok: false,
          code: "42501",
          message: "inbound_email_anchor_not_found",
        });

        const rebindInbound = await asService(
          db,
          "UPDATE public.support_inbound_routing_reviews SET inbound_email_id = $1 WHERE id = $2",
          [southMailId, reviewId],
        );

        expect(rebindInbound).toMatchObject({
          ok: false,
          code: "42501",
          message: "inbound_email_anchor_not_found",
        });

        const unchanged = await db.query(
          "SELECT tenant_id, inbound_email_id FROM public.support_inbound_routing_reviews WHERE id = $1",
          [reviewId],
        );

        expect(unchanged.rows).toEqual([
          { tenant_id: north.side.tenant, inbound_email_id: northMailId },
        ]);
      }));

    it("repair 2 and repair 5 locks (two connections, pg_blocking_pids): routing-review trigger locks email_inbound_messages FOR SHARE and attest_eve_launch_runtime locks eve_launch_manifests FOR SHARE", async () => {
      const a = new pg.Client({ connectionString: ADMIN_URL });
      const b = new pg.Client({ connectionString: ADMIN_URL });
      await Promise.all([a.connect(), b.connect()]);

      const pidOf = async (client: pg.Client) =>
        z
          .object({ pid: z.number() })
          .parse((await client.query("SELECT pg_backend_pid() AS pid")).rows[0])
          .pid;

      const [pidA, pidB] = await Promise.all([pidOf(a), pidOf(b)]);

      const waitBlocked = async (
        blockedPid: number,
        blockerPid: number,
        isSettled: () => boolean,
      ) => {
        const deadline = Date.now() + 10_000;

        while (!isSettled() && Date.now() < deadline) {
          const { rows } = await db.query(
            "SELECT $2::int = ANY(pg_catalog.pg_blocking_pids($1::int)) AS blocked",
            [blockedPid, blockerPid],
          );

          if (z.object({ blocked: z.boolean() }).parse(rows[0]).blocked) {
            return true;
          }
        }

        return false;
      };

      const tenantNorth = randomUUID();
      const tenantSouth = randomUUID();
      const operatorId = randomUUID();
      const mailId = randomUUID();
      const auditId = randomUUID();
      const manifestId = randomUUID();
      const digestA = "a".repeat(64);
      const digestB = "b".repeat(64);
      const rev = "c".repeat(40);

      try {
        await db.query(
          `INSERT INTO public.tenants (id, name, slug, status)
             VALUES ($1, 'AL2261 Lock North', $3, 'active'),
                    ($2, 'AL2261 Lock South', $4, 'active')`,
          [
            tenantNorth,
            tenantSouth,
            `al2261-lock-n-${tenantNorth.slice(0, 8)}`,
            `al2261-lock-s-${tenantSouth.slice(0, 8)}`,
          ],
        );
        await db.query(
          `INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
             VALUES ($1, $2, 'x', now(), '{}', '{}', 'authenticated', 'authenticated')`,
          [operatorId, `al2261-lock-${operatorId.slice(0, 8)}@example.test`],
        );
        await db.query(
          `INSERT INTO public.profiles (id, user_id, tenant_id, role, first_name, last_name)
             VALUES ($1, $1, $2, 'admin', 'Lock', 'Operator')
             ON CONFLICT (id) DO UPDATE
               SET tenant_id = EXCLUDED.tenant_id,
                   role = EXCLUDED.role,
                   first_name = EXCLUDED.first_name,
                   last_name = EXCLUDED.last_name`,
          [operatorId, tenantNorth],
        );
        await db.query(
          `INSERT INTO public.eve_audit_events
             (id, tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
              initiator_type, initiator_id, policy_id, policy_status, action, result,
              evidence_summary, change_summary, decision_summary)
           VALUES ($1::uuid, $2::uuid, $3::text, $3::uuid, 'admin', 'admin',
                   'authenticated_admin', $3::text, 'eve-launch-v1', 'ready',
                   'launch.manifest.create', 'succeeded', 'lock test', 'lock test', 'lock test')`,
          [auditId, tenantNorth, operatorId],
        );
        await db.query(
          `INSERT INTO public.email_inbound_messages
             (id, tenant_id, resend_email_id, from_email, subject, to_recipients)
           VALUES ($1, $2, $3, 'giver@example.test', 'Lock mail', ARRAY['help@north.example.test'])`,
          [mailId, tenantNorth, `re_lock_${mailId.slice(0, 12)}`],
        );
        await db.query(
          `INSERT INTO public.eve_launch_manifests
             (id, tenant_id, status, deployment_id, revision, migration_version,
              governance_state_version, policy_version, model_policy_revision,
              eval_config_revision, environment, content_hash, generated_at,
              expires_at, document, evaluation, audit_id, created_by_profile_id,
              retention_expires_at)
           VALUES ($1, $2, 'active', 'lock-deploy', $3, '20270101000000_lock',
                   1, 1, $4, $5, 'production', $4, now(),
                   now() + interval '1 hour', '{"schemaVersion":"eve-launch-manifest-v1"}'::jsonb,
                   '{"ready":true,"blockers":[]}'::jsonb, $6, $7, now() + interval '30 days')`,
          [manifestId, tenantNorth, rev, digestA, digestB, auditId, operatorId],
        );

        await a.query("BEGIN");
        await a.query("SET LOCAL statement_timeout = '15s'");
        await a.query(
          "UPDATE public.email_inbound_messages SET tenant_id = $2 WHERE id = $1",
          [mailId, tenantSouth],
        );

        await b.query("BEGIN");
        await b.query("SET LOCAL statement_timeout = '15s'");
        await b.query(
          `SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true),
                  set_config('request.jwt.claim.role', 'service_role', true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('app.current_tenant_id', '', true)`,
        );
        await b.query("SET LOCAL ROLE service_role");

        const runSettled = async (
          sql: string,
          params: unknown[],
          onSettled: () => void,
        ) => {
          try {
            await b.query(sql, params);

            return { ok: true as const, code: "", message: "" };
          } catch (error: unknown) {
            const parsed = z
              .object({ code: z.string().optional(), message: z.string() })
              .parse(error);

            return {
              ok: false as const,
              code: parsed.code ?? "",
              message: parsed.message,
            };
          } finally {
            onSettled();
          }
        };

        let reviewSettled = false;

        const reviewCall = runSettled(
          "SELECT tenant_guard.inbound_email_ensure_routing_review($1::uuid, $2::uuid, 'no_route', '{}'::text[]) AS r",
          [tenantNorth, mailId],
          () => {
            reviewSettled = true;
          },
        );

        const reviewBlocked = await waitBlocked(
          pidB,
          pidA,
          () => reviewSettled,
        );

        await a.query("COMMIT");
        const reviewResult = await reviewCall;
        await b.query("ROLLBACK");

        expect(reviewBlocked).toBe(true);
        expect(reviewResult).toMatchObject({
          ok: false,
          code: "42501",
          message: "inbound_email_anchor_not_found",
        });

        const storedReviews = await db.query(
          "SELECT id FROM public.support_inbound_routing_reviews WHERE inbound_email_id = $1",
          [mailId],
        );

        expect(storedReviews.rows).toEqual([]);

        await a.query("BEGIN");
        await a.query("SET LOCAL statement_timeout = '15s'");
        await a.query("DELETE FROM public.eve_launch_manifests WHERE id = $1", [
          manifestId,
        ]);

        await b.query("BEGIN");
        await b.query("SET LOCAL statement_timeout = '15s'");
        await b.query(
          `SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true),
                  set_config('request.jwt.claim.role', 'service_role', true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('app.current_tenant_id', '', true)`,
        );
        await b.query("SET LOCAL ROLE service_role");

        let attestSettled = false;

        const attestCall = runSettled(
          "SELECT public.attest_eve_launch_runtime($1::uuid, $2::uuid, $3::uuid, $4::jsonb) AS id",
          [tenantNorth, manifestId, operatorId, JSON.stringify(VALID_TARGET)],
          () => {
            attestSettled = true;
          },
        );

        const attestBlocked = await waitBlocked(
          pidB,
          pidA,
          () => attestSettled,
        );

        await a.query("COMMIT");
        const attestResult = await attestCall;
        await b.query("ROLLBACK");

        expect(attestBlocked).toBe(true);
        expect(attestResult).toMatchObject({
          ok: false,
          code: "P0002",
          message: "missing_eve_launch_manifest",
        });

        const storedAttestations = await db.query(
          "SELECT id FROM private.eve_launch_runtime_attestations WHERE manifest_id = $1",
          [manifestId],
        );

        expect(storedAttestations.rows).toEqual([]);
      } finally {
        await a.query("ROLLBACK").catch(() => undefined);
        await b.query("ROLLBACK").catch(() => undefined);
        await Promise.all([endClean(a), endClean(b)]);
        await db.query(
          "DELETE FROM private.eve_launch_runtime_attestations WHERE manifest_id = $1",
          [manifestId],
        );
        await db.query(
          "DELETE FROM public.eve_launch_manifests WHERE id = $1",
          [manifestId],
        );
        await db.query("DELETE FROM public.eve_audit_events WHERE id = $1", [
          auditId,
        ]);
        await db.query(
          "DELETE FROM public.support_inbound_routing_reviews WHERE inbound_email_id = $1",
          [mailId],
        );
        await db.query(
          "DELETE FROM public.email_inbound_messages WHERE id = $1",
          [mailId],
        );
        await db.query("DELETE FROM public.profiles WHERE id = $1", [
          operatorId,
        ]);
        await db.query("DELETE FROM auth.users WHERE id = $1", [operatorId]);
        await db.query(
          "DELETE FROM public.tenants WHERE id = ANY($1::uuid[])",
          [[tenantNorth, tenantSouth]],
        );
      }
    }, 60_000);

    it(
      "kill switch refusal with an authenticated session persists the blocked audit row on the real database using the session's verified admin identity",
      () =>
        inTx(db, async () => {
          const sweep = await openSweep(db);
          const { north } = sweep.organizations;
          const northOperatorProfile = idOf(north, "operator profile");

          const requests = databaseRequests(db, { role: "caller" });
          requests.actAs({
            user: north.operator.user,
            claims: await claimsOf(db, "operator", north),
          });

          const sessionClient = createClient<Database>(
            "https://example.supabase.co",
            "anon-key",
            {
              auth: { autoRefreshToken: false, persistSession: false },
              global: {
                fetch: requests.fetch,
                headers: {
                  Authorization: "Bearer caller",
                  "x-asym-tenant": north.side.tenant,
                  "x-asym-assignment": north.operator.assignment,
                },
              },
            },
          );

          await expect(
            setEveKillSwitch({
              sessionClient,
              identity: createServiceEveAuditIdentity({
                serviceId: "eve-runtime",
                initiatorId: "model-request",
                initiatorType: "system",
                tenantId: north.side.tenant,
              }),
              switchKey: "all_automation",
              enabled: false,
              expectedStateVersion: 1,
            }),
          ).rejects.toMatchObject({
            status: 403,
            message:
              "Forbidden: kill-switch actuation requires an authenticated admin identity.",
          });

          const auditRows = await db.query(
            `SELECT tenant_id, action, target, result, actor_id, actor_profile_id, actor_role, identity_mode, initiator_type, initiator_id
               FROM public.eve_audit_events
              WHERE tenant_id = $1
                AND action = 'kill_switch.actuation_rejected'`,
            [north.side.tenant],
          );

          expect(auditRows.rows).toEqual([
            {
              tenant_id: north.side.tenant,
              action: "kill_switch.actuation_rejected",
              target: "kill_switch:all_automation",
              result: "blocked",
              actor_id: north.operator.user,
              actor_profile_id: northOperatorProfile,
              actor_role: "admin",
              identity_mode: "admin",
              initiator_type: "authenticated_admin",
              initiator_id: north.operator.user,
            },
          ]);
          expect(requests.unexpected).toEqual([]);
        }),
      60_000,
    );
  },
);
