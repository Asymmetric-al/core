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

  async function stoppableGift(workerName?: string) {
    const { A } = await seedTwoTenants(db);
    const owner = await person(db, A, { link: true, donor: true });

    const worker = workerName
      ? (await person(db, A, { worker: true, partyName: workerName })).worker!
      : null;

    const fund = worker ? null : A.fund;
    const login = await donorLogin(db, A, owner);
    const group = randomUUID();
    const cohort = randomUUID();
    const leg = randomUUID();
    const line = randomUUID();
    await db.query(
      `insert into public.recurring_groups
      (tenant_id,id,party_id,donor_id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,cover_fees,pm_class,is_anonymous,surface,key_digest,req_digest,needs_proof,status,revision)
      values ($1,$2,$3,$4,$5,$6,$7,false,'usd','monthly',false,'card',false,'website',$2::uuid::text,'digest',false,'active',1)`,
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
    await db.query(
      `insert into public.recurring_lines(tenant_id,id,group_id,legal_entity_id,line_num,fund_id,missionary_id,is_fee_cover,status)
      values($1,$2,$3,$4,1,$5,$6,false,'active')`,
      [A.tenant, line, group, A.entity, fund, worker],
    );
    await db.query(
      `insert into public.recurring_line_terms(tenant_id,group_id,line_id,term_rev,version_num,fund_id,missionary_id,is_fee_cover,amount_cents,effective_date,by_kind)
      values($1,$2,$3,1,1,$4,$5,false,500,current_date,'intake')`,
      [A.tenant, group, line, fund, worker],
    );
    await db.query(
      `insert into public.recurring_item_bindings(tenant_id,leg_id,line_id,item_id,active_cents,is_current)
      values($1,$2,$3,'si_Item0',500,true)`,
      [A.tenant, leg, line],
    );

    const codes: (string | undefined)[] = [];
    const rpc = callerRpc(db, login);

    const portal = donorRecurring({
      rpc: async (name: string, args: Record<string, unknown>) => {
        const answer = await rpc(name, args);
        codes.push(answer.error?.code);

        return answer;
      },
      tenantId: A.tenant,
      adapter: {
        createSetupIntent: async () => {
          throw new Error("unused");
        },
        retrieveSetupIntent: async () => {
          throw new Error("unused");
        },
      },
    });

    const refusal = async (call: Promise<unknown>) => {
      await expect(call).rejects.toThrow();

      return codes.at(-1);
    };

    const ops = async () =>
      (
        await db.query(
          "select id, request_kind, status, attempts from public.recurring_provider_ops where group_id=$1 order by cohort_seq",
          [group],
        )
      ).rows;

    const revision = async () =>
      (
        await db.query(
          "select revision from public.recurring_groups where id=$1",
          [group],
        )
      ).rows[0].revision as number;

    return { A, group, cohort, line, portal, refusal, ops, revision };
  }

  it("refuses a change to the same amount and queues nothing", () =>
    inTx(db, async () => {
      const { group, line, portal, refusal, ops } = await stoppableGift();

      expect(
        await refusal(
          portal.amount(group, {
            revision: 1,
            key: randomUUID(),
            lineId: line,
            cents: 500,
            fee: 0,
          }),
        ),
      ).toBe("22023");
      expect(await ops()).toEqual([]);
    }));

  it("lists a gift that supports a missionary, named by the worker's public name", () =>
    inTx(db, async () => {
      const { group, line, portal } = await stoppableGift("Public Worker Name");

      await expect(portal.list()).resolves.toMatchObject([
        {
          group_id: group,
          lines: [{ line_id: line, label: "Public Worker Name" }],
        },
      ]);
    }));

  it("lets a donor read the state and revision of their own gift and the state of its invoices", () =>
    inTx(db, async () => {
      expect(
        (
          await db.query(
            `select record_type, field_key, visible from public.field_policies
              where tenant_id is null and surface = 'donor'
                and (record_type, field_key) in (('recurring_groups','status'),('recurring_groups','revision'),('recurring_invoices','status'))
              order by record_type, field_key`,
          )
        ).rows,
      ).toEqual([
        {
          record_type: "recurring_groups",
          field_key: "revision",
          visible: true,
        },
        { record_type: "recurring_groups", field_key: "status", visible: true },
        {
          record_type: "recurring_invoices",
          field_key: "status",
          visible: true,
        },
      ]);
    }));

  it("never answers that a change will happen when nothing can send it, and sends a dead cancellation again", () =>
    inTx(db, async () => {
      const { group, cohort, line, portal, refusal, ops, revision } =
        await stoppableGift();

      const change = {
        revision: 1,
        key: randomUUID(),
        lineId: line,
        cents: 700,
        fee: 0,
      };

      await portal.amount(group, change);
      const [amount] = await ops();
      await db.query(
        "update public.recurring_provider_ops set status='dead_letter',park_reason='dead_letter',parked_at=now(),attempts=8 where id=$1",
        [amount.id],
      );
      expect(await refusal(portal.amount(group, change))).toBe("55000");

      await db.query(
        "update public.recurring_provider_ops set status='parked',park_reason='outcome_unknown',unknown_out=true where id=$1",
        [amount.id],
      );
      expect(
        await refusal(
          portal.amount(group, {
            ...change,
            revision: await revision(),
            key: randomUUID(),
            cents: 900,
          }),
        ),
      ).toBe("55000");

      const stop = { revision: await revision(), key: randomUUID() };
      await portal.cancel(group, stop);
      const cancel = (await ops()).at(-1)!;
      expect(cancel).toMatchObject({
        request_kind: "cancel_subscription",
        status: "queued",
      });

      for (const dead of [
        "status='dead_letter',park_reason='dead_letter',attempts=8",
        "status='refused',park_reason=NULL,attempts=1",
        "status='parked',park_reason='outcome_unknown',unknown_out=true,attempts=8",
      ]) {
        await db.query(
          `update public.recurring_provider_ops set ${dead},parked_at=now(),sent_at=now()-interval '1 day',send_deadline=now()-interval '1 hour',next_at=now()+interval '1 day' where id=$1`,
          [cancel.id],
        );
        expect(
          await portal.cancel(group, {
            revision: await revision(),
            key: randomUUID(),
          }),
        ).toMatchObject({ op_id: cancel.id, status: "stop_pending" });
        expect(
          (
            await db.query(
              "select status, attempts, send_deadline, park_reason, next_at <= clock_timestamp() as due from public.recurring_provider_ops where id=$1",
              [cancel.id],
            )
          ).rows[0],
        ).toEqual({
          status: "queued",
          attempts: 0,
          send_deadline: null,
          park_reason: null,
          due: true,
        });
      }

      await db.query(
        "update public.recurring_provider_ops set status='dead_letter',park_reason='dead_letter' where id=$1",
        [cancel.id],
      );
      expect(await portal.cancel(group, stop)).toMatchObject({
        op_id: cancel.id,
      });
      expect((await ops()).at(-1)).toMatchObject({ status: "queued" });

      await db.query(
        "update public.recurring_cohorts set ctrl_state='control_lost' where id=$1",
        [cohort],
      );
      expect(
        await refusal(
          portal.cancel(group, {
            revision: await revision(),
            key: randomUUID(),
          }),
        ),
      ).toBe("55000");
    }));
});
