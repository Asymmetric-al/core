import { randomUUID } from "node:crypto";
import * as pg from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { readColumn, readRowId } from "../../../fixtures/pg-results";
import { migrationBody } from "../issue-2674/harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  endClean,
  inTx,
  person,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
} from "../issue-2681/wp8a-rest1-harness";
import { staffCommitmentsArgs } from "../../../../packages/api/src/admin/recurring/service";

import type { Side } from "../issue-2681/wp8a-rest1-harness";

type Caller = { user: string; tenant: string; assignment: string };

const rowSchema = z.looseObject({
  group_id: z.uuid(),
  ctrl_state: z.string(),
});

function parseRows(answer: Awaited<ReturnType<typeof asCaller>>) {
  expect(answer).toMatchObject({ ok: true });

  return z.array(rowSchema).parse(answer.rows[0]?.r);
}

async function donorCaller(
  db: pg.Client,
  side: Pick<Side, "tenant">,
  owner: { user: string },
): Promise<Caller> {
  await role(db, null);

  const { rows } = await db.query(
    `INSERT INTO authz.memberships (tenant_id, user_id, role, is_active)
     VALUES ($1, $2, 'donor', true)
     RETURNING id`,
    [side.tenant, owner.user],
  );

  return {
    user: owner.user,
    tenant: side.tenant,
    assignment: readRowId(rows[0]),
  };
}

async function liveBinding(db: pg.Client, side: Side) {
  const binding = randomUUID();
  const intent = randomUUID();
  await role(db, null);
  await db.query(
    `INSERT INTO public.payment_onboarding_intents
      (id, tenant_id, legal_entity_id, livemode, version, status, reason, created_by, assignment_id, provider_account_id, confirmed_at)
     VALUES ($1, $2, $3, true, 1, 'confirmed', 'Quarantine fixture', gen_random_uuid(), gen_random_uuid(), $4, now())`,
    [intent, side.tenant, side.entity, side.account],
  );
  await db.query(
    `INSERT INTO public.payment_provider_accounts
      (tenant_id, legal_entity_id, provider_account_id, livemode, onboarding_intent_id, confirmed_at)
     VALUES ($1, $2, $3, true, $4, now())`,
    [side.tenant, side.entity, side.account, intent],
  );
  await db.query(
    `INSERT INTO public.payment_account_bindings
      (id, tenant_id, legal_entity_id, version, status, provider_account_ref, livemode, onboarding_intent_id, activated_at)
     VALUES ($1, $2, $3, 1, 'active', $4, true, $5, now())`,
    [binding, side.tenant, side.entity, side.account, intent],
  );

  return { ...side, binding };
}

async function seedRecurringGroup(
  db: pg.Client,
  side: Side,
  options: {
    owner: { party?: string | null; donor?: string | null };
    ctrlState: "managed" | "control_lost" | "quarantined";
    livemode?: boolean;
    anonymous?: boolean;
    amountCents?: number;
  },
) {
  const livemode = options.livemode ?? false;
  const amountCents = options.amountCents ?? 2550;
  const group = randomUUID();
  const cohort = randomUUID();
  const leg = randomUUID();
  const line = randomUUID();
  const sub = `sub_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
  const customer = `cus_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const item = `si_${randomUUID().replaceAll("-", "").slice(0, 16)}`;

  await role(db, null);
  await db.query(
    `INSERT INTO public.recurring_groups
      (tenant_id, id, party_id, donor_id, legal_entity_id, binding_id, provider_account_id, livemode, currency, cadence, cover_fees, pm_class, is_anonymous, surface, key_digest, req_digest, needs_proof, commitment_status, commitment_revision)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'usd', 'monthly', false, 'card', $9, 'website', md5($2::uuid::text) || md5($1::uuid::text), repeat('b', 64), false, 'active', 1)`,
    [
      side.tenant,
      group,
      options.owner.party ?? null,
      options.owner.donor ?? null,
      side.entity,
      side.binding,
      side.account,
      livemode,
      options.anonymous ?? false,
    ],
  );
  await db.query(
    `INSERT INTO public.recurring_cohorts
      (tenant_id, id, group_id, binding_id, provider_account_id, livemode, customer_id, ctrl_state, cohort_rev)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1)`,
    [
      side.tenant,
      cohort,
      group,
      side.binding,
      side.account,
      livemode,
      customer,
      options.ctrlState,
    ],
  );
  await db.query(
    `INSERT INTO public.recurring_schedule_epochs
      (tenant_id, cohort_id, epoch_num, cadence, giving_tz, anchor_date, anchor_day, effective_date)
     VALUES ($1, $2, 1, 'monthly', 'UTC', current_date, extract(day FROM current_date), current_date)`,
    [side.tenant, cohort],
  );
  await db.query(
    `INSERT INTO public.recurring_execution_legs
      (tenant_id, id, cohort_id, leg_index, binding_epoch, provider_account_id, livemode, sub_id, p_status, is_current)
     VALUES ($1, $2, $3, 1, 1, $4, $5, $6, 'active', true)`,
    [side.tenant, leg, cohort, side.account, livemode, sub],
  );
  await db.query(
    `INSERT INTO public.recurring_lines
      (tenant_id, id, group_id, legal_entity_id, line_num, fund_id, is_fee_cover, status)
     VALUES ($1, $2, $3, $4, 1, $5, false, 'active')`,
    [side.tenant, line, group, side.entity, side.fund],
  );
  await db.query(
    `INSERT INTO public.recurring_line_terms
      (tenant_id, group_id, line_id, term_rev, version_num, fund_id, is_fee_cover, amount_cents, effective_date, by_kind)
     VALUES ($1, $2, $3, 1, 1, $4, false, $5, current_date, 'intake')`,
    [side.tenant, group, line, side.fund, amountCents],
  );
  await db.query(
    `INSERT INTO public.recurring_item_bindings
      (tenant_id, leg_id, line_id, item_id, active_cents, is_current)
     VALUES ($1, $2, $3, $4, $5, true)`,
    [side.tenant, leg, line, item, amountCents],
  );

  return { group, cohort, leg, line };
}

async function seedOpenInvoiceCase(
  db: pg.Client,
  side: Side,
  seeded: { group: string; leg: string },
  options: {
    kind: "amount_mismatch" | "unexpected_period";
    expectedCents: number | null;
    paidCents: number;
    livemode?: boolean;
  },
) {
  const livemode = options.livemode ?? false;
  const invoiceRow = randomUUID();
  const invoiceId = `in_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
  const pi = `pi_${randomUUID().replaceAll("-", "").slice(0, 20)}`;

  const event = await storeEvent(db, side, {
    pi,
    amount: options.paidCents,
    livemode,
  });

  await role(db, null);
  await db.query(
    `INSERT INTO public.recurring_invoices
      (tenant_id, id, group_id, leg_id, term_rev, provider_account_id, livemode, invoice_id, pi_id, due_cents, paid_cents, currency, invoice_status)
     VALUES ($1, $2, $3, $4, 1, $5, $6, $7, $8, $9, $10, 'usd', 'reconciliation_needed')`,
    [
      side.tenant,
      invoiceRow,
      seeded.group,
      seeded.leg,
      side.account,
      livemode,
      invoiceId,
      pi,
      options.expectedCents ?? options.paidCents,
      options.paidCents,
    ],
  );

  const caseId = randomUUID();
  await db.query(
    `INSERT INTO public.recurring_invoice_cases
      (tenant_id, id, inv_row_id, event_id, kind, expected_cents, paid_cents, currency)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'usd')`,
    [
      side.tenant,
      caseId,
      invoiceRow,
      event.id,
      options.kind,
      options.expectedCents,
      options.paidCents,
    ],
  );

  return { caseId, invoiceRow, pi };
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("quarantined recurring gift cohorts", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  afterAll(() => endClean(db));

  it("keeps quarantined cohorts quarantined when their payment binding disconnects while still parking pending ops", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      const ownerA = await person(db, A, { link: true, donor: true });
      const ownerB = await person(db, B, { link: true, donor: true });

      const quarantined = await seedRecurringGroup(db, A, {
        owner: ownerA,
        ctrlState: "quarantined",
        amountCents: 2550,
      });

      const managed = await seedRecurringGroup(db, A, {
        owner: ownerA,
        ctrlState: "managed",
        amountCents: 3175,
      });

      const otherTenant = await seedRecurringGroup(db, B, {
        owner: ownerB,
        ctrlState: "managed",
        amountCents: 1925,
      });

      const queueOp = async (
        target: { group: string; cohort: string },
        seq: number,
        status: "queued" | "retry_wait",
        kind: string,
      ) => {
        await db.query(
          `INSERT INTO public.recurring_provider_ops
            (id, tenant_id, group_id, cohort_id, binding_id, provider_account_id, livemode, cohort_seq, request_kind, idem_key, req_params, req_digest, status, attempts, max_attempts, next_at, unknown_out)
           VALUES ($1, $2, $3, $4, $5, $6, false, $7, $8, $9, '{}'::jsonb, repeat('c', 64), $10, 0, 3, now(), false)`,
          [
            randomUUID(),
            A.tenant,
            target.group,
            target.cohort,
            A.binding,
            A.account,
            seq,
            kind,
            `rec:${target.group}:${kind}:${seq}`,
            status,
          ],
        );
      };

      await queueOp(quarantined, 1, "queued", "update_item_amount");
      await queueOp(quarantined, 2, "retry_wait", "cancel_subscription");
      await queueOp(managed, 1, "queued", "cancel_subscription");

      await db.query(
        "UPDATE public.payment_account_bindings SET status = 'disconnected', disconnected_at = now() WHERE tenant_id = $1 AND id = $2",
        [A.tenant, A.binding],
      );

      const states = await db.query(
        "SELECT id, ctrl_state FROM public.recurring_cohorts WHERE id = ANY($1::uuid[])",
        [[quarantined.cohort, managed.cohort, otherTenant.cohort]],
      );

      const stateById = new Map(
        states.rows.map((row) => [
          String(readColumn(row, "id")),
          String(readColumn(row, "ctrl_state")),
        ]),
      );

      expect(stateById.get(quarantined.cohort)).toBe("quarantined");
      expect(stateById.get(managed.cohort)).toBe("control_lost");
      expect(stateById.get(otherTenant.cohort)).toBe("managed");

      const parked = await db.query(
        `SELECT count(*)::int AS n
           FROM public.recurring_provider_ops
          WHERE tenant_id = $1
            AND status = 'parked'
            AND park_reason = 'binding_disconnected'`,
        [A.tenant],
      );

      expect(readColumn(parked.rows[0], "n")).toBe(3);
    }));

  it.each([
    {
      label: "disconnected test binding",
      status: "disconnected",
      livemode: false,
    },
    { label: "active live-mode binding", status: "active", livemode: true },
    {
      label: "disconnected live-mode binding",
      status: "disconnected",
      livemode: true,
    },
    { label: "active test binding", status: "active", livemode: false },
  ])(
    "preserves quarantined ctrl_state in staff reads on a $label without breaking control_lost or finance visibility",
    ({ status, livemode }) =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const side = livemode ? await liveBinding(db, A) : A;
        const owner = await person(db, side, { link: true, donor: true });

        const quarantined = await seedRecurringGroup(db, side, {
          owner,
          ctrlState: "quarantined",
          livemode,
          anonymous: true,
          amountCents: 2550,
        });

        const managed = await seedRecurringGroup(db, side, {
          owner,
          ctrlState: "managed",
          livemode,
          amountCents: 1875,
        });

        await seedRecurringGroup(db, B, {
          owner: await person(db, B, { link: true, donor: true }),
          ctrlState: "quarantined",
          amountCents: 1450,
        });

        if (status === "disconnected") {
          await db.query(
            "UPDATE public.payment_account_bindings SET status = 'disconnected', disconnected_at = now() WHERE tenant_id = $1 AND id = $2",
            [side.tenant, side.binding],
          );
        }

        const finance = await staff(db, side, "finance");

        const answer = await asCaller(
          db,
          finance,
          "SELECT public.staff_recurring_commitments($1, $2, $3, $4) AS r",
          Object.values(staffCommitmentsArgs(side.tenant, {})),
        );

        const rows = parseRows(answer);

        expect(rows.map((row) => row.group_id).sort()).toEqual(
          [quarantined.group, managed.group].sort(),
        );
        expect(
          rows.find((row) => row.group_id === quarantined.group),
        ).toMatchObject({
          group_id: quarantined.group,
          ctrl_state: "quarantined",
          donor_id: owner.donor,
        });
        expect(
          rows.find((row) => row.group_id === managed.group),
        ).toMatchObject({
          group_id: managed.group,
          ctrl_state:
            status === "disconnected" || livemode ? "control_lost" : "managed",
        });
      }),
  );

  it.each([
    { label: "active test binding", status: "active", livemode: false },
    { label: "pending test binding", status: "pending", livemode: false },
    {
      label: "disconnected test binding",
      status: "disconnected",
      livemode: false,
    },
    { label: "active live-mode binding", status: "active", livemode: true },
    {
      label: "disconnected live-mode binding",
      status: "disconnected",
      livemode: true,
    },
  ])(
    "preserves quarantined ctrl_state and withholds controls in donor reads on a $label",
    ({ status, livemode }) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const side = livemode ? await liveBinding(db, A) : A;
        const owner = await person(db, side, { link: true, donor: true });
        const login = await donorCaller(db, side, owner);

        const quarantined = await seedRecurringGroup(db, side, {
          owner,
          ctrlState: "quarantined",
          livemode,
          amountCents: 2550,
        });

        const managed = await seedRecurringGroup(db, side, {
          owner,
          ctrlState: "managed",
          livemode,
          amountCents: 1875,
        });

        if (status !== "active") {
          await db.query(
            `UPDATE public.payment_account_bindings
                SET status = $3,
                    disconnected_at = CASE WHEN $3 = 'disconnected' THEN now() END
              WHERE tenant_id = $1 AND id = $2`,
            [side.tenant, side.binding, status],
          );
        }

        const normal = parseRows(
          await asCaller(
            db,
            login,
            "SELECT public.donor_recurring_commitments($1, 50) AS r",
            [side.tenant],
          ),
        );

        expect(
          normal.find((row) => row.group_id === quarantined.group),
        ).toMatchObject({
          group_id: quarantined.group,
          ctrl_state: "quarantined",
          can_edit: false,
          can_request_stop: false,
        });
        expect(
          normal.find((row) => row.group_id === managed.group),
        ).toMatchObject({
          group_id: managed.group,
          ctrl_state:
            status !== "active" || livemode ? "control_lost" : "managed",
          can_edit: status === "active" && !livemode,
          can_request_stop:
            !livemode && (status === "active" || status === "disconnected"),
        });

        await expect(
          asCaller(db, login, "SELECT public.cancel_recurring($1, $2, 1, $3)", [
            side.tenant,
            quarantined.group,
            randomUUID(),
          ]),
        ).resolves.toMatchObject({ ok: false, code: "55000" });

        await role(db, null);
        await db.query(
          "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
          [side.tenant],
        );

        const suspended = parseRows(
          await asCaller(
            db,
            login,
            "SELECT public.donor_live_recurring_commitments($1, 50) AS r",
            [side.tenant],
          ),
        );

        expect(
          suspended.find((row) => row.group_id === quarantined.group),
        ).toMatchObject({
          group_id: quarantined.group,
          ctrl_state: "quarantined",
          can_edit: false,
          can_request_stop: false,
        });
      }),
  );

  it("refuses adoption on quarantined cohorts while still allowing control_lost adoption and already-adopted replays", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      const owner = await person(db, A, { link: true, donor: true });
      const adminA = await staff(db, A, "admin");
      const adminB = await staff(db, B, "admin");

      const quarantinedMismatch = await seedRecurringGroup(db, A, {
        owner,
        ctrlState: "quarantined",
        amountCents: 2550,
      });

      const mismatchCase = await seedOpenInvoiceCase(
        db,
        A,
        quarantinedMismatch,
        {
          kind: "amount_mismatch",
          expectedCents: 2550,
          paidCents: 3175,
        },
      );

      const quarantinedUnexpected = await seedRecurringGroup(db, A, {
        owner,
        ctrlState: "quarantined",
        amountCents: 1825,
      });

      const unexpectedCase = await seedOpenInvoiceCase(
        db,
        A,
        quarantinedUnexpected,
        {
          kind: "unexpected_period",
          expectedCents: null,
          paidCents: 1825,
        },
      );

      const controlLost = await seedRecurringGroup(db, A, {
        owner,
        ctrlState: "managed",
        amountCents: 2250,
      });

      const controlLostCase = await seedOpenInvoiceCase(db, A, controlLost, {
        kind: "amount_mismatch",
        expectedCents: 2250,
        paidCents: 2450,
      });

      const adoptedBeforeQuarantine = await seedRecurringGroup(db, A, {
        owner,
        ctrlState: "managed",
        amountCents: 1350,
      });

      const historicalCase = await seedOpenInvoiceCase(
        db,
        A,
        adoptedBeforeQuarantine,
        {
          kind: "amount_mismatch",
          expectedCents: 1350,
          paidCents: 1650,
        },
      );

      const firstAdopt = await asCaller(
        db,
        adminA,
        "SELECT public.adopt_recurring_invoice_case($1, $2, $3, $4) AS r",
        [
          A.tenant,
          historicalCase.caseId,
          JSON.stringify([
            { line_id: adoptedBeforeQuarantine.line, amount_cents: 1650 },
          ]),
          "Adopted before quarantine",
        ],
      );

      expect(firstAdopt).toMatchObject({ ok: true });

      await role(db, null);
      await db.query(
        "UPDATE public.recurring_cohorts SET ctrl_state = 'quarantined' WHERE tenant_id = $1 AND id = $2",
        [A.tenant, adoptedBeforeQuarantine.cohort],
      );
      await db.query(
        "UPDATE public.payment_account_bindings SET status = 'disconnected', disconnected_at = now() WHERE tenant_id = $1 AND id = $2",
        [A.tenant, A.binding],
      );

      const mismatchAttempt = await asCaller(
        db,
        adminA,
        "SELECT public.adopt_recurring_invoice_case($1, $2, $3, $4) AS r",
        [
          A.tenant,
          mismatchCase.caseId,
          JSON.stringify([
            { line_id: quarantinedMismatch.line, amount_cents: 3175 },
          ]),
          "Attempt on quarantined mismatch",
        ],
      );

      expect(mismatchAttempt).toMatchObject({ ok: false, code: "55000" });

      const unexpectedAttempt = await asCaller(
        db,
        adminA,
        "SELECT public.adopt_recurring_invoice_case($1, $2, $3, $4) AS r",
        [
          A.tenant,
          unexpectedCase.caseId,
          JSON.stringify([
            { line_id: quarantinedUnexpected.line, amount_cents: 1825 },
          ]),
          "Attempt on quarantined unexpected period",
        ],
      );

      expect(unexpectedAttempt).toMatchObject({ ok: false, code: "55000" });

      const crossTenantAttempt = await asCaller(
        db,
        adminB,
        "SELECT public.adopt_recurring_invoice_case($1, $2, $3, $4) AS r",
        [
          B.tenant,
          mismatchCase.caseId,
          JSON.stringify([
            { line_id: quarantinedMismatch.line, amount_cents: 3175 },
          ]),
          "Cross-tenant attempt",
        ],
      );

      expect(crossTenantAttempt).toMatchObject({ ok: false, code: "P0002" });

      await role(db, null);

      const blockedEffects = await db.query(
        `SELECT
           (SELECT count(*)::int FROM public.donations WHERE tenant_id = $1 AND stripe_payment_intent_id = ANY($2::text[])) AS donations,
           (SELECT count(*)::int FROM public.recurring_invoice_cases WHERE tenant_id = $1 AND id = ANY($3::uuid[]) AND resolved_at IS NOT NULL) AS resolved,
           (SELECT count(*)::int FROM public.recurring_invoices WHERE tenant_id = $1 AND id = ANY($4::uuid[]) AND donation_id IS NOT NULL) AS linked,
           (SELECT count(*)::int FROM public.audit_logs WHERE tenant_id = $1 AND action = 'recurring_invoice_case_adopted' AND resource_id = ANY($5::text[])) AS audited`,
        [
          A.tenant,
          [mismatchCase.pi, unexpectedCase.pi],
          [mismatchCase.caseId, unexpectedCase.caseId],
          [mismatchCase.invoiceRow, unexpectedCase.invoiceRow],
          [mismatchCase.caseId, unexpectedCase.caseId],
        ],
      );

      expect(blockedEffects.rows).toEqual([
        { donations: 0, resolved: 0, linked: 0, audited: 0 },
      ]);

      const controlLostAdopt = await asCaller(
        db,
        adminA,
        "SELECT public.adopt_recurring_invoice_case($1, $2, $3, $4) AS r",
        [
          A.tenant,
          controlLostCase.caseId,
          JSON.stringify([{ line_id: controlLost.line, amount_cents: 2450 }]),
          "Control-lost payment confirmed",
        ],
      );

      expect(controlLostAdopt).toMatchObject({ ok: true });
      expect(controlLostAdopt.rows[0]?.r).toMatchObject({
        outcome: "adopted",
        case_id: controlLostCase.caseId,
      });

      const replay = await asCaller(
        db,
        adminA,
        "SELECT public.adopt_recurring_invoice_case($1, $2, $3, $4) AS r",
        [
          A.tenant,
          historicalCase.caseId,
          JSON.stringify([
            { line_id: adoptedBeforeQuarantine.line, amount_cents: 1650 },
          ]),
          "Replay after quarantine",
        ],
      );

      expect(replay).toMatchObject({ ok: true });
      expect(replay.rows[0]?.r).toMatchObject({
        outcome: "already_adopted",
        case_id: historicalCase.caseId,
      });
    }));

  it("preserves exact owners and EXECUTE grants across rollback and forward reapply", () =>
    inTx(db, async () => {
      const forward =
        "supabase/migrations/20270268140000_al3338_quarantined_recurring_cohorts.sql";

      const rollback =
        "supabase/migrations/rollback_20270268140000_al3338_quarantined_recurring_cohorts.sql";

      const metadataRow = z.object({
        fn: z.string(),
        owner: z.string(),
        definer: z.boolean(),
        auth_exec: z.boolean(),
        anon_exec: z.boolean(),
        service_exec: z.boolean(),
        guard_exec: z.boolean(),
      });

      const inspectMetadata = async () => {
        await role(db, null);

        const result = await db.query(
          `SELECT p.oid::regprocedure::text AS fn,
                  pg_get_userbyid(p.proowner) AS owner,
                  p.prosecdef AS definer,
                  has_function_privilege('authenticated', p.oid, 'execute') AS auth_exec,
                  has_function_privilege('anon', p.oid, 'execute') AS anon_exec,
                  has_function_privilege('service_role', p.oid, 'execute') AS service_exec,
                  has_function_privilege('tenant_guard', p.oid, 'execute') AS guard_exec
             FROM pg_catalog.pg_proc AS p
            WHERE p.oid = ANY(ARRAY[
              'private.park_disconnected_recurring_ops()'::regprocedure,
              'private.recurring_donor_page(uuid,uuid,integer,uuid,boolean)'::regprocedure,
              'tenant_guard.adopt_recurring_invoice_case(uuid,uuid,jsonb,text)'::regprocedure,
              'tenant_guard.staff_recurring_commitments(uuid,uuid,text,integer)'::regprocedure
            ])
            ORDER BY 1`,
        );

        return z.array(metadataRow).parse(result.rows);
      };

      const expectedMetadata = [
        {
          fn: "private.park_disconnected_recurring_ops()",
          owner: "postgres",
          definer: false,
          auth_exec: false,
          anon_exec: false,
          service_exec: false,
          guard_exec: false,
        },
        {
          fn: "private.recurring_donor_page(uuid,uuid,integer,uuid,boolean)",
          owner: "postgres",
          definer: false,
          auth_exec: false,
          anon_exec: false,
          service_exec: false,
          guard_exec: true,
        },
        {
          fn: "tenant_guard.adopt_recurring_invoice_case(uuid,uuid,jsonb,text)",
          owner: "tenant_guard",
          definer: true,
          auth_exec: true,
          anon_exec: false,
          service_exec: false,
          guard_exec: true,
        },
        {
          fn: "tenant_guard.staff_recurring_commitments(uuid,uuid,text,integer)",
          owner: "tenant_guard",
          definer: true,
          auth_exec: true,
          anon_exec: false,
          service_exec: false,
          guard_exec: true,
        },
      ];

      await expect(inspectMetadata()).resolves.toEqual(expectedMetadata);

      await db.query(migrationBody(rollback));
      await expect(inspectMetadata()).resolves.toEqual(expectedMetadata);

      const { A } = await seedTwoTenants(db);
      const owner = await person(db, A, { link: true, donor: true });

      const rolledBack = await seedRecurringGroup(db, A, {
        owner,
        ctrlState: "quarantined",
        amountCents: 2050,
      });

      await db.query(
        "UPDATE public.payment_account_bindings SET status = 'disconnected', disconnected_at = now() WHERE tenant_id = $1 AND id = $2",
        [A.tenant, A.binding],
      );
      expect(
        readColumn(
          (
            await db.query(
              "SELECT ctrl_state FROM public.recurring_cohorts WHERE id = $1",
              [rolledBack.cohort],
            )
          ).rows[0],
          "ctrl_state",
        ),
      ).toBe("control_lost");

      await db.query(migrationBody(forward));
      await expect(inspectMetadata()).resolves.toEqual(expectedMetadata);

      const restored = await seedRecurringGroup(db, A, {
        owner,
        ctrlState: "quarantined",
        amountCents: 2150,
      });

      const finance = await staff(db, A, "finance");

      const rows = parseRows(
        await asCaller(
          db,
          finance,
          "SELECT public.staff_recurring_commitments($1, $2, $3, $4) AS r",
          Object.values(staffCommitmentsArgs(A.tenant, {})),
        ),
      );

      expect(rows.find((row) => row.group_id === restored.group)).toMatchObject(
        {
          group_id: restored.group,
          ctrl_state: "quarantined",
        },
      );
    }));
});
