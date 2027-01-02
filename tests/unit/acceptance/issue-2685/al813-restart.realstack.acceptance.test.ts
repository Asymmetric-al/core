import { randomUUID } from "node:crypto";

import { QueryProvider } from "@asym/database/providers";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import {
  DonorCommitment,
  StaffCommitment,
} from "../../../../packages/api/src/donate/recurring-contract";
import { staffCommitmentsArgs } from "../../../../packages/api/src/admin/recurring/service";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  endClean,
  explainPlan,
  inTx,
  outcomeOf,
  person,
  requiredFixture,
  role,
  staff,
  worker,
} from "../issue-2681/wp8a-rest1-harness";
import type { Side, Staff } from "../issue-2681/wp8a-rest1-harness";
import { createRestartTermsHandler } from "../../../../packages/api/src/donate/guest/restart-handler";
import { useMonthlyRestart } from "../../../../packages/database/hooks/donor-recurring";
import {
  blockedBy,
  pidOf,
  secondEntityBinding,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  asService,
  claim,
  dayFrom,
  member,
  report,
} from "./al813-skip-harness";
import { restartKit } from "./al813-restart-harness";
import type { OldGift } from "./al813-restart-harness";

const UNAVAILABLE = {
  ok: false,
  code: "P0002",
  message: "restart_unavailable",
};

const NOT_READY = { ok: false, code: "55000", message: "restart_not_ready" };
const EXISTS = { ok: false, code: "55000", message: "restart_exists" };

const DAY = 86_400;

type Plan = ReturnType<typeof explainPlan>;

const nodes = (plan: Plan): Plan[] => [
  plan,
  ...(plan.Plans ?? []).flatMap(nodes),
];

const OF_EACH_GIFT = [
  "recurring_groups",
  "recurring_cohorts",
  "recurring_execution_legs",
  "recurring_provider_ops",
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-813 a donor starts a stopped monthly gift again",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = restartKit(db);

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(() => endClean(db));

    const wells = (side: Side) =>
      kit.orgFund(side, { name: "Clean water", code: `w-${randomUUID()}` });

    const amounts = async (gift: OldGift) =>
      (await kit.ready(gift)).destinations.map((line) => line.amount_cents);

    async function staffList(who: Staff, donorId?: string) {
      const args = staffCommitmentsArgs(who.tenant, { donorId });

      const answer = await asCaller(
        db,
        who,
        "SELECT public.staff_recurring_commitments($1,$2,$3,$4) AS r",
        [args.p_tenant, args.p_donor, args.p_status, args.p_limit],
      );

      return StaffCommitment.array().parse(readRow(answer.rows[0]).r);
    }

    const donorGift = async (gift: OldGift, group = gift.group) => {
      const found = DonorCommitment.array()
        .parse(await kit.donorList(gift))
        .find((row) => row.group_id === group);

      if (!found || found.unverified) {
        throw new Error("The donor does not see this gift.");
      }

      return found;
    };

    describe("what is suggested", () => {
      it("returns the first organization's starter General Fund to the donor on restart", () =>
        inTx(db, async () => {
          const tenant = "00000000-0000-0000-0000-000000000001";
          const entity = "3ced4432-b5b7-219c-6eb4-21831da341e3";
          const fund = "720b11ba-4287-cd78-10b8-4470f0de5ef4";

          await kit.rows(
            `insert into public.legal_entities
               (id, tenant_id, name, country_code, currency, legal_name)
             values ($1, $2, 'First organization', 'US', 'usd', 'First organization')
             on conflict (id) do nothing`,
            [entity, tenant],
          );
          await kit.rows(
            `insert into public.funds
               (id, tenant_id, legal_entity_id, name, currency, fund_kind, public_visibility, restriction_class)
             values ($1, $2, $3, 'General Fund', 'usd', 'organization', 'listed', 'unrestricted')
             on conflict (id) do update set public_visibility='listed'
             where funds.tenant_id=$2 and funds.legal_entity_id=$3 and funds.name='General Fund'`,
            [fund, tenant, entity],
          );

          const { A } = await kit.world();

          const { account, binding } = await secondEntityBinding(db, {
            ...A,
            tenant,
            otherEntity: entity,
          });

          const side = { ...A, tenant, entity, fund, account, binding };

          const old = await kit.stopped(side, [{ fund, cents: 4000 }]);
          await kit.follow(old);

          const post = createRestartTermsHandler({
            enabled: () => true,
            resolveActor: async () => ({
              user_id: old.giver.user,
              email: old.giver.email,
              email_confirmed: true,
            }),
            rpc: () => async (name, args) => {
              assert(name === "recurring_restart_terms");

              const result = await asService(
                db,
                "select public.recurring_restart_terms($1, $2::jsonb) as r",
                [args.p_group, JSON.stringify(args.p_actor)],
              );

              return { data: outcomeOf(result), error: null };
            },
          });

          let terms: ReturnType<typeof useMonthlyRestart>["terms"] | undefined;

          function Restart() {
            terms = useMonthlyRestart(old.group, old.giver.user).terms;

            return null;
          }

          renderToString(
            createElement(QueryProvider, { children: createElement(Restart) }),
          );

          const fetch = vi
            .spyOn(globalThis, "fetch")
            .mockImplementation((path, init) => {
              expect(path).toBe("/api/checkout/restart");

              return post(
                new Request(
                  "https://donor.asymmetric.al/api/checkout/restart",
                  init,
                ),
              );
            });

          try {
            await expect(
              requiredFixture(terms).refetch({ throwOnError: true }),
            ).resolves.toMatchObject({
              data: {
                state: "ready",
                destinations: [{ fundId: fund, amountCents: 4000, open: true }],
                restartedAs: [{ targets: [fund] }],
              },
            });
          } finally {
            fetch.mockRestore();
          }
        }));

      it("names every destination with its own amount, and no fee line", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const recipient = await worker(db, A, "standard");
          const fund = await wells(A);

          const old = await kit.stopped(
            A,
            [
              { fund, cents: 4000 },
              { missionary: recipient, cents: 3500 },
            ],
            { coverFees: true },
          );

          await expect(kit.ready(old)).resolves.toEqual({
            group_id: old.group,
            state: "ready",
            stopped_on: dayFrom(0),
            currency: "usd",
            cover_fees: true,
            was_anonymous: false,
            had_final_date: false,
            restarted_as: [],
            destinations: [
              {
                fund_id: fund,
                amount_cents: 4000,
                open: true,
                label: "Clean water",
              },
              {
                missionary_id: recipient,
                amount_cents: 3500,
                open: true,
                label: "Field partner",
              },
            ],
          });
        }));

      it("says that the old gift had a last date", () =>
        inTx(db, async () => {
          const { A } = await kit.world();

          const old = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);
          await kit.rows(
            `insert into public.recurring_schedule_epochs
               (tenant_id,cohort_id,epoch_num,cadence,giving_tz,anchor_date,anchor_day,effective_date,final_date)
             select e.tenant_id,e.cohort_id,2,e.cadence,e.giving_tz,e.anchor_date,e.anchor_day,e.effective_date,e.anchor_date+400
               from public.recurring_schedule_epochs e join public.recurring_cohorts c on c.id=e.cohort_id
              where c.group_id=$1`,
            [old.group],
          );

          await expect(kit.ready(old)).resolves.toMatchObject({
            had_final_date: true,
          });
        }));

      it("leaves out a line that the donor ended before the stop, although that end was not sent", () =>
        inTx(db, async () => {
          const { A } = await kit.world();

          const old = await kit.started(A, [
            { fund: A.fund, cents: 2500 },
            { fund: await wells(A), cents: 4000 },
          ]);

          const [line] = await kit.rows(
            `select l.id, g.commitment_revision as revision, private.recurring_next_date(c.tenant_id,c.id)::text as next
               from public.recurring_lines l join public.recurring_cohorts c on c.group_id=l.group_id
               join public.recurring_groups g on g.id=l.group_id
              where l.group_id=$1 and l.line_num=1`,
            [old.group],
          );

          const { id, next, revision } = readRow(line);

          outcomeOf(
            await asCaller(
              db,
              old.donor,
              "SELECT public.end_recurring_line($1,$2,$3,$4,$5,$6) AS r",
              [A.tenant, old.group, id, next, revision, randomUUID()],
            ),
          );
          await kit.stop(old);

          await expect(amounts(old)).resolves.toEqual([4000]);
        }));

      it("keeps the lines that ran until the gift reached its last date", () =>
        inTx(db, async () => {
          const { A } = await kit.world();

          const old = await kit.stopped(A, [
            { fund: A.fund, cents: 2500 },
            { fund: await wells(A), cents: 4000 },
          ]);

          await kit.rows(
            `insert into public.recurring_line_terms
               (tenant_id,group_id,line_id,term_rev,version_num,fund_id,missionary_id,is_fee_cover,amount_cents,effective_date,last_date,by_kind)
             select t.tenant_id,t.group_id,t.line_id,t.term_rev+1,t.version_num+1,t.fund_id,t.missionary_id,t.is_fee_cover,t.amount_cents,
                    t.effective_date,(now() at time zone 'UTC')::date,'donor'
               from public.recurring_line_terms t where t.group_id=$1`,
            [old.group],
          );

          await expect(amounts(old)).resolves.toEqual([2500, 4000]);
        }));

      it("leaves out an amount that would have started after the stop", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const old = await kit.started(A, [{ fund: A.fund, cents: 2500 }]);
          await kit.changeAmount(old, 0, 9000);
          await kit.stop(old);

          await expect(amounts(old)).resolves.toEqual([2500]);
        }));

      it("takes an amount that a gift was still taken with before the stop was done", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const old = await kit.started(A, [{ fund: A.fund, cents: 2500 }]);
          const start = await kit.changeAmount(old, 0, 9000);
          const op = await kit.askStop(old);
          await kit.paid(old, { start, cents: [9000] });
          await kit.send(op, {
            result: "succeeded",
            providerObjectId: old.sub,
            status: "canceled",
          });

          await expect(amounts(old)).resolves.toEqual([9000]);
        }));

      it("takes an amount whose day came before the donor stopped, without a gift", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const old = await kit.started(A, [{ fund: A.fund, cents: 2500 }]);
          await kit.changeAmount(old, 0, 9000);
          await kit.stop(old);
          await kit.rows(
            "update public.recurring_groups set cancel_at=cancel_at+interval '40 days', ended_at=ended_at+interval '40 days' where id=$1",
            [old.group],
          );

          await expect(amounts(old)).resolves.toEqual([9000]);
        }));

      it("leaves out an amount change that failed", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const old = await kit.started(A, [{ fund: A.fund, cents: 2500 }]);
          await kit.failedAmountChange(old, 9000);
          await kit.stop(old);
          await kit.rows(
            "update public.recurring_groups set cancel_at=cancel_at+interval '40 days', ended_at=ended_at+interval '40 days' where id=$1",
            [old.group],
          );

          await expect(amounts(old)).resolves.toEqual([2500]);
        }));

      it.each(["unknown", "sending"])(
        "names no amount when a change of before the stop is %s, and the amount once it is answered",
        (status) =>
          inTx(db, async () => {
            const { A } = await kit.world();
            const fund = await wells(A);

            const old = await kit.started(A, [
              { fund: A.fund, cents: 2500 },
              { fund, cents: 4000 },
            ]);

            const op = await kit.askAmount(old, 9000);
            await kit.stop(old);
            await kit.setOperation(op, status);
            await expect(amounts(old)).resolves.toEqual([2500, 4000]);

            await kit.rows(
              "update public.recurring_groups set cancel_at=cancel_at+interval '40 days', ended_at=ended_at+interval '40 days' where id=$1",
              [old.group],
            );
            await expect(kit.ready(old)).resolves.toMatchObject({
              destinations: [
                { fund_id: A.fund, amount_cents: null, open: true },
                { fund_id: fund, amount_cents: 4000 },
              ],
            });
            await expect(kit.again(old)).resolves.toMatchObject({ ok: true });

            await kit.rows(
              "update public.recurring_provider_ops set status='linked',unknown_out=false,park_reason=null,parked_at=null,lease_at=null where id=$1",
              [op],
            );
            await expect(amounts(old)).resolves.toEqual([9000, 4000]);
          }),
      );

      it("names the amount when a change of before the stop was never sent", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const old = await kit.started(A, [{ fund: A.fund, cents: 2500 }]);
          await kit.askAmount(old, 9000);
          await kit.stop(old);
          await kit.rows(
            "update public.recurring_groups set cancel_at=cancel_at+interval '40 days', ended_at=ended_at+interval '40 days' where id=$1",
            [old.group],
          );

          await expect(amounts(old)).resolves.toEqual([2500]);
        }));

      it("says only the amount of a destination that takes no new gift", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const hidden = await worker(db, A, "standard");
          const fund = await wells(A);

          const old = await kit.stopped(A, [
            { fund, cents: 4000 },
            { missionary: hidden, cents: 3500 },
          ]);

          await kit.follow(old);
          await kit.rows(
            "update public.parties set do_not_publish=true where id=(select party_id from public.missionaries where id=$1)",
            [hidden],
          );
          await kit.rows(
            "update public.funds set public_visibility='hidden' where id=$1",
            [fund],
          );

          const answer = outcomeOf(await kit.ask(old.group, old.giver));
          expect(answer).toMatchObject({
            restarted_as: [{ state: "running", targets: [] }],
          });
          expect(answer.destinations).toEqual([
            { amount_cents: 4000, open: false },
            { amount_cents: 3500, open: false },
          ]);
          expect(JSON.stringify(answer)).not.toMatch(
            new RegExp(`${fund}|${hidden}`),
          );
        }));

      it("answers every gift that is not the login's own as one that does not exist", () =>
        inTx(db, async () => {
          const { A, B } = await kit.world();
          const old = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);
          const foreign = await kit.stopped(B, [{ fund: B.fund, cents: 2500 }]);
          const neighbour = await kit.newGiver(A);

          const unproven = await kit.stopped(A, [
            { fund: A.fund, cents: 2500 },
          ]);

          await kit.rows(
            "update public.recurring_groups set needs_proof=true where id=$1",
            [unproven.group],
          );

          const neverPaid = await kit.signUp(
            A,
            [{ fund: A.fund, cents: 2500 }],
            { giver: old.giver },
          );

          const nowhere = await kit.ask(randomUUID(), old.giver);
          expect(nowhere).toMatchObject(UNAVAILABLE);

          const others = [
            await kit.ask(old.group, neighbour),
            await kit.ask(foreign.group, old.giver),
            await kit.ask(unproven.group, unproven.giver),
            await kit.ask(neverPaid.group, old.giver),
            await kit.ask(old.group, foreign.giver),
          ];

          for (const answer of others) {
            expect(answer).toEqual(nowhere);
          }
        }));

      it("answers nobody while the organization or the login is suspended", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const old = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);

          await db.query("savepoint before_suspension");
          await kit.rows(
            "update authz.memberships set is_active=false, revoked_at=now() where id=$1",
            [old.giver.assignment],
          );
          await expect(kit.ask(old.group, old.giver)).resolves.toMatchObject(
            UNAVAILABLE,
          );
          await db.query("rollback to savepoint before_suspension");

          await kit.rows(
            "update public.tenants set status='suspended' where id=$1",
            [A.tenant],
          );
          await expect(kit.ask(old.group, old.giver)).resolves.toMatchObject(
            UNAVAILABLE,
          );
          await expect(kit.again(old)).resolves.toMatchObject({ ok: false });
        }));

      it("is for the server's checkout only", async () => {
        const { rows } = await db.query(
          `SELECT r.role, has_function_privilege(r.role,'public.recurring_restart_terms(uuid,jsonb)','EXECUTE') AS runs
             FROM (VALUES ('anon'),('authenticated'),('service_role')) AS r(role)`,
        );

        expect(rows).toEqual([
          { role: "anon", runs: false },
          { role: "authenticated", runs: false },
          { role: "service_role", runs: true },
        ]);
      });
    });

    describe("when it can be started again", () => {
      const both = async (gift: OldGift) => ({
        suggested: (await kit.suggested(gift)).state,
        shown: (await donorGift(gift)).restart,
        begun: await kit.again(gift),
      });

      it("offers nothing while the gift runs or its stop is not proven", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const gift = await kit.started(A, [{ fund: A.fund, cents: 2500 }]);

          await expect(both(gift)).resolves.toMatchObject({
            suggested: "running",
            shown: "running",
            begun: NOT_READY,
          });

          await kit.askStop(gift);
          await expect(both(gift)).resolves.toMatchObject({
            suggested: "stopping",
            shown: "stopping",
            begun: NOT_READY,
          });
        }));

      it.each([
        [
          "an operation without an answer",
          "update public.recurring_provider_ops set unknown_out=true, status='parked', park_reason='outcome_unknown' where group_id=$1 and request_kind='create_subscription'",
        ],
        [
          "an operation that waits",
          "update public.recurring_provider_ops set status='queued' where group_id=$1 and request_kind='create_subscription'",
        ],
        [
          "a subscription the provider still keeps",
          "update public.recurring_execution_legs set p_status='unpaid' where cohort_id=(select id from public.recurring_cohorts where group_id=$1)",
        ],
        [
          "an account whose identity is in doubt",
          "update public.recurring_cohorts set ctrl_state='quarantined' where group_id=$1",
        ],
      ])("offers nothing with %s", (_name, change) =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const gift = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);
          await kit.rows(change, [gift.group]);

          await expect(both(gift)).resolves.toMatchObject({
            suggested: "unresolved",
            shown: "unresolved",
            begun: NOT_READY,
          });
        }),
      );

      const states = ["queued", "sending", "retry_wait", "unknown"];

      it.each([
        "update_item_amount",
        "set_payment_method",
        "skip_occurrence",
        "pause_collection",
        "resume_collection",
        "check_collection",
      ])("is not held back by %s, in whatever state", (kind) =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const gift = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);
          const op = await kit.operation(gift, kind, "queued");
          const seen: string[] = [];

          for (const state of states) {
            await kit.setOperation(op, state);
            seen.push((await kit.suggested(gift)).state);
          }

          expect(seen).toEqual(states.map(() => "ready"));
          await expect(both(gift)).resolves.toMatchObject({
            shown: "ready",
            begun: { ok: true },
          });
          await expect(kit.group(gift.group)).resolves.toMatchObject({
            status: "cancelled",
          });
        }),
      );

      it.each([
        "cancel_subscription",
        "disable_invoice_auto_advance",
        "a_later_kind",
      ])("is held back by %s until it has an answer", (kind) =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const gift = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);
          await kit.rows(
            "alter table public.recurring_provider_ops drop constraint recurring_provider_ops_request_kind_check",
          );
          const op = await kit.operation(gift, kind, "queued");
          const seen: string[] = [];

          for (const state of states) {
            await kit.setOperation(op, state);
            seen.push((await kit.suggested(gift)).state);
          }

          expect(seen).toEqual(states.map(() => "unresolved"));
          await expect(both(gift)).resolves.toMatchObject({
            shown: "unresolved",
            begun: NOT_READY,
          });
        }),
      );

      it("is not held back by an operation that was never sent, or by an old unpaid gift", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const gift = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);
          await kit.rows(
            "update public.recurring_provider_ops set status='parked', park_reason='binding_disconnected' where group_id=$1 and request_kind='create_subscription'",
            [gift.group],
          );
          await kit.rows(
            "update public.recurring_invoices set invoice_status='payment_failed', paid_cents=0 where group_id=$1",
            [gift.group],
          );

          await expect(both(gift)).resolves.toMatchObject({
            suggested: "ready",
            shown: "ready",
            begun: { ok: true },
          });
        }));
    });

    describe("the new gift", () => {
      it("follows the old one, which stays as it was", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const old = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);
          const before = await kit.group(old.group);
          const next = await kit.follow(old);

          expect(next.sub).not.toBe(old.sub);
          await expect(kit.group(next.group)).resolves.toMatchObject({
            status: "active",
            pred: old.group,
            ops: 1,
          });
          await expect(kit.group(old.group)).resolves.toEqual(before);
          expect(before).toMatchObject({ status: "cancelled", pred: null });
        }));

      it("keeps its link for good", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const old = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);
          const other = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);
          const next = await kit.follow(old);

          for (const [group, pred] of [
            [next.group, null],
            [next.group, other.group],
            [other.group, old.group],
          ]) {
            await db.query("SAVEPOINT sealed");
            await expect(
              db.query(
                "UPDATE public.recurring_groups SET pred_group_id=$2 WHERE id=$1",
                [group, pred],
              ),
            ).rejects.toMatchObject({ code: "23514" });
            await db.query("ROLLBACK TO SAVEPOINT sealed");
          }
        }));

      it("refuses a gift that is not the login's own, and a guest", () =>
        inTx(db, async () => {
          const { A, B } = await kit.world();
          const old = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);
          const foreign = await kit.stopped(B, [{ fund: B.fund, cents: 2500 }]);
          const neighbour = await kit.newGiver(A);

          await expect(
            kit.again(old, { giver: neighbour }),
          ).resolves.toMatchObject(UNAVAILABLE);
          await expect(
            kit.again(
              { ...old, group: foreign.group },
              {
                lines: [{ fund: A.fund, cents: 2500 }],
              },
            ),
          ).resolves.toMatchObject(UNAVAILABLE);
          await expect(
            kit.again(
              { ...old, group: randomUUID() },
              {
                lines: [{ fund: A.fund, cents: 2500 }],
              },
            ),
          ).resolves.toMatchObject(UNAVAILABLE);

          const guest = await asService(
            db,
            `select public.begin_recurring_gift(p_host => h.host, p_surface => 'website', p_key => 'guest-key',
               p_lines => $1::jsonb, p_fee => 0, p_pm => 'card', p_anon => false, p_source => null,
               p_contact => $2::jsonb, p_actor => null, p_site_id => null, p_cadence => 'monthly') as r
               from (select $3::text as host) h`,
            [
              JSON.stringify([{ fund_id: A.fund, amount: 2500 }]),
              JSON.stringify({
                email: old.giver.email,
                anchor_date: dayFrom(0),
                restart: { group_id: old.group, known: [] },
              }),
              (await kit.admit(A)).site,
            ],
          );

          expect(guest).toMatchObject(UNAVAILABLE);
          await expect(kit.followers(old.group)).resolves.toEqual([]);
        }));

      it("answers a lost answer with the gift it began, and refuses the key for another one", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const old = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);

          const other = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }], {
            giver: old.giver,
          });

          const key = randomUUID();
          const first = outcomeOf(await kit.again(old, { key }));
          const second = outcomeOf(await kit.again(old, { key }));

          expect(first.outcome).toBe("created");
          expect(second).toMatchObject({
            outcome: "replayed",
            group_id: first.group_id,
          });
          await expect(kit.followers(old.group)).resolves.toHaveLength(1);
          await expect(kit.again(other, { key })).resolves.toMatchObject({
            ok: false,
            message: "idempotency_key_reused",
          });
        }));

      it("asks before a second gift to a destination that runs again", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const fund = await wells(A);

          const old = await kit.stopped(A, [
            { fund: A.fund, cents: 2500 },
            { fund, cents: 1000 },
          ]);

          const first = [{ fund: A.fund, cents: 2500 }];
          const next = await kit.follow(old, { lines: first });

          await expect(kit.again(old, { lines: first })).resolves.toMatchObject(
            EXISTS,
          );
          await expect(
            kit.again(old, { lines: first, known: [randomUUID()] }),
          ).resolves.toMatchObject(EXISTS);
          await expect(
            kit.again(old, { lines: [{ fund, cents: 1000 }] }),
          ).resolves.toMatchObject({ ok: true });

          await db.query("SAVEPOINT further");
          await expect(
            kit.again(old, { lines: first, known: [next.group] }),
          ).resolves.toMatchObject({ ok: true });
          await db.query("ROLLBACK TO SAVEPOINT further");

          await kit.stop(next);
          await expect(kit.again(old, { lines: first })).resolves.toMatchObject(
            { ok: true },
          );
        }));

      it("counts a paid gift that the subscription did not report yet", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const old = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);
          const next = await kit.follow(old);
          await kit.rows(
            "update public.recurring_groups set commitment_status='pending' where id=$1",
            [next.group],
          );

          await expect(kit.ready(old)).resolves.toMatchObject({
            restarted_as: [{ group_id: next.group, state: "running" }],
          });
          await expect(kit.again(old)).resolves.toMatchObject(EXISTS);
        }));

      const paymentUnderWay = async (old: OldGift) =>
        await kit.signUp(old.side, [{ fund: old.side.fund, cents: 2500 }], {
          giver: old.giver,
          restart: { groupId: old.group, known: [] },
        });

      it("asks before a second gift while the first payment of the first one is not known", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const old = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);
          const begun = readText(outcomeOf(await kit.again(old)).group_id);

          await expect(kit.ready(old)).resolves.toMatchObject({
            restarted_as: [
              { group_id: begun, state: "unconfirmed", targets: [A.fund] },
            ],
          });
          await expect(kit.again(old)).resolves.toMatchObject(EXISTS);
          await expect(kit.followers(old.group)).resolves.toHaveLength(1);
          await expect(
            kit.again(old, { known: [begun] }),
          ).resolves.toMatchObject({ ok: true });
          await expect(kit.followers(old.group)).resolves.toHaveLength(2);
        }));

      it("asks while the bank still wants a step for the first payment", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const old = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);
          const waiting = await paymentUnderWay(old);

          await expect(kit.ready(old)).resolves.toMatchObject({
            restarted_as: [{ group_id: waiting.group, state: "unconfirmed" }],
          });
          await expect(kit.again(old)).resolves.toMatchObject(EXISTS);
        }));

      it.each([
        ["ended without a payment", "not_started"],
        ["was refused, and the answer is recorded", "refused"],
        ["was given up before it was sent", "dead_letter"],
      ])("is not held back by a gift that %s", (_name, end) =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const old = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);

          if (end === "refused") {
            const begun = outcomeOf(await kit.again(old));
            const op = readText(begun.op_id);
            const claimed = await claim(db, op);
            await report(db, op, readInteger(claimed.attempt), {
              result: "refused",
              errorCode: "stripe_card_error",
            });
          } else if (end === "dead_letter") {
            const begun = outcomeOf(await kit.again(old));
            await kit.rows(
              "update public.recurring_provider_ops set status='dead_letter',park_reason='dead_letter',parked_at=now() where id=$1",
              [begun.op_id],
            );
          } else {
            await kit.rows(
              "update public.recurring_groups set commitment_status='not_started' where id=$1",
              [(await paymentUnderWay(old)).group],
            );
          }

          await expect(kit.ready(old)).resolves.toMatchObject({
            restarted_as: [],
          });
          await expect(kit.again(old)).resolves.toMatchObject({ ok: true });
        }),
      );

      it("answers a repeated request with the gift it began, although the page has read of that gift by now", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const old = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);
          const key = randomUUID();
          const begun = outcomeOf(await kit.again(old, { key }));

          expect(
            outcomeOf(
              await kit.again(old, { key, known: [readText(begun.group_id)] }),
            ),
          ).toMatchObject({ outcome: "replayed", group_id: begun.group_id });
          await expect(kit.followers(old.group)).resolves.toHaveLength(1);
        }));

      it("refuses a closed destination as every new gift does", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const fund = await wells(A);
          const old = await kit.stopped(A, [{ fund, cents: 2500 }]);
          await kit.rows(
            "update public.funds set public_visibility='hidden' where id=$1",
            [fund],
          );

          await expect(kit.again(old)).resolves.toMatchObject({
            ok: false,
            code: "22023",
            message: "target_not_found",
          });
        }));
    });

    describe("a gift that was started again more than once", () => {
      const gift = (side: Side, fund = side.fund) => [{ fund, cents: 2500 }];

      async function stoppedAgain(old: OldGift, lines = gift(old.side)) {
        const after = await kit.follow(old, { lines });
        await kit.stop(after);

        return after;
      }

      const asksAbout = async (old: OldGift) =>
        (await kit.ready(old)).restarted_as.map((row) => row.group_id);

      it("asks about the gift that runs now, from the first one", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const first = await kit.stopped(A, gift(A));
          const second = await stoppedAgain(first);
          const third = await kit.follow(second);

          await expect(kit.ready(first)).resolves.toMatchObject({
            restarted_as: [
              {
                group_id: third.group,
                started_from: second.group,
                state: "running",
                targets: [A.fund],
              },
            ],
          });
          await expect(kit.again(first)).resolves.toMatchObject(EXISTS);
          await expect(
            kit.again(first, { known: [second.group] }),
          ).resolves.toMatchObject(EXISTS);
          await expect(
            kit.again(first, { known: [third.group] }),
          ).resolves.toMatchObject({ ok: true });
        }));

      it("asks about one whose first payment is not known, further down", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const first = await kit.stopped(A, gift(A));
          const second = await stoppedAgain(first);
          const begun = readText(outcomeOf(await kit.again(second)).group_id);

          await expect(kit.ready(first)).resolves.toMatchObject({
            restarted_as: [
              {
                group_id: begun,
                started_from: second.group,
                state: "unconfirmed",
              },
            ],
          });
          await expect(kit.again(first)).resolves.toMatchObject(EXISTS);
        }));

      it("asks about a gift that was started from the same earlier one", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const first = await kit.stopped(A, gift(A));
          const second = await stoppedAgain(first);
          const third = await kit.follow(first);

          await expect(asksAbout(second)).resolves.toEqual([third.group]);
          await expect(kit.again(second)).resolves.toMatchObject(EXISTS);
          await expect(
            kit.again(second, { known: [third.group] }),
          ).resolves.toMatchObject({ ok: true });
        }));

      it("asks from every gift of a chain of five", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const chain = [await kit.stopped(A, gift(A))];

          for (let n = 0; n < 3; n += 1) {
            chain.push(await stoppedAgain(requiredFixture(chain.at(-1))));
          }

          const last = await kit.follow(requiredFixture(chain.at(-1)));

          for (const old of chain) {
            await expect(asksAbout(old)).resolves.toEqual([last.group]);
            await expect(kit.again(old)).resolves.toMatchObject(EXISTS);
          }
        }));

      it("looks past a gift whose start failed, and leaves that one out", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const first = await kit.stopped(A, gift(A));
          const second = await stoppedAgain(first);
          const third = await kit.follow(second);
          await kit.rows(
            "update public.recurring_groups set commitment_status='not_started' where id=$1",
            [second.group],
          );

          await expect(asksAbout(first)).resolves.toEqual([third.group]);
          await expect(kit.again(first)).resolves.toMatchObject(EXISTS);
        }));

      it("doesn't ask about a gift to another destination", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const fund = await wells(A);

          const first = await kit.stopped(A, [
            ...gift(A),
            { fund, cents: 1000 },
          ]);

          const second = await stoppedAgain(first, gift(A, fund));
          await kit.follow(second);

          await expect(
            kit.again(first, { lines: gift(A) }),
          ).resolves.toMatchObject({ ok: true });
          await expect(
            kit.again(first, { lines: gift(A, fund) }),
          ).resolves.toMatchObject(EXISTS);
        }));

      it.each([
        [
          "the provider still keeps its subscription",
          "update public.recurring_execution_legs set p_status='unpaid' where cohort_id=(select id from public.recurring_cohorts where group_id=$1)",
        ],
        [
          "its cancellation has no answer",
          "update public.recurring_provider_ops set unknown_out=true, status='parked', park_reason='outcome_unknown', parked_at=now() where group_id=$1 and request_kind='cancel_subscription'",
        ],
      ])("offers none of them while one is not closed: %s", (_name, change) =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const fund = await wells(A);

          const first = await kit.stopped(A, [
            ...gift(A),
            { fund, cents: 1000 },
          ]);

          const open = await stoppedAgain(first, gift(A, fund));
          const sibling = await stoppedAgain(first, gift(A));
          await kit.rows(change, [open.group]);

          for (const old of [first, sibling, open]) {
            await expect(kit.suggested(old)).resolves.toMatchObject({
              state: "unresolved",
            });
            await expect(donorGift(old)).resolves.toMatchObject({
              restart: "unresolved",
            });
            await expect(kit.again(old)).resolves.toMatchObject(NOT_READY);
          }
        }),
      );

      it("keeps the two lists to the gift directly before and those directly after", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const first = await kit.stopped(A, gift(A));
          const second = await stoppedAgain(first);
          const third = await kit.follow(second);
          const finance = await staffList(await staff(db, A, "finance"));

          const links = {
            restart_of: null,
            restarted_as: [{ group_id: second.group, state: "stopped" }],
          };

          await expect(donorGift(first)).resolves.toMatchObject(links);
          expect(
            finance.find((row) => row.group_id === first.group),
          ).toMatchObject(links);
          await expect(donorGift(first, third.group)).resolves.toMatchObject({
            restart_of: { group_id: second.group },
          });
        }));

      it("reads by index for a donor with 50 stopped gifts, not whole tables", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const giver = await kit.newGiver(A);
          let last = await kit.stopped(A, gift(A), { giver });

          for (let n = 1; n < 50; n += 1) {
            last =
              n % 5 === 0
                ? await kit.stopped(A, gift(A), { giver })
                : await stoppedAgain(last);
          }

          await kit.rows(
            `with copied as (
               select n, gen_random_uuid() as grp, gen_random_uuid() as coh, gen_random_uuid() as leg
                 from generate_series(1,2500) n
             ), grp as (
               insert into public.recurring_groups
               select (jsonb_populate_record(g, jsonb_build_object('id',c.grp,'donor_id',null,'pred_group_id',null,
                       'created_at',g.created_at-interval '1 day','key_digest',encode(sha256(c.grp::text::bytea),'hex')))).*
                 from copied c, public.recurring_groups g where g.id=$1 returning id
             ), coh as (
               insert into public.recurring_cohorts
               select (jsonb_populate_record(h, jsonb_build_object('id',c.coh,'group_id',c.grp))).*
                 from copied c, public.recurring_cohorts h where h.group_id=$1 returning id
             ), leg as (
               insert into public.recurring_execution_legs
               select (jsonb_populate_record(l, jsonb_build_object('id',c.leg,'cohort_id',c.coh,'sub_id','sub_Copied'||c.n))).*
                 from copied c, public.recurring_execution_legs l
                 join public.recurring_cohorts h on h.id=l.cohort_id where h.group_id=$1 returning id
             )
             insert into public.recurring_provider_ops
             select (jsonb_populate_record(o, jsonb_build_object('id',gen_random_uuid(),'group_id',c.grp,'cohort_id',c.coh,
                     'idem_key','rec:'||c.grp||':create_subscription'))).*
               from copied c, public.recurring_provider_ops o
              where o.group_id=$1 and o.request_kind='create_subscription'`,
            [last.group],
          );
          await db.query(
            `analyze ${OF_EACH_GIFT.map((name) => `public.${name}`).join(",")}`,
          );

          const finance = await staff(db, A, "finance");

          const [row] = await kit.rows(
            "select donor_id from public.recurring_groups where id=$1",
            [last.group],
          );

          const donor = readText(readRow(row).donor_id);
          const scans: Plan[] = [];

          const collect = ({ message }: { message?: string }) => {
            if (message?.includes('"Query Text"')) {
              scans.push(...nodes(explainPlan(message)));
            }
          };

          await db.query(`LOAD 'auto_explain';
            SET LOCAL auto_explain.log_analyze=on; SET LOCAL auto_explain.log_timing=off;
            SET LOCAL auto_explain.log_nested_statements=on; SET LOCAL auto_explain.log_format='json';
            SET LOCAL client_min_messages='log'; SET LOCAL auto_explain.log_min_duration=0`);
          db.on("notice", collect);
          const listed = await kit.donorList(last);
          const forStaff = await staffList(finance, donor);
          const suggested = await kit.suggested(last);
          db.off("notice", collect);
          await role(db, null);
          await db.query(
            "SET LOCAL auto_explain.log_min_duration=-1; SET LOCAL client_min_messages='notice'",
          );

          expect(listed).toHaveLength(50);
          expect(forStaff).toHaveLength(50);
          expect(suggested.state).toBe("ready");

          const read = scans.filter((scan) =>
            OF_EACH_GIFT.includes(scan["Relation Name"] ?? ""),
          );

          expect(read.length).toBeGreaterThan(0);
          expect(
            read.flatMap((scan) =>
              scan["Node Type"] === "Seq Scan" ? [scan["Relation Name"]] : [],
            ),
          ).toEqual([]);
          expect(
            Math.max(...read.map((scan) => scan["Actual Rows"])),
          ).toBeLessThanOrEqual(100);
        }));
    });

    describe("the history", () => {
      it("shows the donor each gift from the other", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const old = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);

          await expect(donorGift(old)).resolves.toMatchObject({
            restart: "ready",
            restart_of: null,
            restarted_as: [],
          });

          const next = await kit.follow(old);

          await expect(donorGift(old)).resolves.toMatchObject({
            restarted_as: [
              {
                group_id: next.group,
                started_on: dayFrom(0),
                state: "running",
              },
            ],
          });
          await expect(donorGift(old, next.group)).resolves.toMatchObject({
            restart: "running",
            restart_of: { group_id: old.group, stopped_on: dayFrom(0) },
            restarted_as: [],
          });
        }));

      it("says when the new gift is not confirmed yet", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const old = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);
          const begun = outcomeOf(await kit.again(old));

          await expect(donorGift(old)).resolves.toMatchObject({
            restarted_as: [{ group_id: begun.group_id, state: "unconfirmed" }],
          });
        }));

      it("holds no ID of a destination in the donor's or the staff's list", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const old = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);
          await kit.follow(old);
          const finance = await staff(db, A, "finance");

          const staffRows = await asCaller(
            db,
            finance,
            "SELECT public.staff_recurring_commitments($1,NULL,NULL,50) AS r",
            [A.tenant],
          );

          const links = z.array(
            z.looseObject({ restarted_as: z.array(z.json()).optional() }),
          );

          for (const rows of [
            links.parse(await kit.donorList(old)),
            links.parse(readRow(staffRows.rows[0]).r),
          ]) {
            const shown = JSON.stringify(rows.map((row) => row.restarted_as));
            expect(shown).toContain('"state":"running"');
            expect(shown).not.toContain(A.fund);
          }
        }));

      it("shows staff the link only between gifts whose giver they may see", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const old = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);
          const next = await kit.follow(old, { anonymous: true });
          const finance = await staffList(await staff(db, A, "finance"));

          const others = await staffList(await staff(db, A, "development"));

          const of = (rows: typeof finance, group: string) =>
            requiredFixture(rows.find((row) => row.group_id === group));

          expect(of(finance, old.group).restarted_as).toMatchObject([
            { group_id: next.group, state: "running" },
          ]);
          expect(of(finance, next.group).restart_of).toMatchObject({
            group_id: old.group,
          });
          expect(of(others, old.group).donor_id).not.toBeNull();
          expect(of(others, old.group)).toMatchObject({
            restart_of: null,
            restarted_as: [],
          });
          expect(of(others, next.group)).toMatchObject({
            donor_id: null,
            restart_of: null,
            restarted_as: [],
          });
        }));

      it("gives the missionary two ordinary gifts and no link", () =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const recipient = await person(db, A, { link: true, worker: true });

          const login = await member(
            db,
            A.tenant,
            recipient.user,
            "missionary",
          );

          const old = await kit.stopped(A, [
            { missionary: requiredFixture(recipient.worker), cents: 2500 },
          ]);

          await kit.follow(old);

          const answer = await asCaller(
            db,
            login,
            "SELECT public.missionary_recurring_support($1,NULL,100) AS r",
            [A.tenant],
          );

          const rows = z
            .array(z.looseObject({ status: z.string() }))
            .parse(readRow(answer.rows[0]).r);

          expect(rows.map((row) => row.status).toSorted()).toEqual([
            "active",
            "cancelled",
          ]);
          expect(JSON.stringify(rows)).not.toMatch(/restart|group_id/);
        }));
    });

    describe("with two connections", () => {
      const other = new Client({ connectionString: ADMIN_URL });
      const beside = restartKit(other);

      beforeAll(async () => {
        await other.connect();
      });

      afterAll(() => other.end());

      async function committed<T>(work: () => Promise<T>) {
        await db.query("BEGIN");

        try {
          const result = await work();
          await db.query("COMMIT");

          return result;
        } catch (error) {
          await db.query("ROLLBACK");
          throw error;
        }
      }

      async function race<First, Second>(
        first: () => Promise<First>,
        second: () => Promise<Second>,
      ) {
        const waiter = await pidOf(other);
        await db.query("BEGIN");
        await other.query("BEGIN");

        try {
          const won = await first();
          await role(db, null);
          const pending = second();
          const waited = await blockedBy(db, waiter);
          await db.query("COMMIT");
          const followed = await pending;
          await other.query("COMMIT");

          return { won, waited, followed };
        } finally {
          await db.query("ROLLBACK");
          await other.query("ROLLBACK");
        }
      }

      const canceled = (gift: OldGift) =>
        ({
          result: "succeeded",
          providerObjectId: gift.sub,
          status: "canceled",
        }) as const;

      it("waits for a late stop and then starts, or is refused before it", async () => {
        const make = () =>
          committed(async () => {
            const { A } = await kit.world();
            const gift = await kit.started(A, [{ fund: A.fund, cents: 2500 }]);
            const op = await kit.askStop(gift);
            const claimed = await claim(db, op);

            return { gift, op, attempt: readInteger(claimed.attempt) };
          });

        const late = await make();

        const after = await race(
          () => report(db, late.op, late.attempt, canceled(late.gift)),
          () => beside.again(late.gift),
        );

        expect(after).toMatchObject({ waited: true, followed: { ok: true } });

        const early = await make();

        const before = await race(
          async () => {
            await db.query("SAVEPOINT refused");
            const answer = await kit.again(early.gift);

            return answer;
          },
          () => report(other, early.op, early.attempt, canceled(early.gift)),
        );

        expect(before.won).toMatchObject(NOT_READY);
        expect(before.followed).toMatchObject({ status: "linked" });
        await expect(
          committed(() => kit.group(early.gift.group)),
        ).resolves.toMatchObject({ status: "cancelled" });
      });

      it("gives two devices one gift, and asks on the second one", async () => {
        const old = await committed(async () => {
          const { A } = await kit.world();

          return await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);
        });

        const result = await race(
          () => kit.again(old),
          async () => {
            const refused = await beside.again(old);
            await other.query("ROLLBACK");

            return refused;
          },
        );

        expect(result.waited).toBe(true);
        expect(outcomeOf(result.won).outcome).toBe("created");
        expect(result.followed).toMatchObject(EXISTS);
        await expect(
          committed(() =>
            kit.rows(
              `select o.request_kind, o.status from public.recurring_provider_ops o
                 join public.recurring_groups g on g.id=o.group_id where g.pred_group_id=$1`,
              [old.group],
            ),
          ),
        ).resolves.toEqual([
          { request_kind: "create_subscription", status: "queued" },
        ]);
      });

      it("gives one gift when one device is at the first gift and the other at the one after it", async () => {
        const make = () =>
          committed(async () => {
            const { A } = await kit.world();
            const lines = [{ fund: A.fund, cents: 2500 }];
            const first = await kit.stopped(A, lines);
            const second = await kit.follow(first);
            await kit.stop(second);

            return { first, second };
          });

        for (const [won, late] of [
          ["first", "second"],
          ["second", "first"],
        ] as const) {
          const gifts = await make();

          const result = await race(
            () => kit.again(gifts[won]),
            async () => {
              const refused = await beside.again(gifts[late]);
              await other.query("ROLLBACK");

              return refused;
            },
          );

          expect(result.waited).toBe(true);
          expect(outcomeOf(result.won).outcome).toBe("created");
          expect(result.followed).toMatchObject(EXISTS);
        }
      });

      it("gives two tabs one gift", async () => {
        const old = await committed(async () => {
          const { A } = await kit.world();

          return await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);
        });

        const key = randomUUID();

        const result = await race(
          () => kit.again(old, { key }),
          () => beside.again(old, { key }),
        );

        expect(result.waited).toBe(true);
        expect(outcomeOf(result.won).outcome).toBe("created");
        expect(outcomeOf(result.followed)).toMatchObject({
          outcome: "replayed",
          group_id: outcomeOf(result.won).group_id,
        });
        await expect(
          committed(() => kit.followers(old.group)),
        ).resolves.toHaveLength(1);
      });

      it("sees the answer that is being recorded for the old gift's last operation", async () => {
        const make = () =>
          committed(async () => {
            const { A } = await kit.world();
            const gift = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);

            const id = await kit.operation(
              gift,
              "disable_invoice_auto_advance",
              "queued",
            );

            const claimed = await claim(db, id);

            return { gift, op: id, attempt: readInteger(claimed.attempt) };
          });

        const known = await make();

        const answered = await race(
          () =>
            report(db, known.op, known.attempt, {
              result: "succeeded",
              providerObjectId: known.gift.firstInvoice,
            }),
          () => beside.again(known.gift),
        );

        expect(answered).toMatchObject({
          waited: true,
          followed: { ok: true },
        });

        const unknown = await make();

        const lost = await race(
          () =>
            report(db, unknown.op, unknown.attempt, {
              result: "unknown",
              errorCode: "stripe_unconfirmed",
            }),
          () => beside.again(unknown.gift),
        );

        expect(lost).toMatchObject({ waited: true, followed: NOT_READY });
      });

      it.each([
        [
          "succeeded",
          {
            result: "succeeded",
            status: "active",
          },
        ],
        [
          "has no answer",
          { result: "unknown", errorCode: "stripe_unconfirmed" },
        ],
      ] as const)(
        "starts beside a change of the old gift that %s at that moment, and the old one stays stopped",
        async (_name, answer) => {
          const { gift, op, attempt } = await committed(async () => {
            const { A } = await kit.world();
            const old = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);

            const id = await kit.operation(old, "set_payment_method", "queued");

            await kit.rows(
              "update public.recurring_provider_ops set req_params=req_params||jsonb_build_object('pm_id','pm_1','setup_intent_id','seti_1') where id=$1",
              [id],
            );

            const claimed = await claim(db, id);

            return { gift: old, op: id, attempt: readInteger(claimed.attempt) };
          });

          const result = await race(
            () =>
              report(
                db,
                op,
                attempt,
                answer.result === "succeeded"
                  ? { ...answer, providerObjectId: gift.sub }
                  : answer,
              ),
            () => beside.again(gift),
          );

          expect(result).toMatchObject({
            waited: true,
            followed: { ok: true },
          });
          await expect(
            committed(() => kit.group(gift.group)),
          ).resolves.toMatchObject({ status: "cancelled" });
        },
      );

      it("waits for the gift before it takes the cohort, as every recurring command does", async () => {
        const old = await committed(async () => {
          const { A } = await kit.world();

          return await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);
        });

        const waiter = await pidOf(other);
        await db.query("BEGIN");
        await other.query("BEGIN");

        try {
          await db.query(
            "SELECT FROM public.recurring_groups WHERE id=$1 FOR NO KEY UPDATE",
            [old.group],
          );
          const pending = beside.again(old);
          await expect(blockedBy(db, waiter)).resolves.toBe(true);
          await expect(
            db.query(
              "SELECT FROM public.recurring_cohorts WHERE group_id=$1 FOR NO KEY UPDATE NOWAIT",
              [old.group],
            ),
          ).resolves.toMatchObject({ rowCount: 1 });
          await db.query("COMMIT");
          await expect(pending).resolves.toMatchObject({ ok: true });
          await other.query("COMMIT");
        } finally {
          await db.query("ROLLBACK");
          await other.query("ROLLBACK");
        }
      });

      it("counts a gift that got its first payment meanwhile", async () => {
        const { old, next } = await committed(async () => {
          const { A } = await kit.world();
          const gift = await kit.stopped(A, [{ fund: A.fund, cents: 2500 }]);

          return {
            old: gift,
            next: await kit.signUp(A, [{ fund: A.fund, cents: 2500 }], {
              giver: gift.giver,
              restart: { groupId: gift.group, known: [] },
            }),
          };
        });

        await committed(() => kit.paid(next, { start: 1_800_000_000 + DAY }));
        await expect(committed(() => kit.again(old))).resolves.toMatchObject(
          EXISTS,
        );
      });
    });
  },
);
