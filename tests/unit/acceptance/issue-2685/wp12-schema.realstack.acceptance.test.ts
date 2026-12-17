import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  enterAs,
  existingDonor,
  inTx,
  role,
  seedTwoTenants,
  storeEvent,
} from "../issue-2681/wp8a-rest1-harness";
import type { Side } from "../issue-2681/wp8a-rest1-harness";
import { createProviderSession } from "../shared/provider-session";
import manifest from "../../../../docs/security/field-policies/manifest.json";

test("keeps intake and raw provider request data out of every projection", () => {
  const hidden = {
    mission_control: "---",
    donor: "---",
    missionary: "---",
    public: "---",
    export: "---",
  };

  expect(manifest.record_types).toMatchObject({
    recurring_provider_ops: { req_params: hidden, res_payload: hidden },
    recurring_intake_contacts: { email: hidden, address: hidden },
  });
});

const tables = [
  "donor_provider_customers",
  "recurring_groups",
  "recurring_intake_contacts",
  "recurring_lines",
  "recurring_line_terms",
  "recurring_cohorts",
  "recurring_schedule_epochs",
  "recurring_execution_legs",
  "recurring_item_bindings",
  "recurring_occurrences",
  "recurring_invoices",
  "recurring_invoice_effects",
  "recurring_invoice_cases",
  "recurring_provider_ops",
  "recurring_pm_setups",
] as const;

const sealed = [
  "recurring_intake_contacts",
  "recurring_line_terms",
  "recurring_schedule_epochs",
  "recurring_invoice_effects",
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("monthly giving storage", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(async () => {
    await db.connect();
  });

  afterAll(async () => {
    await db.end();
  });

  async function createGroup(side: Side) {
    const id = randomUUID();

    await db.query(
      `INSERT INTO public.recurring_groups
        (tenant_id,id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,cover_fees,pm_class,is_anonymous,surface,key_digest,req_digest,needs_proof,commitment_status,commitment_revision)
       VALUES ($1,$2,$3,$4,$5,false,'usd','monthly',false,'card',false,'website',$6,repeat('b',64),false,'active',1)`,
      [
        side.tenant,
        id,
        side.entity,
        side.binding,
        side.account,
        id.replaceAll("-", "").repeat(2),
      ],
    );

    return id;
  }

  it("refuses a live group on a test binding even when the account exists in both modes", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const group = await createGroup(A);

      await db.query(
        `WITH intent AS (
           INSERT INTO public.payment_onboarding_intents
             (tenant_id,legal_entity_id,livemode,version,status,reason,created_by,assignment_id,provider_account_id,confirmed_at)
           VALUES ($1,$2,true,1,'confirmed','Live mode',gen_random_uuid(),gen_random_uuid(),$3,now())
           RETURNING id,tenant_id,legal_entity_id,provider_account_id,livemode,confirmed_at
         )
         INSERT INTO public.payment_provider_accounts
           (tenant_id,legal_entity_id,provider_account_id,livemode,onboarding_intent_id,confirmed_at)
         SELECT tenant_id,legal_entity_id,provider_account_id,livemode,id,confirmed_at FROM intent`,
        [A.tenant, A.entity, A.account],
      );

      await expect(
        attempt(
          db,
          "UPDATE public.recurring_groups SET livemode=true WHERE tenant_id=$1 AND id=$2",
          [A.tenant, group],
        ),
      ).resolves.toMatchObject({ code: "23503" });
    }));

  it("refuses terms filed under a different group in the same organization", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const group = await createGroup(A);
      const otherGroup = await createGroup(A);
      const line = randomUUID();

      await db.query(
        `INSERT INTO public.recurring_lines (tenant_id,id,group_id,legal_entity_id,line_num,fund_id,is_fee_cover,status)
         VALUES ($1,$2,$3,$4,1,$5,false,'active')`,
        [A.tenant, line, group, A.entity, A.fund],
      );

      const insert = `INSERT INTO public.recurring_line_terms
        (tenant_id,group_id,line_id,term_rev,version_num,fund_id,is_fee_cover,amount_cents,effective_date,by_kind)
        VALUES ($1,$2,$3,1,1,$4,false,500,'2027-01-31','intake')`;

      await expect(
        attempt(db, insert, [A.tenant, otherGroup, line, A.fund]),
      ).resolves.toMatchObject({ code: "23503" });
      await db.query(insert, [A.tenant, group, line, A.fund]);
    }));

  it.each(["draft", "open", "payment_failed", "reconciliation_needed"])(
    "allows suspension but refuses closure with a live group, unresolved operation or %s",
    (blocker) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const operator = randomUUID();
        await db.query("INSERT INTO auth.users (id) VALUES ($1)", [operator]);
        await db.query("DELETE FROM authz.memberships WHERE user_id=$1", [
          operator,
        ]);
        await db.query(
          "INSERT INTO authz.platform_operators(user_id,added_by,reason) VALUES ($1,'closure','Monthly gift closure test')",
          [operator],
        );
        const session = await createProviderSession(db, operator);
        await db.query("SELECT set_config('request.jwt.claims',$1,true)", [
          JSON.stringify({
            sub: operator,
            role: "authenticated",
            aal: "aal2",
            session_id: session,
          }),
        ]);

        const group = await createGroup(A);
        const cohort = randomUUID();

        const status = async (value: string) => {
          await role(db, "authenticated");

          const result = await attempt(
            db,
            "SELECT public.set_tenant_status($1,$2,'monthly gift closure')",
            [A.tenant, value],
          );

          await role(db, null);

          return result;
        };

        const refused = {
          code: "40001",
          message: "tenant_has_active_obligations",
        };

        await expect(status("suspended")).resolves.toMatchObject({ ok: true });
        await expect(status("closed")).resolves.toMatchObject(refused);
        await db.query(
          "UPDATE public.recurring_groups SET commitment_status='cancelled' WHERE tenant_id=$1 AND id=$2",
          [A.tenant, group],
        );
        await db.query(
          `INSERT INTO public.recurring_cohorts (tenant_id,id,group_id,binding_id,provider_account_id,livemode,ctrl_state,cohort_rev)
      VALUES ($1,$2,$3,$4,$5,false,'managed',1)`,
          [A.tenant, cohort, group, A.binding, A.account],
        );
        await db.query(
          `INSERT INTO public.recurring_provider_ops
      (tenant_id,cohort_id,group_id,binding_id,provider_account_id,livemode,cohort_seq,request_kind,idem_key,req_params,req_digest,status,attempts,max_attempts,next_at,unknown_out)
      VALUES ($1,$2,$3,$4,$5,false,1,'cancel_subscription','rec:'||$3::uuid||':cancel','{}',repeat('c',64),'queued',0,8,now(),false)`,
          [A.tenant, cohort, group, A.binding, A.account],
        );
        await expect(status("closed")).resolves.toMatchObject(refused);
        await db.query(
          "UPDATE public.recurring_provider_ops SET status='abandoned',unknown_out=true WHERE tenant_id=$1",
          [A.tenant],
        );
        await expect(status("closed")).resolves.toMatchObject(refused);
        await db.query(
          "UPDATE public.recurring_provider_ops SET unknown_out=false WHERE tenant_id=$1",
          [A.tenant],
        );

        const leg = randomUUID();
        const invoice = randomUUID();

        await db.query(
          `INSERT INTO public.recurring_execution_legs
          (tenant_id,id,cohort_id,leg_index,binding_epoch,provider_account_id,livemode,is_current,sub_id,p_status)
         VALUES ($1,$2,$3,1,1,$4,false,false,'sub_Closed','canceled')`,
          [A.tenant, leg, cohort, A.account],
        );
        await db.query(
          `INSERT INTO public.recurring_invoices
          (tenant_id,id,group_id,leg_id,provider_account_id,livemode,invoice_id,due_cents,paid_cents,currency,invoice_status)
         VALUES ($1,$2,$3,$4,$5,false,'in_close',500,400,'usd',$6)`,
          [A.tenant, invoice, group, leg, A.account, blocker],
        );

        if (blocker !== "reconciliation_needed") {
          const event = await storeEvent(db, A, { type: "invoice.paid" });

          await db.query(
            "UPDATE public.stripe_connect_events SET processing_status='processed' WHERE tenant_id=$1 AND id=$2",
            [A.tenant, event.id],
          );
          await db.query(
            `INSERT INTO public.recurring_invoice_cases
            (tenant_id,inv_row_id,event_id,kind,expected_cents,paid_cents,currency)
           VALUES ($1,$2,$3,'amount_mismatch',500,400,'usd')`,
            [A.tenant, invoice, event.id],
          );
        }

        await expect(status("closed")).resolves.toMatchObject(refused);

        if (blocker === "reconciliation_needed") {
          await db.query(
            "UPDATE public.recurring_invoices SET invoice_status='void' WHERE tenant_id=$1 AND id=$2",
            [A.tenant, invoice],
          );
        } else {
          await db.query(
            "UPDATE public.recurring_invoice_cases SET resolved_at=now(),res_outcome='dismissed' WHERE tenant_id=$1 AND inv_row_id=$2",
            [A.tenant, invoice],
          );
          await expect(status("closed")).resolves.toMatchObject(refused);
          await db.query(
            "UPDATE public.recurring_invoices SET paid_cents=due_cents WHERE tenant_id=$1 AND id=$2",
            [A.tenant, invoice],
          );
        }

        await expect(status("closed")).resolves.toMatchObject({ ok: true });
      }),
  );

  it("limits service reads of invoice cases to organization and resolution time", async () => {
    const { rows } = await db.query(
      `SELECT attname FROM pg_attribute
       WHERE attrelid = 'public.recurring_invoice_cases'::regclass
         AND attnum > 0 AND NOT attisdropped
         AND has_column_privilege('service_role', attrelid, attnum, 'SELECT')
       ORDER BY attname`,
    );

    expect(rows.map((row) => row.attname)).toEqual([
      "resolved_at",
      "tenant_id",
    ]);
  });

  it("forces row security and gives neither browser role any direct privileges", async () => {
    const { rows } = await db.query<{ relname: string }>(
      `
      SELECT c.relname FROM pg_class c
      WHERE c.relnamespace='public'::regnamespace AND c.relname=ANY($1)
        AND c.relrowsecurity AND c.relforcerowsecurity
        AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated']) r
          WHERE has_any_column_privilege(r,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
             OR has_table_privilege(r,c.oid,'DELETE,TRUNCATE,TRIGGER'))`,
      [tables],
    );

    expect(rows.map((row) => row.relname).sort()).toEqual([...tables].sort());
  });

  it(
    "isolates each stored fact and refuses changes to the four sealed histories",
    () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const donor = await existingDonor(db, A, { name: "Monthly donor" });
        const event = await storeEvent(db, A, {});
        const user = randomUUID();
        await db.query("INSERT INTO auth.users (id) VALUES ($1)", [user]);

        const group = randomUUID();
        const line = randomUUID();
        const cohort = randomUUID();
        const epoch = randomUUID();
        const leg = randomUUID();
        const invoice = randomUUID();

        const binding = {
          binding_id: A.binding,
          provider_account_id: A.account,
          livemode: false,
        };

        const account = { provider_account_id: A.account, livemode: false };
        const target = { fund_id: A.fund, is_fee_cover: false };

        const rows = {
          donor_provider_customers: {
            donor_id: donor,
            ...binding,
            customer_id: "cus_test",
          },
          recurring_groups: {
            id: group,
            donor_id: donor,
            legal_entity_id: A.entity,
            ...binding,
            currency: "usd",
            cadence: "monthly",
            cover_fees: false,
            pm_class: "card",
            is_anonymous: false,
            surface: "website",
            key_digest: "a".repeat(64),
            req_digest: "b".repeat(64),
            needs_proof: false,
            commitment_status: "active",
            commitment_revision: 1,
          },
          recurring_intake_contacts: {
            group_id: group,
            email: "guest@example.test",
            email_confirmed: false,
          },
          recurring_lines: {
            id: line,
            group_id: group,
            legal_entity_id: A.entity,
            line_num: 1,
            ...target,
            status: "active",
          },
          recurring_line_terms: {
            group_id: group,
            line_id: line,
            term_rev: 1,
            version_num: 1,
            ...target,
            amount_cents: 500,
            effective_date: "2027-01-31",
            by_kind: "intake",
          },
          recurring_cohorts: {
            id: cohort,
            group_id: group,
            ...binding,
            ctrl_state: "managed",
            cohort_rev: 1,
          },
          recurring_schedule_epochs: {
            id: epoch,
            cohort_id: cohort,
            epoch_num: 1,
            cadence: "monthly",
            giving_tz: "UTC",
            anchor_date: "2027-01-31",
            anchor_day: 31,
            effective_date: "2027-01-31",
          },
          recurring_execution_legs: {
            id: leg,
            cohort_id: cohort,
            leg_index: 1,
            binding_epoch: 1,
            ...account,
            sub_id: "sub_test",
            is_current: true,
          },
          recurring_item_bindings: {
            leg_id: leg,
            line_id: line,
            item_id: "si_test",
            active_cents: 500,
            is_current: true,
          },
          recurring_occurrences: {
            cohort_id: cohort,
            leg_id: leg,
            epoch_id: epoch,
            term_rev: 1,
            occ_num: 1,
            scheduled_date: "2027-01-31",
            expected_cents: 500,
            status: "invoiced",
          },
          recurring_invoices: {
            id: invoice,
            group_id: group,
            leg_id: leg,
            ...account,
            invoice_id: "in_test",
            due_cents: 500,
            paid_cents: 400,
            currency: "usd",
            invoice_status: "reconciliation_needed",
          },
          recurring_invoice_effects: {
            inv_row_id: invoice,
            event_id: event.id,
            ...account,
            invoice_id: "in_test",
            effect_kind: "paid",
            amount_cents: 400,
            provider_at: new Date(),
          },
          recurring_invoice_cases: {
            inv_row_id: invoice,
            event_id: event.id,
            kind: "amount_mismatch",
            expected_cents: 500,
            paid_cents: 400,
            currency: "usd",
          },
          recurring_provider_ops: {
            group_id: group,
            cohort_id: cohort,
            cohort_seq: 1,
            ...binding,
            request_kind: "cancel_subscription",
            idem_key: `rec:${group}:cancel`,
            req_params: {},
            req_digest: "c".repeat(64),
            status: "queued",
            attempts: 0,
            max_attempts: 8,
            next_at: new Date(),
            unknown_out: false,
          },
          recurring_pm_setups: {
            cohort_id: cohort,
            ...binding,
            customer_id: "cus_test",
            req_user_id: user,
            status: "created",
          },
        };

        for (const table of tables) {
          const row = { tenant_id: A.tenant, ...rows[table] };

          const insert = `INSERT INTO public.${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(
            row,
          )
            .map((_, i) => `$${i + 1}`)
            .join(",")})`;

          await enterAs(db, "tenant_guard", B.tenant);
          await expect(
            attempt(db, insert, Object.values(row)),
            table,
          ).resolves.toMatchObject({ code: "42501" });
          await enterAs(db, "tenant_guard", A.tenant);
          await db.query(insert, Object.values(row));
          const read = `SELECT 1 FROM public.${table} WHERE tenant_id=$1`;
          expect((await db.query(read, [A.tenant])).rowCount, table).toBe(1);
          await enterAs(db, "tenant_guard", B.tenant);
          expect((await db.query(read, [A.tenant])).rowCount, table).toBe(0);

          if (!sealed.includes(table)) {
            expect(
              (
                await db.query(
                  `UPDATE public.${table} SET updated_at=now() WHERE tenant_id=$1`,
                  [A.tenant],
                )
              ).rowCount,
              table,
            ).toBe(0);
          }
        }

        await role(db, null);

        for (const table of sealed) {
          for (const change of [
            `UPDATE public.${table} SET created_at=now()`,
            `DELETE FROM public.${table}`,
          ]) {
            await expect(
              attempt(db, `${change} WHERE tenant_id=$1`, [A.tenant]),
              table,
            ).resolves.toMatchObject({
              code: "23514",
              message: "posted_fact_immutable",
            });
          }
        }
      }),
    30_000,
  );
});
