import { transactionBody } from "../shared/migration-sql";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { DONOR_MOVE_DEPENDENTS } from "../issue-1133/field-files";
import { CORE_DONOR_NAME } from "../issue-2671/n5-2-signed-in-checkout-harness";
import {
  readCommand,
  readInteger,
  readRow,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  BEGIN_SQL,
  IN_MIGRATE_JOB,
  SIGNED_IN_SQL,
  asCaller,
  beginArgs,
  endClean,
  inTx,
  launch,
  outcomeOf,
  pay,
  requiredFixture,
  role,
  said,
  signedInRequest,
  twoSessions,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  HELD,
  answerHold,
  donorView,
  pauseOp,
  resumeOp,
  revisionOf,
} from "../issue-2685/al813-pause-harness";
import { skip, skippableGift } from "../issue-2685/al813-skip-harness";
import { WORKER_NAME, idOf, newGiftKit } from "./new-gift-harness";
import type { Target, World } from "./new-gift-harness";

const MIGRATION = "20270357360300_al694_new_gift_targets.sql";

const LATER_MIGRATIONS = [
  "20270357364300_al813_restart_monthly_gift.sql",
  "20270357366573_al3338_quarantined_recurring_pause.sql",
  "20270357366720_al2671_donor_account_names.sql",
  "20270357366721_al2671_donor_account_links.sql",
  "20270357366783_al705_fee_choice.sql",
  "20270357366784_al695_missionary_words.sql",
  "20270357366799_al2671_donor_logins.sql",
  "20270357366800_al2671_donor_login_release.sql",
  "20270357366801_al2671_donor_account_move.sql",
  "20270357366802_al2671_validate_donor_moves.sql",
  ...DONOR_MOVE_DEPENDENTS,
  "20270357366961_al812_monthly_line_controls.sql",
];

const databaseRefusal = z.object({
  code: z.string(),
  message: z.string(),
  detail: z.string().optional(),
  hint: z.string().optional(),
});

const uuidText = z.templateLiteral([
  z.string(),
  "-",
  z.string(),
  "-",
  z.string(),
  "-",
  z.string(),
  "-",
  z.string(),
]);

const STEPS = [
  "guest_way",
  "config",
  "limit",
  "check",
  "begin",
  "checked_begin",
] as const;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("a worker marked do not publish (AL-694)", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const kit = newGiftKit(db);

  beforeAll(() => db.connect());

  afterAll(() => endClean(db));

  const partyOf = async (missionary: string) =>
    readText(
      readRow(
        (
          await kit.rows(
            "select party_id from public.missionaries where id=$1",
            [missionary],
          )
        )[0],
      ).party_id,
    );

  const mark = async (w: World, missionary: string) =>
    outcomeOf(
      await asCaller(
        db,
        w.admin,
        `select public.restrict_worker_publication(p_tenant_id => $1, p_party_id => $2,
           p_security_level => null, p_public_alias => null, p_do_not_publish => true,
           p_reason => 'Family asked for it') as r`,
        [w.A.tenant, await partyOf(missionary)],
      ),
    );

  const targetsOf = async (w: World) => {
    const worker = await kit.workerOf(w.A);

    const fund = await kit.fundOf(w.A, {
      kind: "missionary",
      missionary: worker.missionary,
    });

    return { worker, fund, missionary: worker.missionary };
  };

  const refusalOf = async (sql: string, params: unknown[]) => {
    await role(db, null);
    await db.query("select set_config('app.current_tenant_id','',true)");
    await role(db, "service_role");
    await db.query("savepoint refusal");

    try {
      await db.query(sql, params);

      return "accepted";
    } catch (error) {
      return databaseRefusal.parse(error);
    } finally {
      await db.query("rollback to savepoint refusal");
      await role(db, null);
    }
  };

  const everyRefusal = async (w: World, target: Target) => {
    const lines = [{ ...target, amount: 2500 }];
    const second = [{ fund: w.A.fund, amount: 2500 }, ...lines];
    const contact = { email: w.giver.email };
    const guest = { host: w.hosts.site, contact };
    const [id] = Object.values(target);

    const signedIn = (step: string) =>
      refusalOf(
        "fund" in target ? SIGNED_IN_SQL.fund : SIGNED_IN_SQL.missionary,
        [
          id,
          step,
          JSON.stringify(
            signedInRequest(
              {
                host: CORE_DONOR_NAME,
                key: "one key",
                lines,
                actor: kit.actorOf(w),
                contact,
              },
              { targets: [idOf(target)], repeat_check: "clear" },
            ),
          ),
        ],
      );

    const steps = [];

    for (const step of STEPS) {
      steps.push(await signedIn(step));
    }

    return {
      guest: await refusalOf(
        BEGIN_SQL,
        beginArgs({ ...guest, key: "one key", lines }),
      ),
      second: await refusalOf(
        BEGIN_SQL,
        beginArgs({ ...guest, key: "one key", lines: second }),
      ),
      steps,
      monthly: await kit.monthlyGift(w, [target], "guest"),
      signedInMonthly: await kit.monthlyGift(w, [target], "signed in"),
      page: await kit.config(w, [target]),
    };
  };

  const everythingSaved = async (tenant: string) =>
    readRow(
      (
        await kit.rows(
          `select (select count(*)::int from public.donations where tenant_id=$1) as donations,
                  (select count(*)::int from public.donation_intake_requests where tenant_id=$1) as keys,
                  (select count(*)::int from public.donation_saga_outbox where tenant_id=$1) as operations,
                  (select count(*)::int from public.recurring_groups where tenant_id=$1) as monthly,
                  (select count(*)::int from public.recurring_provider_ops where tenant_id=$1) as monthly_operations,
                  (select count(*)::int from public.audit_logs where tenant_id=$1) as audit`,
          [tenant],
        )
      )[0],
    );

  it("gets the very refusal of a target that does not exist, and nothing is saved or queued for Stripe", () =>
    inTx(db, async () => {
      const w = await kit.world();
      const { worker, fund, missionary } = await targetsOf(w);

      const strangers = {
        worker: await everyRefusal(w, { missionary: randomUUID() }),
        fund: await everyRefusal(w, { fund: randomUUID() }),
      };

      await mark(w, missionary);
      const before = await everythingSaved(w.A.tenant);
      const refused = await everyRefusal(w, worker);
      expect(refused).toEqual(strangers.worker);
      await expect(everyRefusal(w, fund)).resolves.toEqual(strangers.fund);
      expect(refused.guest).toEqual({
        code: "22023",
        message: "target_not_found",
        detail: "Line 1 names no active fund or worker of the organization.",
      });
      expect(refused.steps).toHaveLength(STEPS.length);
      expect(JSON.stringify(refused)).not.toMatch(
        new RegExp(`${WORKER_NAME}|Field partner|publish`, "i"),
      );
      await expect(everythingSaved(w.A.tenant)).resolves.toEqual(before);
    }));

  it("answers as a stranger in a suspended organization too, where an open worker is told it is inactive", () =>
    inTx(db, async () => {
      const w = await kit.world();
      const { worker, missionary } = await targetsOf(w);
      const open = await kit.workerOf(w.A);
      const stranger = { missionary: randomUUID() };
      await mark(w, missionary);
      await kit.rows(
        "update public.tenants set status='suspended' where id=$1",
        [w.A.tenant],
      );

      const { steps } = await everyRefusal(w, stranger);
      const hidden = await everyRefusal(w, worker);
      expect(hidden.steps).toEqual(steps);
      await expect(kit.step(w, [open], "limit")).resolves.toMatchObject({
        message: "organization_inactive",
      });
    }));

  it("takes gifts again once staff lift the mark", () =>
    inTx(db, async () => {
      const w = await kit.world();
      const { worker, missionary } = await targetsOf(w);
      await mark(w, missionary);
      await expect(kit.guestGift(w, [worker])).resolves.toMatchObject({
        ok: false,
      });
      outcomeOf(
        await asCaller(
          db,
          w.admin,
          `select public.lift_worker_restriction(p_tenant_id => $1, p_party_id => $2,
             p_security_level => null, p_clear_do_not_publish => true, p_reason => 'Family agreed') as r`,
          [w.A.tenant, await partyOf(missionary)],
        ),
      );
      await expect(kit.guestGift(w, [worker])).resolves.toMatchObject({
        ok: true,
      });
    }));

  describe.each(["worker", "fund"] as const)(
    "a one-time gift begun before the mark, to the %s",
    (kind) => {
      const WAYS = ["guest", "signed in"] as const;

      it.each(WAYS)("%s: is resumed, paid, posted and receipted", (way) =>
        inTx(db, async () => {
          const w = await kit.world();
          const { missionary, ...targets } = await targetsOf(w);
          const target = targets[kind];
          const key = randomUUID();

          const give = (step: string) =>
            way === "guest"
              ? kit.guestGift(w, [target], key, w.giver.email)
              : kit.step(w, [target], step, key);

          const begun = readCommand(
            requiredFixture((await give("checked_begin")).rows[0]),
          );

          await mark(w, missionary);
          const again = await give("begin");
          expect(again.ok, again.message).toBe(true);
          expect(readCommand(again.rows[0])).toMatchObject({
            outcome: "replayed",
            donation_id: begun.donation_id,
            gift_state: "open",
          });

          const donation = readText(begun.donation_id);

          const paid = await pay(db, {
            side: w.A,
            donationId: uuidText.parse(donation),
            amount: 2500,
            lines: [{ ...target, amount: 2500 }],
            contact: null,
          });

          expect(paid.outcome).toMatchObject({ outcome: "applied" });
          const posted = await kit.post(w.A, w.admin, donation);
          await expect(
            kit.rows(
              "select fund_id, missionary_id, amount::int from public.posted_gift_lines where posted_gift_id=$1",
              [posted],
            ),
          ).resolves.toEqual([
            {
              fund_id: null,
              missionary_id: null,
              ...idOf(target),
              amount: 2500,
            },
          ]);
          await expect(kit.receipts(readText(posted))).resolves.toHaveLength(1);
        }),
      );

      it("signed in: opens its page again, without the name, and passes every step", () =>
        inTx(db, async () => {
          const w = await kit.world();
          const { missionary, ...targets } = await targetsOf(w);
          const target = targets[kind];
          const key = randomUUID();
          outcomeOf(await kit.step(w, [target], "checked_begin", key));
          await mark(w, missionary);

          for (const step of ["limit", "check", "checked_begin"]) {
            const answer = await kit.step(w, [target], step, key);
            expect(answer.ok, `${step} ${answer.message}`).toBe(true);
          }

          const page = outcomeOf(await kit.step(w, [target], "config", key));
          expect(page).toMatchObject({
            connected_account_id: w.A.account,
            verified_held_key: key,
            fund_terms: [],
          });
          expect(JSON.stringify(page)).not.toContain(WORKER_NAME);
        }));

      it("another key, another login or another worker begins no new gift", () =>
        inTx(db, async () => {
          const w = await kit.world();
          const { missionary, ...targets } = await targetsOf(w);
          const target = targets[kind];
          const key = randomUUID();
          const begun = await kit.step(w, [target], "checked_begin", key);
          expect(begun.ok, begun.message).toBe(true);
          await mark(w, missionary);

          const other = { ...w, giver: await kit.newGiver(w.A) };
          const colleague = await kit.workerOf(w.A, { hidden: true });

          for (const attempt of [
            () => kit.step(w, [target], "limit"),
            () => kit.step(other, [target], "limit", key),
            () => kit.step(w, [colleague], "limit", key),
          ]) {
            await expect(attempt()).resolves.toMatchObject({
              ok: false,
              message: "target_not_found",
            });
          }
        }));
    },
  );

  describe("a monthly gift", () => {
    it.each(["guest", "signed in"] as const)(
      "%s: begun before the mark, is resumed with its key and no other",
      (way) =>
        inTx(db, async () => {
          const w = await kit.world();
          const { worker, missionary } = await targetsOf(w);
          const key = randomUUID();

          const begun = outcomeOf(await kit.monthlyGift(w, [worker], way, key));

          await mark(w, missionary);

          expect(
            outcomeOf(await kit.monthlyGift(w, [worker], way, key)),
          ).toMatchObject({ outcome: "replayed", group_id: begun.group_id });

          await expect(
            kit.monthlyGift(w, [worker], way),
          ).resolves.toMatchObject({ message: "target_not_found" });
        }),
    );

    it.each([
      [
        "a worker marked since",
        async (w: World) => {
          const { worker, missionary } = await targetsOf(w);

          return { target: worker, close: () => mark(w, missionary) };
        },
      ],
      [
        "a fund hidden since",
        async (w: World) => {
          const target = await kit.fundOf(w.A);

          return {
            target,
            close: () =>
              kit.rows(
                "update public.funds set public_visibility='hidden' where id=$1",
                Object.values(target),
              ),
          };
        },
      ],
    ])(
      "signed in: opens the page again for its own login only, to %s",
      (_since, targetOf) =>
        inTx(db, async () => {
          const w = await kit.world();
          const other = { ...w, giver: await kit.newGiver(w.A) };
          const { target, close } = await targetOf(w);
          const key = randomUUID();
          outcomeOf(await kit.monthlyGift(w, [target], "signed in", key));
          await close();
          await expect(kit.configStep(w, [target], key)).resolves.toBe("yes");
          await expect(kit.configStep(w, [target])).resolves.toBe("unknown");
          await expect(kit.configStep(other, [target], key)).resolves.toBe(
            "unknown",
          );

          const colleague = await kit.workerOf(w.A, { hidden: true });

          for (const refused of [
            () => kit.step(other, [target], "limit", key),
            () => kit.step(w, [colleague], "limit", key),
            () => kit.step(w, [target], "checked_begin", key),
          ]) {
            await expect(refused()).resolves.toMatchObject({
              message: "target_not_found",
            });
          }
        }),
    );

    it("that runs goes on: renewals post, and the amount changes", () =>
      inTx(db, async () => {
        const w = await kit.world();
        const { missionary } = await targetsOf(w);
        const gift = await kit.signUp(w.A, [{ missionary, cents: 2500 }]);
        await kit.post(w.A, w.admin, await kit.paid(gift));
        await mark(w, missionary);
        await kit.post(w.A, w.admin, await kit.paid(gift));
        const start = await kit.changeAmount(gift, 0, 4000);
        const renewed = await kit.paid(gift, { start });
        await kit.post(w.A, w.admin, renewed);

        const amounts = await kit.rows(
          `select l.amount::int as cents from public.posted_gift_lines l
             join public.posted_gifts g on g.id=l.posted_gift_id
            where l.missionary_id=$1 order by l.amount`,
          [missionary],
        );

        expect(amounts.map((row) => readInteger(row.cents))).toEqual([
          2500, 2500, 4000,
        ]);
      }));

    it("that runs can be skipped, paused, resumed and moved to another card", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await kit.rows(
          `update public.parties set do_not_publish=true where id in (
             select m.party_id from public.missionaries m
               join public.recurring_lines l on l.missionary_id=m.id where l.group_id=$1)`,
          [gift.group],
        );

        const setup = outcomeOf(
          await asCaller(
            db,
            gift.donor,
            "select public.prepare_recurring_pm_setup($1,$2,$3) as r",
            [gift.side.tenant, gift.group, await revisionOf(db, gift)],
          ),
        );

        outcomeOf(
          await asCaller(
            db,
            gift.donor,
            "select public.attach_recurring_setup($1,$2,$3) as r",
            [gift.side.tenant, readText(setup.setup_id), "seti_al694"],
          ),
        );
        await kit.undone(async () => {
          const card = { brand: "visa", last4: "4242", exp_month: 5 };
          await expect(
            asCaller(
              db,
              gift.donor,
              "select public.set_recurring_pm($1,$2,$3,$4,$5,$6,$7) as r",
              [
                gift.side.tenant,
                gift.group,
                readText(setup.setup_id),
                "pm_al694",
                JSON.stringify({
                  ...card,
                  exp_year: 2031,
                  setup_intent_id: "seti_al694",
                }),
                await revisionOf(db, gift),
                randomUUID(),
              ],
            ),
          ).resolves.toMatchObject({ ok: true });
        });
        await kit.undone(async () => {
          await expect(skip(db, gift)).resolves.toMatchObject({ ok: true });
        });
        await answerHold(db, gift, await pauseOp(db, gift), HELD);
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "paused" },
        });
        await answerHold(db, gift, await resumeOp(db, gift), null);
        await expect(donorView(db, gift)).resolves.toMatchObject({
          status: "active",
          pause: null,
        });
      }));
  });

  it("does not stop staff from putting a gift that has arrived on the worker", () =>
    inTx(db, async () => {
      const w = await kit.world();
      const { fund, missionary } = await targetsOf(w);

      const begun = readCommand(
        requiredFixture(
          (
            await kit.guestGift(
              w,
              [{ fund: w.A.fund }],
              undefined,
              w.giver.email,
            )
          ).rows[0],
        ),
      );

      const donation = readText(begun.donation_id);
      await mark(w, missionary);
      await pay(db, {
        side: w.A,
        donationId: uuidText.parse(donation),
        amount: 2500,
        lines: [{ fund: w.A.fund, amount: 2500 }],
        contact: null,
      });
      await expect(
        kit.moveTo(w.admin, donation, readText(Object.values(fund)[0])),
      ).resolves.toBeUndefined();
    }));

  it("refuses a gift that was priced before the mark, takes one begun while it is being set, and waits for no one", () =>
    twoSessions(db, ADMIN_URL, async (marking, giving, fx, hosts) => {
      const target = await kit.workerOf(fx.A);
      const party = await partyOf(target.missionary);

      const contact = {
        email: `${randomUUID()}@example.test`,
        first_name: "Gail",
        last_name: "Guest",
      };

      const give = async (key: string) => {
        await giving.query("begin");
        await giving.query("set local role service_role");
        await giving.query("set local lock_timeout='2s'");

        const answer = await launch(
          giving,
          BEGIN_SQL,
          beginArgs({
            host: hosts.site,
            key,
            lines: [{ ...target, amount: 2500 }],
            contact,
          }),
        );

        await giving.query(answer.ok ? "commit" : "rollback");

        return answer;
      };

      const priced = async () => {
        const { rows } = await giving.query(
          "select * from public.checkout_giving_config($1,$2::jsonb,'website',null)",
          [hosts.site, JSON.stringify([idOf(target)])],
        );

        return rows.length;
      };

      await expect(priced()).resolves.toBe(1);
      await marking.query("begin");
      await marking.query(
        "update public.parties set do_not_publish=true where id=$1",
        [party],
      );

      const begun = await give("while the mark is set");
      expect(said(begun)).toBe("committed");
      await marking.query("commit");
      await expect(priced()).resolves.toBe(0);
      expect(said(await give("after the mark"))).toBe("22023 target_not_found");
      expect(said(await give("while the mark is set"))).toBe("committed");

      const donation = readText(
        readCommand(requiredFixture(begun.ok ? begun.rows[0] : null))
          .donation_id,
      );

      await db.query("begin");

      const paid = await pay(db, {
        side: fx.A,
        donationId: uuidText.parse(donation),
        amount: 2500,
        lines: [{ ...target, amount: 2500 }],
        contact: null,
      });

      await db.query("commit");
      expect(paid.outcome).toMatchObject({ outcome: "applied" });
    }));

  it("goes back to the commands of before, and forward again", () =>
    inTx(db, async () => {
      const w = await kit.world();
      const { worker, missionary } = await targetsOf(w);
      await mark(w, missionary);

      const functions = () =>
        kit.rows(
          `select p.oid::regprocedure::text as name, md5(pg_get_functiondef(p.oid)) || ' ' || coalesce(p.proacl::text,'') as body
             from pg_proc p join pg_namespace n on n.oid=p.pronamespace
            where n.nspname in ('private','tenant_guard','public') and p.prokind='f' order by 1`,
        );

      const replay = async (file: string) => {
        await role(db, null);
        await db.query(transactionBody(file));
        await db.query("set local search_path to default");
      };

      await role(db, null);
      const all = await functions();

      for (const later of LATER_MIGRATIONS.toReversed()) {
        await replay(`rollback_${later}`);
      }

      const after = await functions();
      await replay(`rollback_${MIGRATION}`);

      const before = new Map(
        (await functions()).map((row) => [row.name, row.body]),
      );

      expect(
        after
          .filter((row) => before.get(row.name) !== row.body)
          .map((row) => readText(row.name).split("(")[0]),
      ).toEqual([
        "list_public_organization_funds",
        "private.giving_config_for",
        "private.new_gift_target",
        "tenant_guard.begin_line_gift",
        "tenant_guard.begin_recurring_gift",
        "tenant_guard.check_signed_in_repeat_gift",
        "tenant_guard.signed_in_gift",
        "web_studio_organization_giving_fund",
      ]);
      await expect(
        kit.undone(() => kit.guestGift(w, [worker])),
      ).resolves.toMatchObject({ ok: true });
      await replay(MIGRATION);
      await expect(functions()).resolves.toEqual(after);

      for (const later of LATER_MIGRATIONS) {
        await replay(later);
      }

      await expect(functions()).resolves.toEqual(all);
      await expect(kit.guestGift(w, [worker])).resolves.toMatchObject({
        ok: false,
      });
    }));
});
