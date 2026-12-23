import { randomUUID } from "node:crypto";
import * as pg from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  readColumn,
  readInteger,
  readRow,
  readRowId,
  readRows,
} from "../../../fixtures/pg-results";
import { DonorCommitment } from "../../../../packages/api/src/donate/recurring-contract";
import { donorRecurring } from "../../../../packages/api/src/donor-portal/recurring";
import {
  cancelCommitmentAsStaff,
  listStaffCommitments,
} from "../../../../packages/api/src/admin/recurring/service";
import {
  claimArgs,
  reportArgs,
} from "../../../../packages/api/src/donate/recurring-operations/run";
import { supportArgs } from "../../../../packages/api/src/missionary-portal/recurring-support";
import { invoiceApplyArgs } from "../../../../packages/api/src/stripe/payment-event-types";
import { migrationBody } from "../issue-2674/harness";
import {
  endClean,
  launch,
  secondEntityBinding,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claimEvent,
  inTx,
  person,
  requiredFixture,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
} from "../issue-2681/wp8a-rest1-harness";

import type { Database, Tables } from "@asym/database/types";
import type { DonorRecurringRpc } from "../../../../packages/api/src/donor-portal/recurring";
import type { RecurringSession } from "../../../../packages/api/src/admin/recurring/service";
import type { RecurringProviderAnswer } from "../../../../packages/api/src/donate/recurring-contract";

const giftChanged = "This gift has changed. Reload before trying again.";

type Caller = { user: string; tenant: string; assignment: string };

type CallerCommand =
  | Parameters<DonorRecurringRpc>[0]
  | Parameters<RecurringSession["rpc"]>[0]
  | "missionary_recurring_support";

async function donorLogin(
  db: pg.Client,
  side: { tenant: string },
  login: { user: string },
  assignment = "donor",
): Promise<Caller> {
  await role(db, null);

  const { rows } = await db.query(
    "insert into authz.memberships(tenant_id,user_id,role,is_active) values ($1,$2,$3,true) returning id",
    [side.tenant, login.user, assignment],
  );

  return {
    user: login.user,
    tenant: side.tenant,
    assignment: readRowId(rows[0]),
  };
}

function callerRpc(db: pg.Client, who: Caller) {
  return async <Name extends CallerCommand>(
    name: Name,
    args: Database["public"]["Functions"][Name]["Args"],
  ) => {
    const named = Object.keys(args).map((arg, i) => `${arg} => $${i + 1}`);

    const result = await asCaller(
      db,
      who,
      `select public.${name}(${named.join(",")}) as data`,
      Object.values(args),
    );

    return {
      data: result.rows[0]?.data,
      error: result.ok
        ? null
        : { code: result.code, message: result.message ?? "" },
    };
  };
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("monthly donor commands", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  beforeAll(async () => {
    await db.connect();
  });

  afterAll(() => endClean(db));

  it("runs each monthly donor RPC through a guard-owned command with an invoker wrapper", async () => {
    const names = [
      "attach_recurring_setup",
      "cancel_recurring",
      "change_recurring_amount",
      "donor_recurring_commitments",
      "prepare_recurring_pm_setup",
      "set_recurring_pm",
    ];

    const result = await db.query<{ name: string }>(
      `select p.proname as name
         from pg_catalog.pg_proc p
         join pg_catalog.pg_proc g on g.proname = p.proname and g.proargtypes = p.proargtypes
        where p.pronamespace = 'public'::regnamespace
          and g.pronamespace = 'tenant_guard'::regnamespace
          and p.proname = any($1::text[])
          and not p.prosecdef and g.prosecdef and g.proowner = 'tenant_guard'::regrole
          and has_function_privilege('authenticated', p.oid, 'execute')
          and has_function_privilege('authenticated', g.oid, 'execute')
          and not has_function_privilege('anon', g.oid, 'execute')
          and not has_function_privilege('service_role', g.oid, 'execute')
        order by p.proname`,
      [names],
    );

    expect(result.rows.map((row) => row.name)).toEqual(names);
  });

  it("answers only the signed-in donor's own assignment, never the service role", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      const owner = await person(db, A, { link: true, donor: true });
      const login = await donorLogin(db, A, owner);
      const sql = "select public.donor_recurring_commitments($1,50) as gifts";
      await expect(asCaller(db, login, sql, [A.tenant])).resolves.toMatchObject(
        {
          ok: true,
          rows: [{ gifts: [] }],
        },
      );
      await expect(asCaller(db, login, sql, [B.tenant])).resolves.toMatchObject(
        {
          code: "42501",
        },
      );
      await role(db, "service_role");
      await expect(attempt(db, sql, [A.tenant])).resolves.toMatchObject({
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
      (tenant_id,id,party_id,donor_id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,cover_fees,pm_class,is_anonymous,surface,key_digest,req_digest,needs_proof,commitment_status,commitment_revision)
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
        `insert into public.recurring_invoices(tenant_id,group_id,leg_id,provider_account_id,livemode,invoice_id,due_cents,paid_cents,currency,invoice_status)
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

      await expect(portal().list()).resolves.toMatchObject([
        { amount_cents: 1000, invoice_status: "payment_failed" },
      ]);
      await expect(portal(otherLogin).list()).resolves.toEqual([]);
      await expect(portal(otherLogin).amount(group, command)).rejects.toThrow(
        "Monthly gift not found.",
      );
      await expect(
        portal(ownerLogin, B.tenant).cancel(group, {
          revision: 1,
          key: randomUUID(),
        }),
      ).rejects.toThrow("Monthly gift not found.");
      await db.query(
        "update public.recurring_groups set needs_proof=true where id=$1",
        [group],
      );
      await expect(portal().list()).resolves.toEqual([
        {
          group_id: group,
          status: "past_due",
          revision: 1,
          ctrl_state: "managed",
          unverified: true,
          can_request_stop: true,
          stop_failed: false,
        },
      ]);
      await expect(portal(otherLogin).list()).resolves.toEqual([]);
      await expect(portal().setup(group, { revision: 1 })).rejects.toThrow(
        "Monthly gift not found.",
      );
      await expect(portal().amount(group, command)).rejects.toThrow(
        "Monthly gift not found.",
      );
      await expect(
        portal(otherLogin).cancel(group, { revision: 1, key: randomUUID() }),
      ).rejects.toThrow("Monthly gift not found.");
      await expect(
        portal(ownerLogin, B.tenant).cancel(group, {
          revision: 1,
          key: randomUUID(),
        }),
      ).rejects.toThrow("Monthly gift not found.");
      await db.query(
        "update public.recurring_groups set needs_proof=false where id=$1",
        [group],
      );
      await db.query(
        "update public.recurring_cohorts set ctrl_state='control_lost' where id=$1",
        [cohort],
      );
      await expect(portal().amount(group, command)).rejects.toThrow(
        giftChanged,
      );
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
      await expect(portal().amount(group, command)).resolves.toMatchObject({
        op_id: changed.op_id,
      });
      await expect(
        portal().amount(group, { ...command, cents: 800 }),
      ).rejects.toThrow(giftChanged);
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

      await expect(portal().confirm(group, card)).resolves.toMatchObject({
        op_id: queued.op_id,
      });

      const cancel = { revision: 3, key: randomUUID() };
      await portal().cancel(group, cancel);
      await portal().cancel(group, cancel);
      await expect(portal().list()).resolves.toMatchObject([
        {
          status: "stop_pending",
          next_date: null,
          invoice_status: "payment_failed",
        },
      ]);
      expect(
        (
          await db.query<
            Pick<Tables<"recurring_provider_ops">, "request_kind">
          >(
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

  async function cardGift(
    owner: Awaited<ReturnType<typeof person>>,
    gift: {
      tenant: string;
      entity: string;
      binding: string;
      account: string;
      fund: string | null;
      worker: string | null;
      cents: number;
      livemode: boolean;
      customer: string;
      subscription: string;
      item: string;
    },
  ) {
    const { tenant, entity, binding, account, fund, worker, cents, livemode } =
      gift;

    const group = randomUUID();
    const cohort = randomUUID();
    const leg = randomUUID();
    const line = randomUUID();
    await db.query(
      `insert into public.recurring_groups
      (tenant_id,id,party_id,donor_id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,cover_fees,pm_class,is_anonymous,surface,key_digest,req_digest,needs_proof,commitment_status,commitment_revision)
      values ($1,$2,$3,$4,$5,$6,$7,$8,'usd','monthly',false,'card',false,'website',$2::uuid::text,'digest',false,'active',1)`,
      [
        tenant,
        group,
        owner.party,
        owner.donor,
        entity,
        binding,
        account,
        livemode,
      ],
    );
    await db.query(
      `insert into public.recurring_cohorts(tenant_id,id,group_id,binding_id,provider_account_id,livemode,customer_id,ctrl_state,cohort_rev)
      values($1,$2,$3,$4,$5,$6,$7,'managed',1)`,
      [tenant, cohort, group, binding, account, livemode, gift.customer],
    );
    await db.query(
      `insert into public.recurring_schedule_epochs(tenant_id,cohort_id,epoch_num,cadence,giving_tz,anchor_date,anchor_day,effective_date)
      values($1,$2,1,'monthly','UTC',current_date,extract(day from current_date),current_date)`,
      [tenant, cohort],
    );
    await db.query(
      `insert into public.recurring_execution_legs(tenant_id,id,cohort_id,leg_index,binding_epoch,provider_account_id,livemode,sub_id,is_current)
      values($1,$2,$3,1,1,$4,$5,$6,true)`,
      [tenant, leg, cohort, account, livemode, gift.subscription],
    );
    await db.query(
      `insert into public.recurring_lines(tenant_id,id,group_id,legal_entity_id,line_num,fund_id,missionary_id,is_fee_cover,status)
      values($1,$2,$3,$4,1,$5,$6,false,'active')`,
      [tenant, line, group, entity, fund, worker],
    );
    await db.query(
      `insert into public.recurring_line_terms(tenant_id,group_id,line_id,term_rev,version_num,fund_id,missionary_id,is_fee_cover,amount_cents,effective_date,by_kind)
      values($1,$2,$3,1,1,$4,$5,false,$6,current_date,'intake')`,
      [tenant, group, line, fund, worker, cents],
    );
    await db.query(
      `insert into public.recurring_item_bindings(tenant_id,leg_id,line_id,item_id,active_cents,is_current)
      values($1,$2,$3,$4,$5,true)`,
      [tenant, leg, line, gift.item, cents],
    );

    return { group, cohort, leg, line };
  }

  async function stoppableGift(
    workerName?: string,
    cents = 500,
    beforeAttach?: (tenant: string) => Promise<void>,
    livemode = false,
  ) {
    const { A: seeded } = await seedTwoTenants(db);
    const A = livemode ? { ...seeded, binding: randomUUID() } : seeded;

    if (livemode) {
      const intent = randomUUID();
      await db.query(
        `INSERT INTO public.payment_onboarding_intents
          (id,tenant_id,legal_entity_id,livemode,version,status,reason,created_by,assignment_id,provider_account_id,confirmed_at)
         VALUES ($1,$2,$3,true,1,'confirmed','Monthly fixture',gen_random_uuid(),gen_random_uuid(),$4,now())`,
        [intent, A.tenant, A.entity, A.account],
      );
      await db.query(
        `INSERT INTO public.payment_provider_accounts
          (tenant_id,legal_entity_id,provider_account_id,livemode,onboarding_intent_id,confirmed_at)
         VALUES ($1,$2,$3,true,$4,now())`,
        [A.tenant, A.entity, A.account, intent],
      );
      await db.query(
        `INSERT INTO public.payment_account_bindings
          (id,tenant_id,legal_entity_id,version,status,provider_account_ref,livemode,onboarding_intent_id,activated_at)
         VALUES ($1,$2,$3,1,'active',$4,true,$5,now())`,
        [A.binding, A.tenant, A.entity, A.account, intent],
      );
    }

    const owner = await person(db, A, { link: true, donor: true });

    const recipient = workerName
      ? await person(db, A, { worker: true, link: true, partyName: workerName })
      : null;

    const worker = recipient?.worker ?? null;
    const fund = worker ? null : A.fund;
    const login = await donorLogin(db, A, owner);

    const { group, cohort, leg, line } = await cardGift(owner, {
      tenant: A.tenant,
      entity: A.entity,
      binding: A.binding,
      account: A.account,
      fund,
      worker,
      cents,
      livemode,
      customer: "cus_Example",
      subscription: "sub_Example",
      item: "si_Item0",
    });

    const codes: (string | undefined)[] = [];
    const dispatched: string[] = [];
    const rpc = callerRpc(db, login);

    const portal = donorRecurring({
      rpc: async (name, args) => {
        const answer = await rpc(name, args);
        codes.push(answer.error?.code);

        return answer;
      },
      tenantId: A.tenant,
      dispatch: {
        sendOperation: async (id) => {
          dispatched.push(id);

          return null;
        },
      },
      adapter: {
        createSetupIntent: async ({ idempotencyKey }) => {
          await beforeAttach?.(A.tenant);

          return {
            setupIntentId: `seti_${idempotencyKey.replaceAll(/[^a-zA-Z0-9]/g, "")}`,
            clientSecret: "fixture",
          };
        },
        retrieveSetupIntent: async ({ setupIntentId }) => ({
          id: setupIntentId,
          status: "succeeded",
          customer: "cus_Example",
          usage: "off_session",
          livemode: false,
          payment_method: {
            id: "pm_Replacement",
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

    const refusal = async (
      call: () => ReturnType<
        typeof portal.amount | typeof portal.cancel | typeof portal.setup
      >,
      message = giftChanged,
    ) => {
      const before = codes.length;
      await expect(call()).rejects.toThrow(message);
      expect(codes).toHaveLength(before + 1);

      return codes.at(-1);
    };

    const ops = async () =>
      (
        await db.query<
          Pick<
            Tables<"recurring_provider_ops">,
            "id" | "request_kind" | "status" | "attempts"
          >
        >(
          "select id, request_kind, status, attempts from public.recurring_provider_ops where group_id=$1 order by cohort_seq",
          [group],
        )
      ).rows;

    const revision = async () => {
      const result = await db.query(
        "select commitment_revision as revision from public.recurring_groups where id=$1",
        [group],
      );

      return readInteger(readColumn(result.rows[0], "revision"));
    };

    return {
      A,
      group,
      cohort,
      login,
      leg,
      line,
      portal,
      dispatched,
      refusal,
      ops,
      revision,
      recipient,
    };
  }

  it.each<[string, string, ...number[]]>([
    [
      "expired setup",
      "UPDATE public.recurring_pm_setups SET created_at=clock_timestamp()-interval '1 hour' WHERE tenant_id=$1",
    ],
    [
      "later revision",
      "UPDATE public.recurring_groups SET commitment_revision=2 WHERE tenant_id=$1",
      2,
    ],
    [
      "stop in progress",
      "UPDATE public.recurring_groups SET commitment_status='stop_pending' WHERE tenant_id=$1",
    ],
    [
      "restricted account",
      "UPDATE public.payment_account_bindings SET status='restricted' WHERE tenant_id=$1",
    ],
    [
      "lost control",
      "UPDATE public.recurring_cohorts SET ctrl_state='control_lost' WHERE tenant_id=$1",
    ],
  ])(
    "withholds the card form after a concurrent change (%s)",
    (_reason, change, ...revisions) =>
      inTx(db, async () => {
        const { A, group, portal, ops } = await stoppableGift(
          undefined,
          500,
          async (tenant) => {
            await db.query(change, [tenant]);
          },
        );

        await expect(
          portal.setup(group, { revision: 1 }),
        ).rejects.toMatchObject({
          status: 409,
        });
        expect(
          (
            await db.query(
              "SELECT setup_intent_id FROM public.recurring_pm_setups WHERE tenant_id=$1",
              [A.tenant],
            )
          ).rows,
        ).toEqual([{ setup_intent_id: null }]);
        await expect(ops()).resolves.toEqual([]);

        for (const revision of revisions) {
          const fresh = await portal.setup(group, { revision });
          expect(
            (
              await db.query(
                "SELECT id FROM public.recurring_pm_setups WHERE tenant_id=$1 AND status='created'",
                [A.tenant],
              )
            ).rows,
          ).toEqual([{ id: fresh.setupId }]);
        }
      }),
  );

  it("sends each card change of a donor with monthly gifts on two payment accounts to that gift's own account and customer (AL-2671 FR-64)", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const second = await secondEntityBinding(db, A);
      const owner = await person(db, A, { link: true, donor: true });
      const login = await donorLogin(db, A, owner);

      const base = { tenant: A.tenant, worker: null, livemode: false };

      const first = {
        ...base,
        entity: A.entity,
        binding: A.binding,
        account: A.account,
        fund: A.fund,
        cents: 4100,
        customer: "cus_FirstEntity",
        subscription: "sub_FirstEntity",
        item: "si_FirstEntity",
        intent: "seti_FirstEntity",
        card: "pm_FirstEntity",
        last4: "4242",
      };

      const other = {
        ...base,
        ...second,
        entity: A.otherEntity,
        cents: 7300,
        customer: "cus_OtherEntity",
        subscription: "sub_OtherEntity",
        item: "si_OtherEntity",
        intent: "seti_OtherEntity",
        card: "pm_OtherEntity",
        last4: "1881",
      };

      expect(other.account).not.toBe(first.account);
      expect(other.binding).not.toBe(first.binding);

      const gifts = [
        { ...first, ...(await cardGift(owner, first)) },
        { ...other, ...(await cardGift(owner, other)) },
      ];

      const prepare = async (group: string) => {
        const answer = await asCaller(
          db,
          login,
          "select tenant_guard.prepare_recurring_pm_setup($1,$2,1) as setup",
          [A.tenant, group],
        );

        expect(answer).toMatchObject({ ok: true });

        return readColumn(answer.rows[0], "setup");
      };

      const created: unknown[] = [];
      const retrieved: unknown[] = [];

      const portal = donorRecurring({
        tenantId: A.tenant,
        rpc: callerRpc(db, login),
        adapter: {
          createSetupIntent: async ({ account, customerId }) => {
            created.push({ account, customerId });

            const gift = requiredFixture(
              gifts.find((g) => g.account === account),
            );

            return { setupIntentId: gift.intent, clientSecret: "fixture" };
          },
          retrieveSetupIntent: async ({ account, setupIntentId }) => {
            retrieved.push({ account, setupIntentId });

            const gift = requiredFixture(
              gifts.find((g) => g.intent === setupIntentId),
            );

            return {
              id: gift.intent,
              status: "succeeded",
              customer: gift.customer,
              usage: "off_session",
              livemode: false,
              payment_method: {
                id: gift.card,
                customer: gift.customer,
                type: "card",
                card: {
                  brand: "visa",
                  last4: gift.last4,
                  exp_month: 5,
                  exp_year: 2031,
                },
              },
            };
          },
        },
      });

      const setups: { setupId: string; setupIntentId: string }[] = [];

      for (const gift of gifts) {
        const prepared = await prepare(gift.group);

        const { setup_id: preparedId, ...target } = readRow(prepared);
        expect(preparedId).toMatch(/^[0-9a-f-]{36}$/);
        expect(target).toEqual({
          group_id: gift.group,
          cohort_id: gift.cohort,
          provider_account_id: gift.account,
          customer_id: gift.customer,
          livemode: false,
          revision: 1,
        });

        const setup = await portal.setup(gift.group, { revision: 1 });
        expect(setup).toMatchObject({
          account: gift.account,
          setupId: preparedId,
          setupIntentId: gift.intent,
        });
        setups.push(setup);
      }

      expect(created).toEqual(
        gifts.map(({ account, customer }) => ({
          account,
          customerId: customer,
        })),
      );

      const [firstSetup, otherSetup] = setups.map(requiredFixture);
      const [firstGift, otherGift] = gifts.map(requiredFixture);
      expect(requiredFixture(otherSetup).setupId).not.toBe(
        requiredFixture(firstSetup).setupId,
      );

      const operations = async () =>
        readRows(
          (
            await db.query(
              `select group_id, cohort_id, binding_id, provider_account_id, request_kind,
                    req_params->>'sub_id' as subscription, req_params->>'pm_id' as card
               from public.recurring_provider_ops where tenant_id=$1 order by provider_account_id=$2 desc`,
              [A.tenant, first.account],
            )
          ).rows,
        );

      for (const [gift, foreign] of [
        [firstGift, otherSetup],
        [otherGift, firstSetup],
      ] as const) {
        const { group } = requiredFixture(gift);
        const { setupId, setupIntentId } = requiredFixture(foreign);
        await expect(
          portal.confirm(group, {
            revision: 1,
            key: randomUUID(),
            setupId,
            setupIntentId,
          }),
        ).rejects.toMatchObject({ status: 409 });

        await expect(
          asCaller(
            db,
            login,
            "select tenant_guard.set_recurring_pm($1,$2,$3,'pm_Crossed',$4::jsonb,1,$5) as r",
            [
              A.tenant,
              group,
              setupId,
              JSON.stringify({ setup_intent_id: setupIntentId }),
              randomUUID(),
            ],
          ),
        ).resolves.toMatchObject({ code: "P0002" });
      }

      await role(db, null);
      await expect(operations()).resolves.toEqual([]);

      for (const [i, gift] of gifts.entries()) {
        const { setupId, setupIntentId } = requiredFixture(setups[i]);

        const queued = await portal.confirm(gift.group, {
          revision: 1,
          key: randomUUID(),
          setupId,
          setupIntentId,
        });

        await role(db, "service_role");

        const claim = await attempt(
          db,
          "select public.claim_recurring_op(p_op => $1, p_lease => 60) as claim",
          [queued.op_id],
        );

        await role(db, null);
        expect(readColumn(claim.rows[0], "claim")).toMatchObject({
          outcome: "claimed",
          request_kind: "set_payment_method",
          provider_account_id: gift.account,
          request: {
            customer_id: gift.customer,
            sub_id: gift.subscription,
            pm_id: gift.card,
          },
        });
      }

      expect(retrieved).toEqual(
        gifts.map(({ account, intent }) => ({
          account,
          setupIntentId: intent,
        })),
      );
      await expect(operations()).resolves.toEqual(
        gifts.map((gift) => ({
          group_id: gift.group,
          cohort_id: gift.cohort,
          binding_id: gift.binding,
          provider_account_id: gift.account,
          request_kind: "set_payment_method",
          subscription: gift.subscription,
          card: gift.card,
        })),
      );
      expect(
        (
          await db.query(
            `select cohort_id, binding_id, provider_account_id, customer_id, setup_intent_id, status
               from public.recurring_pm_setups where tenant_id=$1 order by provider_account_id=$2 desc`,
            [A.tenant, first.account],
          )
        ).rows,
      ).toEqual(
        gifts.map((gift) => ({
          cohort_id: gift.cohort,
          binding_id: gift.binding,
          provider_account_id: gift.account,
          customer_id: gift.customer,
          setup_intent_id: gift.intent,
          status: "applied",
        })),
      );
    }));

  it("reuses only the same valid setup and intent, including a repeated confirmation", () =>
    inTx(db, async () => {
      const { A, group, login, portal, ops } = await stoppableGift();
      const first = await portal.setup(group, { revision: 1 });
      await expect(portal.setup(group, { revision: 1 })).resolves.toEqual(
        first,
      );

      const different = await asCaller(
        db,
        login,
        "SELECT public.attach_recurring_setup($1,$2,'seti_Different')",
        [A.tenant, first.setupId],
      );

      expect(different.ok).toBe(false);

      const body = {
        key: randomUUID(),
        revision: 1,
        setupId: first.setupId,
        setupIntentId: first.setupIntentId,
      };

      const accepted = await portal.confirm(group, body);
      await expect(portal.confirm(group, body)).resolves.toEqual(accepted);
      await expect(ops()).resolves.toHaveLength(1);
    }));

  it("puts current gifts ahead of history and reaches a tied second page, showing a gift awaiting proof only as unverified", () =>
    inTx(db, async () => {
      const { A, login, group, portal } = await stoppableGift();
      const hidden = randomUUID();
      await db.query(
        `WITH copies AS (
          INSERT INTO public.recurring_groups
            (tenant_id,id,party_id,donor_id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,cover_fees,pm_class,is_anonymous,surface,key_digest,req_digest,needs_proof,commitment_status,commitment_revision,created_at)
          SELECT tenant_id,CASE WHEN n=101 THEN $3::uuid ELSE gen_random_uuid() END,party_id,donor_id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,cover_fees,pm_class,is_anonymous,surface,key_digest||n,req_digest,n=101,
                 CASE WHEN n=101 THEN 'active' ELSE 'cancelled' END,1,created_at+interval '1 day'
            FROM public.recurring_groups CROSS JOIN generate_series(1,101) n
           WHERE tenant_id=$1 AND id=$2 RETURNING *
        ), cohorts AS (
          INSERT INTO public.recurring_cohorts(tenant_id,group_id,binding_id,provider_account_id,livemode,ctrl_state,cohort_rev)
          SELECT tenant_id,id,binding_id,provider_account_id,livemode,'managed',1 FROM copies RETURNING *
        ), epochs AS (
          INSERT INTO public.recurring_schedule_epochs(tenant_id,cohort_id,epoch_num,cadence,giving_tz,anchor_date,anchor_day,effective_date)
          SELECT tenant_id,id,1,'monthly','UTC',current_date,1,current_date FROM cohorts
        ), lines AS (
          INSERT INTO public.recurring_lines(tenant_id,group_id,legal_entity_id,line_num,fund_id,is_fee_cover,status)
          SELECT tenant_id,id,legal_entity_id,1,$4,false,'active' FROM copies RETURNING *
        )
        INSERT INTO public.recurring_line_terms(tenant_id,group_id,line_id,term_rev,version_num,fund_id,is_fee_cover,amount_cents,effective_date,by_kind)
        SELECT tenant_id,group_id,id,1,1,fund_id,false,600,current_date,'intake' FROM lines`,
        [A.tenant, group, hidden, A.fund],
      );
      const first = await portal.list();
      expect(first).toHaveLength(50);
      expect(first[0]).toEqual({
        group_id: hidden,
        status: "active",
        revision: 1,
        ctrl_state: "managed",
        unverified: true,
        can_request_stop: false,
        stop_failed: false,
      });
      expect(first[1]).toMatchObject({ group_id: group, status: "active" });
      await db.query(
        `UPDATE public.recurring_groups SET commitment_status='active' WHERE tenant_id=$1 AND id IN
          (SELECT id FROM public.recurring_groups WHERE tenant_id=$1 AND commitment_status='cancelled' ORDER BY id LIMIT 50)`,
        [A.tenant],
      );

      async function after(id: string, current?: boolean) {
        const headers = {
          "x-asym-tenant": A.tenant,
          "x-asym-assignment": login.assignment,
          "x-asym-recurring-after": id,
        };

        const result = await asCaller(
          db,
          login,
          "select public.donor_recurring_commitments($1,50) as page",
          [A.tenant],
          current === undefined
            ? headers
            : { ...headers, "x-asym-recurring-current": String(current) },
        );

        expect(result.ok).toBe(true);

        return DonorCommitment.array().parse(
          readColumn(result.rows[0], "page"),
        );
      }

      const current = await portal.list();
      expect(current).toHaveLength(50);
      expect(current.every((gift) => gift.status === "active")).toBe(true);
      const next = await after(requiredFixture(current[49]).group_id);
      expect(next).toHaveLength(50);
      expect(next[1]).toMatchObject({ group_id: group, status: "active" });
      const last = await after(requiredFixture(next[49]).group_id);
      expect(last).toMatchObject([
        { status: "cancelled" },
        { status: "cancelled" },
      ]);

      const ids = new Set(
        [...current, ...next, ...last].map((gift) => gift.group_id),
      );

      expect(ids.size).toBe(102);
      expect(
        [...current, ...next, ...last].filter((gift) => "unverified" in gift),
      ).toEqual([expect.objectContaining({ group_id: hidden })]);
      await expect(
        portal.cancel(group, {
          revision: requiredFixture(next[1]).revision,
          key: randomUUID(),
        }),
      ).resolves.toMatchObject({ status: "stop_pending" });
      const boundary = await portal.list(52);
      expect(boundary.at(-1)).toMatchObject({
        group_id: group,
        status: "stop_pending",
      });
      await db.query(
        "UPDATE public.recurring_groups SET commitment_status='cancelled' WHERE tenant_id=$1 AND id=$2",
        [A.tenant, group],
      );
      const history = await after(group, true);
      expect(history.map((gift) => gift.group_id)).toEqual(
        [...next.slice(2), ...last].map((gift) => gift.group_id),
      );
    }));

  it.each([
    ["managed", false, "queued"],
    ["disconnected", true, "parked"],
  ] as const)(
    "lets the linked donor stop a gift awaiting proof (%s) and nothing else, answering without its details",
    (_state, disconnect, outcome) =>
      inTx(db, async () => {
        const { A, group, login, portal, refusal, ops, dispatched } =
          await stoppableGift();

        const other = await person(db, A, { link: true, donor: true });
        const outsider = await donorLogin(db, A, other);
        await db.query(
          "UPDATE public.recurring_groups SET needs_proof=true WHERE tenant_id=$1 AND id=$2",
          [A.tenant, group],
        );

        if (disconnect) {
          await db.query(
            "UPDATE public.payment_account_bindings SET status='disconnected', disconnected_at=now() WHERE tenant_id=$1 AND id=$2",
            [A.tenant, A.binding],
          );
        }

        const listed = await asCaller(
          db,
          login,
          "SELECT public.donor_recurring_commitments($1,50) AS gifts",
          [A.tenant],
        );

        expect(listed.ok).toBe(true);
        expect(readColumn(listed.rows[0], "gifts")).toEqual([
          {
            group_id: group,
            status: "active",
            revision: 1,
            ctrl_state: disconnect ? "control_lost" : "managed",
            unverified: true,
            can_request_stop: true,
            stop_failed: false,
          },
        ]);

        const command = { revision: 1, key: randomUUID() };
        const notFound = "Monthly gift not found.";
        await expect(
          refusal(
            () =>
              portal.amount(group, {
                ...command,
                lineId: randomUUID(),
                cents: 700,
                fee: 0,
              }),
            notFound,
          ),
        ).resolves.toBe("P0002");
        await expect(
          refusal(() => portal.setup(group, { revision: 1 }), notFound),
        ).resolves.toBe("P0002");
        await expect(
          portal.confirm(group, {
            ...command,
            setupId: randomUUID(),
            setupIntentId: "seti_Example",
          }),
        ).rejects.toThrow(notFound);
        await expect(
          asCaller(db, outsider, "SELECT public.cancel_recurring($1,$2,1,$3)", [
            A.tenant,
            group,
            command.key,
          ]),
        ).resolves.toMatchObject({ ok: false, code: "P0002" });
        await expect(ops()).resolves.toEqual([]);

        const stopped = await asCaller(
          db,
          login,
          "SELECT public.cancel_recurring($1,$2,1,$3) AS answer",
          [A.tenant, group, command.key],
        );

        expect(stopped.ok).toBe(true);
        const answer = readColumn(stopped.rows[0], "answer");
        const opId: unknown = expect.any(String);
        expect(answer).toEqual({
          outcome,
          group_id: group,
          revision: 2,
          op_id: opId,
          status: "stop_pending",
        });
        await expect(portal.cancel(group, command)).resolves.toEqual(answer);
        await expect(ops()).resolves.toMatchObject([
          { request_kind: "cancel_subscription", status: outcome },
        ]);
        expect(dispatched).toHaveLength(disconnect ? 0 : 1);
        await expect(portal.list()).resolves.toEqual([
          {
            group_id: group,
            status: "stop_pending",
            revision: 2,
            ctrl_state: disconnect ? "control_lost" : "managed",
            unverified: true,
            can_request_stop: false,
            stop_failed: false,
          },
        ]);

        const proof = await db.query(
          "SELECT needs_proof FROM public.recurring_groups WHERE tenant_id=$1 AND id=$2",
          [A.tenant, group],
        );

        expect(proof.rows).toEqual([{ needs_proof: true }]);
      }),
  );

  it("requires monthly intake to be disabled before restoring donor stubs", () =>
    inTx(db, async () => {
      const down = migrationBody(
        "supabase/migrations/rollback_20270233010000_wp12_donor.sql",
      );

      const intake: unknown = expect.stringMatching(/intake/i);
      await expect(launch(db, down)).resolves.toMatchObject({
        ok: false,
        code: "55000",
        message: intake,
      });
    }));

  it("refuses rollback while a first monthly gift is still uncommitted", async () => {
    const rollback = new pg.Client({ connectionString: ADMIN_URL });
    await rollback.connect();

    try {
      await inTx(db, async () => {
        await stoppableGift();
        await inTx(rollback, async () => {
          const down = migrationBody(
            "supabase/migrations/rollback_20270233010000_wp12_donor.sql",
          );

          await expect(launch(rollback, down)).resolves.toMatchObject({
            ok: false,
            code: "55P03",
          });
        });
      });
    } finally {
      await rollback.end();
    }
  }, 20_000);

  describe("monthly stops and effective terms", () => {
    async function service(sql: string, params: unknown[]) {
      await role(db, null);
      await db.query("SELECT set_config('app.current_tenant_id','',true)");
      await role(db, "service_role");
      const result = await attempt(db, sql, params);
      await role(db, null);
      expect(result, result.message).toMatchObject({ ok: true });

      return readRow(readColumn(result.rows[0], "answer"));
    }

    async function send(op: string, answer: RecurringProviderAnswer) {
      await db.query(
        "UPDATE public.recurring_provider_ops SET max_attempts=1 WHERE id=$1",
        [op],
      );
      const claim = claimArgs(op);

      const claimed = await service(
        "SELECT public.claim_recurring_op($1,$2) AS answer",
        [claim.p_op, claim.p_lease],
      );

      expect(claimed.outcome).toBe("claimed");
      const report = reportArgs(op, readInteger(claimed.attempt), answer);

      const recorded = await service(
        "SELECT public.record_recurring_op_result($1,$2,$3) AS answer",
        [report.p_op, report.p_attempt, report.p_res],
      );

      return { claimed, recorded };
    }

    async function monthly() {
      const gift = await stoppableGift("Monthly worker", 5000);
      const { A, group, portal, recipient, line } = gift;
      const finance = { rpc: callerRpc(db, await staff(db, A, "finance")) };

      const support = callerRpc(
        db,
        await donorLogin(db, A, requiredFixture(recipient), "missionary"),
      );

      const readStaff = () => listStaffCommitments(finance, A.tenant, {});

      const readSupport = async () => {
        const result = await support(
          "missionary_recurring_support",
          supportArgs(A.tenant, null),
        );

        expect(result.error).toBeNull();

        return result.data;
      };

      const stop = (revision: number) =>
        cancelCommitmentAsStaff(finance, A.tenant, group, {
          revision,
          reason: "Donor asked by phone",
          key: randomUUID(),
        });

      const change = {
        revision: 1,
        key: randomUUID(),
        lineId: line,
        cents: 2000,
        fee: 0,
      };

      const request = () => portal.amount(group, change);

      return { ...gift, readStaff, readSupport, stop, change, request };
    }

    it("keeps a restricted gift readable and stoppable without accepting an amount change", () =>
      inTx(db, async () => {
        const { A, group, portal, request, refusal, ops, revision } =
          await monthly();

        expect.soft(await portal.list()).toMatchObject([{ can_edit: true }]);
        await db.query(
          "UPDATE public.payment_account_bindings SET status='restricted' WHERE tenant_id=$1 AND id=$2",
          [A.tenant, A.binding],
        );
        expect.soft(await portal.list()).toMatchObject([
          {
            group_id: group,
            amount_cents: 5000,
            ctrl_state: "managed",
            can_edit: false,
          },
        ]);
        await expect(refusal(request)).resolves.toBe("55000");
        await expect(revision()).resolves.toBe(1);
        await expect(ops()).resolves.toEqual([]);

        const stop = await portal.cancel(group, {
          revision: 1,
          key: randomUUID(),
        });

        expect(stop.status).toBe("stop_pending");
        const claim = claimArgs(stop.op_id);
        await expect(
          service("SELECT public.claim_recurring_op($1,$2) AS answer", [
            claim.p_op,
            claim.p_lease,
          ]),
        ).resolves.toMatchObject({ outcome: "claimed" });
      }));

    it("checks the binding again before a card is prepared or queued", () =>
      inTx(db, async () => {
        const { A, group, login, portal, refusal, ops, revision } =
          await stoppableGift();

        const setup = await portal.setup(group, { revision: 1 });
        await db.query(
          "UPDATE public.payment_account_bindings SET status='restricted' WHERE tenant_id=$1 AND id=$2",
          [A.tenant, A.binding],
        );
        expect
          .soft(
            await asCaller(
              db,
              login,
              "SELECT public.set_recurring_pm($1,$2,$3,'pm_Replacement',$4,1,$5)",
              [
                A.tenant,
                group,
                setup.setupId,
                { setup_intent_id: setup.setupIntentId },
                randomUUID(),
              ],
            ),
          )
          .toMatchObject({ code: "55000" });
        await expect(
          refusal(() => portal.setup(group, { revision: 1 })),
        ).resolves.toBe("55000");
        await expect(revision()).resolves.toBe(1);
        await expect(ops()).resolves.toEqual([]);
      }));

    it("starts a new setup for the new terms if the amount changes after attachment", () =>
      inTx(db, async () => {
        const { group, portal, request, ops } = await monthly();
        const old = await portal.setup(group, { revision: 1 });
        await request();
        const fresh = await portal.setup(group, { revision: 2 });
        expect(fresh.setupId).not.toBe(old.setupId);
        await expect(
          portal.confirm(group, {
            revision: 2,
            key: randomUUID(),
            setupId: old.setupId,
            setupIntentId: old.setupIntentId,
          }),
        ).rejects.toMatchObject({ status: 409 });
        await expect(ops()).resolves.toHaveLength(1);
      }));

    it.each([
      { status: "pending", livemode: false },
      { status: "active", livemode: true },
      { status: "disconnected", livemode: true },
    ])(
      "keeps a $status binding readable without controls when livemode is $livemode",
      ({ status, livemode }) =>
        inTx(db, async () => {
          const { A, group, portal, refusal, ops } = await stoppableGift(
            undefined,
            500,
            undefined,
            livemode,
          );

          await db.query(
            `UPDATE public.payment_account_bindings
                SET status=$3, disconnected_at=CASE WHEN $3='disconnected' THEN now() END
              WHERE tenant_id=$1 AND id=$2`,
            [A.tenant, A.binding, status],
          );
          await expect(portal.list()).resolves.toMatchObject([
            {
              group_id: group,
              ctrl_state: "control_lost",
              can_edit: false,
              can_request_stop: false,
            },
          ]);
          await expect(
            refusal(() =>
              portal.cancel(group, { revision: 1, key: randomUUID() }),
            ),
          ).resolves.toBe("55000");
          await expect(ops()).resolves.toEqual([]);
        }),
    );

    it("records a donor stop after disconnection once, without dispatch or a false cancellation", () =>
      inTx(db, async () => {
        const {
          A,
          group,
          cohort,
          login,
          portal,
          request,
          refusal,
          ops,
          dispatched,
          readStaff,
          readSupport,
        } = await monthly();

        const command = { revision: 1, key: randomUUID() };
        const other = await person(db, A, { link: true, donor: true });
        const outsider = await donorLogin(db, A, other);

        await db.query(
          "UPDATE public.payment_account_bindings SET status='disconnected', disconnected_at=now() WHERE tenant_id=$1 AND id=$2",
          [A.tenant, A.binding],
        );

        const control = await db.query(
          "SELECT ctrl_state FROM public.recurring_cohorts WHERE tenant_id=$1 AND id=$2",
          [A.tenant, cohort],
        );

        expect(control.rows).toEqual([{ ctrl_state: "control_lost" }]);
        const before = await portal.list();
        await expect(refusal(request)).resolves.toBe("55000");
        await expect(
          refusal(() => portal.setup(group, { revision: 1 })),
        ).resolves.toBe("55000");
        await expect(
          asCaller(db, outsider, "SELECT public.cancel_recurring($1,$2,1,$3)", [
            A.tenant,
            group,
            command.key,
          ]),
        ).resolves.toMatchObject({ ok: false, code: "P0002" });
        await expect(ops()).resolves.toEqual([]);

        const stop = await portal.cancel(group, command);
        expect(stop).toMatchObject({
          outcome: "parked",
          group_id: group,
          status: "stop_pending",
          revision: 2,
        });
        expect(before).toMatchObject([
          {
            group_id: group,
            status: "active",
            amount_cents: 5000,
            revision: 1,
            ctrl_state: "control_lost",
            can_edit: false,
            can_request_stop: true,
          },
        ]);

        const recorded = async () => {
          const result = await db.query(
            `SELECT g.commitment_status, g.commitment_revision, g.cancel_kind, g.cancel_user_id,
                    g.cancel_at IS NOT NULL AS requested, g.ended_at, g.ended_reason,
                    o.id, o.cohort_id, o.binding_id, o.provider_account_id, o.request_kind,
                    o.status, o.park_reason, o.parked_at::text, o.attempts, o.sent_at, o.lease_at
               FROM public.recurring_groups g
               JOIN public.recurring_provider_ops o ON o.tenant_id=g.tenant_id AND o.group_id=g.id
              WHERE g.tenant_id=$1 AND g.id=$2`,
            [A.tenant, group],
          );

          return readRows(result.rows);
        };

        const saved = await recorded();
        const parkedAt: unknown = expect.any(String);
        expect(saved).toEqual([
          {
            commitment_status: "stop_pending",
            commitment_revision: 2,
            cancel_kind: "donor",
            cancel_user_id: login.user,
            requested: true,
            ended_at: null,
            ended_reason: null,
            id: stop.op_id,
            cohort_id: cohort,
            binding_id: A.binding,
            provider_account_id: A.account,
            request_kind: "cancel_subscription",
            status: "parked",
            park_reason: "binding_disconnected",
            parked_at: parkedAt,
            attempts: 0,
            sent_at: null,
            lease_at: null,
          },
        ]);
        await expect(portal.cancel(group, command)).resolves.toEqual(stop);
        expect(dispatched).toEqual([]);
        const claim = claimArgs(stop.op_id);
        await expect(
          service("SELECT public.claim_recurring_op($1,$2) AS answer", [
            claim.p_op,
            claim.p_lease,
          ]),
        ).resolves.toEqual({ outcome: "not_due", op_id: stop.op_id });
        await expect(recorded()).resolves.toEqual(saved);

        const pending = {
          group_id: group,
          status: "stop_pending",
          revision: 2,
          amount_cents: 5000,
          ctrl_state: "control_lost",
          stop_failed: false,
          next_date: null,
        };

        await expect(portal.list()).resolves.toMatchObject([
          { ...pending, can_edit: false, can_request_stop: false },
        ]);
        await expect(readStaff()).resolves.toMatchObject([pending]);
        await expect(readSupport()).resolves.toMatchObject([
          { status: "stop_pending", amount_cents: 5000, next_date: null },
        ]);
      }));

    it("reports the latest card attempt separately from the confirmed card and never labels an unknown outcome a refusal", () =>
      inTx(db, async () => {
        const { A, cohort, group, portal } = await stoppableGift();
        await db.query(
          "UPDATE public.recurring_cohorts SET default_pm_id='pm_Original',pm_last4='1111' WHERE tenant_id=$1 AND id=$2",
          [A.tenant, cohort],
        );

        async function requestCard(revision: number) {
          const setup = await portal.setup(group, { revision });

          return await portal.confirm(group, {
            revision,
            key: randomUUID(),
            setupId: setup.setupId,
            setupIntentId: setup.setupIntentId,
          });
        }

        const first = await requestCard(1);
        await expect(portal.list()).resolves.toMatchObject([
          { card_change: "pending", pm_last4: "1111" },
        ]);
        await send(first.op_id, { result: "refused", errorCode: "declined" });
        await expect(portal.list()).resolves.toMatchObject([
          { card_change: "failed", pm_last4: "1111" },
        ]);
        const retry = await requestCard(first.revision);
        expect(retry.op_id).not.toBe(first.op_id);
        await send(retry.op_id, {
          result: "succeeded",
          providerObjectId: "sub_Example",
        });
        await expect(portal.list()).resolves.toMatchObject([
          { card_change: "succeeded", pm_last4: null },
        ]);
        const next = await requestCard(retry.revision);
        await send(next.op_id, { result: "unknown", errorCode: "timeout" });
        await expect(portal.list()).resolves.toMatchObject([
          { card_change: "uncertain", pm_last4: null },
        ]);
      }));

    async function renewal(
      side: Awaited<ReturnType<typeof monthly>>["A"],
      amounts: number[],
    ) {
      const id = "in_Renewal";
      const start = Math.floor(Date.now() / 1000) + 62 * 86_400;
      const total = amounts.reduce((sum, n) => sum + n, 0);

      const object = {
        id,
        object: "invoice",
        currency: "usd",
        livemode: false,
        customer: "cus_Example",
        created: start,
        billing_reason: "subscription_cycle",
        amount_due: total,
        amount_paid: total,
        parent: {
          type: "subscription_details",
          subscription_details: { subscription: "sub_Example" },
        },
        lines: {
          object: "list",
          has_more: false,
          data: amounts.map((amount, i) => ({
            id: `il_Renewal${i}`,
            object: "line_item",
            amount,
            currency: "usd",
            period: { start, end: start + 30 * 86_400 },
            parent: {
              type: "subscription_item_details",
              subscription_item_details: { subscription_item: `si_Item${i}` },
            },
          })),
        },
      };

      const event = await storeEvent(db, side, {
        type: "invoice.paid",
        payload: (e) => ({ ...e, data: { object } }),
      });

      const claim = await claimEvent(db, event.id);

      const args = invoiceApplyArgs(event.id, readInteger(claim.attempt), {
        id,
        object: "invoice",
        payments: {
          object: "list",
          data: [
            {
              id: "inpay_Renewal",
              object: "invoice_payment",
              status: "paid",
              payment: { type: "payment_intent", payment_intent: "pi_Renewal" },
            },
          ],
        },
      });

      return await service("SELECT public.apply_invoice($1,$2,$3) AS answer", [
        args.p_event,
        args.p_attempt,
        args.p_payments,
      ]);
    }

    it.each(["donor", "staff"])(
      "a failed staff stop is visible and retryable by %s, with one operation until provider confirmation",
      (actor) =>
        inTx(db, async () => {
          const { group, portal, stop, readStaff, readSupport, ops } =
            await monthly();

          const first = await stop(1);

          const op = requiredFixture(first.op_id);

          const failed = await send(op, {
            result: "not_performed",
            errorCode: "not_sent",
          });

          expect(failed.recorded.status).toBe("dead_letter");

          const visible = [
            { status: "stop_pending", stop_failed: true, revision: 2 },
          ];

          await expect(portal.list()).resolves.toMatchObject(visible);
          await expect(readStaff()).resolves.toMatchObject(visible);

          const retry =
            actor === "donor"
              ? await portal.cancel(group, { revision: 2, key: randomUUID() })
              : await stop(2);

          expect(retry.op_id).toBe(first.op_id);
          await expect(ops()).resolves.toMatchObject([
            { id: first.op_id, status: "queued", attempts: 0 },
          ]);
          await expect(portal.list()).resolves.toMatchObject([
            { status: "stop_pending", stop_failed: false },
          ]);

          const sent = await send(op, {
            result: "succeeded",
            providerObjectId: "sub_Example",
            status: "canceled",
          });

          expect(sent.claimed.idem_key).toBe(failed.claimed.idem_key);
          expect(sent.recorded.status).toBe("linked");

          const ended = [
            {
              status: "cancelled",
              stop_failed: false,
              revision: 3,
              next_date: null,
            },
          ];

          await expect(readStaff()).resolves.toMatchObject(ended);
          await expect(portal.list()).resolves.toMatchObject(ended);
          await expect(readSupport()).resolves.toMatchObject([
            { status: "cancelled", next_date: null },
          ]);
        }),
    );

    it("a failed reduction leaves the confirmed $50 in all reads and permits a fresh $20 request exactly once", () =>
      inTx(db, async () => {
        const {
          group,
          line,
          request,
          readStaff,
          readSupport,
          portal,
          change,
          refusal,
          ops,
        } = await monthly();

        const proposed = await request();
        await expect(portal.list()).resolves.toMatchObject([
          { amount_cents: 5000, amount_change: "pending" },
        ]);

        const failure = await send(proposed.op_id, {
          result: "not_performed",
          errorCode: "not_sent",
        });

        expect(failure.recorded.status).toBe("dead_letter");

        const unchanged = [
          {
            amount_cents: 5000,
            lines: [{ amount_cents: 5000 }],
            amount_change: "failed",
          },
        ];

        await expect(portal.list()).resolves.toMatchObject(unchanged);
        await expect(readStaff()).resolves.toMatchObject(unchanged);
        await expect(readSupport()).resolves.toMatchObject([
          { amount_cents: 5000 },
        ]);
        await expect(refusal(request)).resolves.toBe("55000");

        const retry = {
          ...change,
          key: randomUUID(),
          revision: proposed.revision,
        };

        await expect(
          refusal(
            () => portal.amount(group, { ...retry, cents: 5000 }),
            "Check the amount and try again.",
          ),
        ).resolves.toBe("22023");
        const next = await portal.amount(group, retry);
        expect(next.op_id).not.toBe(proposed.op_id);
        await expect(portal.amount(group, retry)).resolves.toEqual(next);
        await expect(ops()).resolves.toHaveLength(2);

        const success = await send(next.op_id, {
          result: "succeeded",
          providerObjectId: "sub_Example",
          items: [{ lineId: line, itemId: "si_Item0", priceId: "price_20" }],
        });

        expect(success.claimed.request).toMatchObject({
          items: [{ line_id: line, amount_cents: 2000 }],
        });
        expect(success.recorded.status).toBe("linked");
        await expect(portal.list()).resolves.toMatchObject([
          { amount_cents: 2000, amount_change: null },
        ]);
        await expect(readStaff()).resolves.toMatchObject([
          { amount_cents: 2000 },
        ]);
        await expect(readSupport()).resolves.toMatchObject([
          { amount_cents: 2000 },
        ]);
      }));

    it("applies the original $50 renewal when a $20 change never reached the provider", () =>
      inTx(db, async () => {
        const { A, request } = await monthly();
        await send((await request()).op_id, {
          result: "refused",
          errorCode: "invalid_change",
        });
        await expect(renewal(A, [5000])).resolves.toMatchObject({
          outcome: "applied",
        });
      }));

    it("keeps an uncertain reduction protected and reconciles a payment at the proposed amount", () =>
      inTx(db, async () => {
        const {
          A,
          group,
          portal,
          request,
          readStaff,
          readSupport,
          refusal,
          change,
        } = await monthly();

        const pending = await request();

        const unknown = await send(pending.op_id, {
          result: "unknown",
          errorCode: "timeout",
        });

        expect(unknown.recorded.status).toBe("parked");

        const unconfirmed = [
          { amount_cents: 5000, amount_change: "uncertain" },
        ];

        await expect(portal.list()).resolves.toMatchObject(unconfirmed);
        await expect(readStaff()).resolves.toMatchObject(unconfirmed);
        await expect(readSupport()).resolves.toMatchObject([
          { amount_cents: 5000 },
        ]);
        await expect(
          refusal(() =>
            portal.amount(group, { ...change, revision: 2, key: randomUUID() }),
          ),
        ).resolves.toBe("55000");
        await expect(renewal(A, [2000])).resolves.toMatchObject({
          outcome: "reconciliation",
        });
        await expect(readStaff()).resolves.toMatchObject([
          { cases: [{ expected_cents: 5000, paid_cents: 2000 }] },
        ]);
      }));

    it("uses confirmed siblings for the next preview and allocation after a failed change", () =>
      inTx(db, async () => {
        const { A, group, leg, request, portal, change, recipient } =
          await monthly();

        const sibling = randomUUID();
        await db.query(
          `INSERT INTO public.recurring_lines(tenant_id,id,group_id,legal_entity_id,line_num,fund_id,is_fee_cover,status)
          VALUES($1,$2,$3,$4,2,$5,false,'active')`,
          [A.tenant, sibling, group, A.entity, A.fund],
        );
        await db.query(
          `INSERT INTO public.recurring_line_terms(tenant_id,group_id,line_id,term_rev,version_num,fund_id,is_fee_cover,amount_cents,effective_date,by_kind)
          VALUES($1,$2,$3,1,1,$4,false,1000,current_date,'intake')`,
          [A.tenant, group, sibling, A.fund],
        );
        await db.query(
          `INSERT INTO public.recurring_item_bindings(tenant_id,leg_id,line_id,item_id,active_cents,is_current)
          VALUES($1,$2,$3,'si_Item1',1000,true)`,
          [A.tenant, leg, sibling],
        );
        await send((await request()).op_id, {
          result: "refused",
          errorCode: "invalid_change",
        });

        const next = await portal.amount(group, {
          ...change,
          lineId: sibling,
          cents: 1500,
          key: randomUUID(),
          revision: 2,
        });

        expect(next.new_total_cents).toBe(6500);

        const sent = await send(next.op_id, {
          result: "succeeded",
          providerObjectId: "sub_Example",
          items: [{ lineId: sibling, itemId: "si_Item1", priceId: "price_15" }],
        });

        expect(sent.claimed.request).toMatchObject({
          items: [{ line_id: sibling, amount_cents: 1500 }],
        });
        expect(sent.recorded.status).toBe("linked");
        await expect(renewal(A, [5000, 1500])).resolves.toMatchObject({
          outcome: "applied",
        });

        const allocation = await db.query(
          `SELECT a.amount::int AS cents, a.missionary_id, a.fund_id
           FROM public.staged_gifts AS g
           JOIN public.staged_gift_allocations AS a
             ON a.tenant_id = g.tenant_id AND a.staged_gift_id = g.id
          WHERE g.tenant_id = $1 AND g.stripe_payment_intent_id = $2
          ORDER BY a.line_number`,
          [A.tenant, "pi_Renewal"],
        );

        expect(recipient?.worker).toBeTruthy();
        expect(allocation.rows).toEqual([
          { cents: 5000, missionary_id: recipient?.worker, fund_id: null },
          { cents: 1500, missionary_id: null, fund_id: A.fund },
        ]);
      }));
  });

  it("refuses a change to the same amount and queues nothing", () =>
    inTx(db, async () => {
      const { group, line, portal, refusal, ops } = await stoppableGift();

      await expect(
        refusal(
          () =>
            portal.amount(group, {
              revision: 1,
              key: randomUUID(),
              lineId: line,
              cents: 500,
              fee: 0,
            }),
          "Check the amount and try again.",
        ),
      ).resolves.toBe("22023");
      await expect(ops()).resolves.toEqual([]);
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
            `select record_type, field_key, visible, editable, exportable, sensitivity_category from public.field_policies
              where tenant_id is null and surface = 'donor'
                and (record_type, field_key) in (('recurring_groups','commitment_status'),('recurring_groups','commitment_revision'),('recurring_invoices','invoice_status'))
              order by record_type, field_key`,
          )
        ).rows,
      ).toEqual([
        {
          record_type: "recurring_groups",
          field_key: "commitment_revision",
          visible: true,
          editable: false,
          exportable: false,
          sensitivity_category: "financial",
        },
        {
          record_type: "recurring_groups",
          field_key: "commitment_status",
          visible: true,
          editable: false,
          exportable: false,
          sensitivity_category: "financial",
        },
        {
          record_type: "recurring_invoices",
          field_key: "invoice_status",
          visible: true,
          editable: false,
          exportable: false,
          sensitivity_category: "financial",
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
      const amount = requiredFixture((await ops())[0]);
      await db.query(
        "update public.recurring_provider_ops set status='dead_letter',park_reason='dead_letter',parked_at=now(),attempts=8 where id=$1",
        [amount.id],
      );
      await expect(refusal(() => portal.amount(group, change))).resolves.toBe(
        "55000",
      );

      await db.query(
        "update public.recurring_provider_ops set status='parked',park_reason='outcome_unknown',unknown_out=true where id=$1",
        [amount.id],
      );
      await expect(
        refusal(
          async () =>
            await portal.amount(group, {
              ...change,
              revision: await revision(),
              key: randomUUID(),
              cents: 900,
            }),
        ),
      ).resolves.toBe("55000");

      const stop = { revision: await revision(), key: randomUUID() };
      await portal.cancel(group, stop);
      const lastOp = (await ops()).at(-1);
      expect(lastOp).toMatchObject({
        request_kind: "cancel_subscription",
        status: "queued",
      });
      const cancel = requiredFixture(lastOp);

      for (const dead of [
        "status='dead_letter',park_reason='dead_letter',attempts=8",
        "status='refused',park_reason=NULL,attempts=1",
        "status='parked',park_reason='outcome_unknown',unknown_out=true,attempts=8",
      ]) {
        await db.query(
          `update public.recurring_provider_ops set ${dead},parked_at=now(),sent_at=now()-interval '1 day',send_deadline=now()-interval '1 hour',next_at=now()+interval '1 day' where id=$1`,
          [cancel.id],
        );
        await expect(
          portal.cancel(group, {
            revision: await revision(),
            key: randomUUID(),
          }),
        ).resolves.toMatchObject({ op_id: cancel.id, status: "stop_pending" });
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
      await expect(portal.cancel(group, stop)).resolves.toMatchObject({
        op_id: cancel.id,
      });
      expect((await ops()).at(-1)).toMatchObject({ status: "queued" });

      await db.query(
        "update public.recurring_cohorts set ctrl_state='control_lost' where id=$1",
        [cohort],
      );
      await expect(
        refusal(
          async () =>
            await portal.cancel(group, {
              revision: await revision(),
              key: randomUUID(),
            }),
        ),
      ).resolves.toBe("55000");
    }));
});
