import { randomUUID } from "node:crypto";
import { donorRecurring } from "../../../../packages/api/src/donor-portal/recurring";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  inTx,
  person,
  role,
  seedTwoTenants,
} from "../issue-2681/wp8a-rest1-harness";

type Caller = { user: string; tenant: string; assignment: string };

async function donorLogin(
  db: pg.Client,
  side: { tenant: string },
  login: { user: string },
): Promise<Caller> {
  await role(db, null);

  const { rows } = await db.query(
    "insert into authz.memberships(tenant_id,user_id,role,is_active) values ($1,$2,'donor',true) returning id",
    [side.tenant, login.user],
  );

  return { user: login.user, tenant: side.tenant, assignment: rows[0].id };
}

function callerRpc(db: pg.Client, who: Caller) {
  return async (name: string, args: Record<string, unknown>) => {
    const named = Object.keys(args).map((arg, i) => `${arg} => $${i + 1}`);

    const result = await asCaller(
      db,
      who,
      `select public.${name}(${named.join(",")}) as data`,
      Object.values(args),
    );

    return {
      data: result.rows[0]?.data,
      error: result.ok ? null : { code: result.code, message: result.message },
    };
  };
}

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migration database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("monthly donor commands", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  beforeAll(async () => {
    await db.connect();
  });

  afterAll(async () => {
    await db.end();
  });

  it("answers only the signed-in donor's own assignment, never the service role", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      const owner = await person(db, A, { link: true, donor: true });
      const login = await donorLogin(db, A, owner);
      const sql = "select public.donor_recurring_commitments($1,50) as gifts";
      expect(await asCaller(db, login, sql, [A.tenant])).toMatchObject({
        ok: true,
        rows: [{ gifts: [] }],
      });
      expect(await asCaller(db, login, sql, [B.tenant])).toMatchObject({
        code: "42501",
      });
      await role(db, "service_role");
      expect(await attempt(db, sql, [A.tenant])).toMatchObject({
        code: "42501",
      });
      await role(db, null);
    }));

  it("isolates the linked donor, versions only the changed line, queues a verified card and keeps a stop pending", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      const owner = await person(db, A, { link: true, donor: true });
      const other = await person(db, A, { link: true, donor: true });
      const ownerLogin = await donorLogin(db, A, owner);
      const otherLogin = await donorLogin(db, A, other);

      const group = randomUUID();
      const cohort = randomUUID();
      const leg = randomUUID();
      const line = randomUUID();
      const sibling = randomUUID();
      await db.query(
        `insert into public.recurring_groups
      (tenant_id,id,party_id,donor_id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,cover_fees,pm_class,is_anonymous,surface,key_digest,req_digest,needs_proof,status,revision)
      values ($1,$2,$3,$4,$5,$6,$7,false,'usd','monthly',false,'card',false,'website',$2::uuid::text,'digest',false,'past_due',1)`,
        [
          A.tenant,
          group,
          owner.party,
          owner.donor,
          A.entity,
          A.binding,
          A.account,
        ],
      );
      await db.query(
        `insert into public.recurring_cohorts(tenant_id,id,group_id,binding_id,provider_account_id,livemode,customer_id,ctrl_state,cohort_rev)
      values($1,$2,$3,$4,$5,false,'cus_Example','managed',1)`,
        [A.tenant, cohort, group, A.binding, A.account],
      );
      await db.query(
        `insert into public.recurring_schedule_epochs(tenant_id,cohort_id,epoch_num,cadence,giving_tz,anchor_date,anchor_day,effective_date)
      values($1,$2,1,'monthly','UTC',current_date,extract(day from current_date),current_date)`,
        [A.tenant, cohort],
      );
      await db.query(
        `insert into public.recurring_execution_legs(tenant_id,id,cohort_id,leg_index,binding_epoch,provider_account_id,livemode,sub_id,is_current)
      values($1,$2,$3,1,1,$4,false,'sub_Example',true)`,
        [A.tenant, leg, cohort, A.account],
      );

      for (const [i, id] of [line, sibling].entries()) {
        await db.query(
          `insert into public.recurring_lines(tenant_id,id,group_id,legal_entity_id,line_num,fund_id,is_fee_cover,status)
        values($1,$2,$3,$4,$5,$6,false,'active')`,
          [A.tenant, id, group, A.entity, i + 1, A.fund],
        );
        await db.query(
          `insert into public.recurring_line_terms(tenant_id,group_id,line_id,term_rev,version_num,fund_id,is_fee_cover,amount_cents,effective_date,by_kind)
        values($1,$2,$3,1,1,$4,false,500,current_date,'intake')`,
          [A.tenant, group, id, A.fund],
        );
        await db.query(
          `insert into public.recurring_item_bindings(tenant_id,leg_id,line_id,item_id,active_cents,is_current)
        values($1,$2,$3,$4,500,true)`,
          [A.tenant, leg, id, `si_Item${i}`],
        );
      }

      await db.query(
        `insert into public.recurring_invoices(tenant_id,group_id,leg_id,provider_account_id,livemode,invoice_id,due_cents,paid_cents,currency,status)
      values($1,$2,$3,$4,false,'in_Missed',1000,0,'usd','payment_failed')`,
        [A.tenant, group, leg, A.account],
      );

      const portal = (who = ownerLogin, tenantId = A.tenant) =>
        donorRecurring({
          rpc: callerRpc(db, who),
          tenantId,
          adapter: {
            createSetupIntent: async () => ({
              setupIntentId: "seti_Example",
              clientSecret: "fixture",
            }),
            retrieveSetupIntent: async () => ({
              id: "seti_Example",
              status: "succeeded",
              customer: "cus_Example",
              usage: "off_session",
              livemode: false,
              payment_method: {
                id: "pm_Example",
                customer: "cus_Example",
                type: "card",
                card: {
                  brand: "visa",
                  last4: "4242",
                  exp_month: 5,
                  exp_year: 2031,
                },
              },
            }),
          },
        });

      const command = {
        revision: 1,
        key: randomUUID(),
        lineId: line,
        cents: 700,
        fee: 0,
      };

      expect(await portal().list()).toMatchObject([
        { amount_cents: 1000, invoice_status: "payment_failed" },
      ]);
      expect(await portal(otherLogin).list()).toEqual([]);
      await expect(portal(otherLogin).amount(group, command)).rejects.toThrow();
      await expect(
        portal(ownerLogin, B.tenant).cancel(group, {
          revision: 1,
          key: randomUUID(),
        }),
      ).rejects.toThrow();
      await db.query(
        "update public.recurring_groups set needs_proof=true where id=$1",
        [group],
      );
      expect(await portal().list()).toEqual([]);
      await expect(portal().setup(group, { revision: 1 })).rejects.toThrow();
      await expect(
        portal().cancel(group, { revision: 1, key: randomUUID() }),
      ).rejects.toThrow();
      await db.query(
        "update public.recurring_groups set needs_proof=false where id=$1",
        [group],
      );
      await db.query(
        "update public.recurring_cohorts set ctrl_state='control_lost' where id=$1",
        [cohort],
      );
      await expect(portal().amount(group, command)).rejects.toThrow();
      await db.query(
        "update public.recurring_cohorts set ctrl_state='managed' where id=$1",
        [cohort],
      );
      const changed = await portal().amount(group, command);
      expect(changed).toMatchObject({
        new_total_cents: 1200,
        revision: 2,
        term_rev: 2,
      });
      expect(await portal().amount(group, command)).toMatchObject({
        op_id: changed.op_id,
      });
      await expect(
        portal().amount(group, { ...command, cents: 800 }),
      ).rejects.toThrow();
      expect(
        (
          await db.query(
            "select line_id from public.recurring_line_terms where group_id=$1 and term_rev=2",
            [group],
          )
        ).rows,
      ).toEqual([{ line_id: line }]);
      const setup = await portal().setup(group, { revision: 2 });

      const card = {
        revision: 2,
        key: randomUUID(),
        setupId: setup.setupId,
        setupIntentId: setup.setupIntentId,
      };

      const queued = await portal().confirm(group, card);

      expect(await portal().confirm(group, card)).toMatchObject({
        op_id: queued.op_id,
      });

      const cancel = { revision: 3, key: randomUUID() };
      await portal().cancel(group, cancel);
      await portal().cancel(group, cancel);
      expect(await portal().list()).toMatchObject([
        {
          status: "stop_pending",
          next_date: null,
          invoice_status: "payment_failed",
        },
      ]);
      expect(
        (
          await db.query(
            "select request_kind from public.recurring_provider_ops where group_id=$1 order by cohort_seq",
            [group],
          )
        ).rows.map((row) => row.request_kind),
      ).toEqual([
        "update_item_amount",
        "set_payment_method",
        "cancel_subscription",
      ]);
    }));
});
