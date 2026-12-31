import type { JsonObject } from "@asym/database/types";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";
import type { Stage } from "./donor-giving-posting-harness";
import {
  readCommand,
  readInteger,
  readRow,
  readRows,
  readText,
} from "./postgres-result";
import { beforeOnlinePaymentLimit } from "./gift-payment-migration";
import { ledgerKit } from "./void-order-line-names-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  claim,
  feeFund,
  inTx,
  replica,
  report,
  staff,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";

const MIGRATION = "20270313030000_al695_one_split_rule.sql";

const LATER_MIGRATION = "20270357366756_al2671_donor_consequence_preview.sql";

const PREVIEW = "select public.preview_posted_gift_split($1,$2,$3,$4) r";

const COMMAND =
  "select public.apply_posted_gift_item($1,$2,$3,$4,$5,'Reviewed change',true) r";

const migrationText = (file: string) =>
  readFileSync(`supabase/migrations/${file}`, "utf-8");

const transactionBody = (file: string) => {
  const sql = migrationText(file);

  return sql.slice(
    sql.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    sql.lastIndexOf("\nCOMMIT;"),
  );
};

const REPLACED = [
  {
    signature: "private.historic_designated_balances(uuid,uuid,uuid[])",
    source: "20270178010000_al2681_effective_view_and_fee_readers.sql",
    opening:
      "\nCREATE FUNCTION private.historic_designated_balances(p_tenant uuid,p_gift uuid,p_excluded_entries uuid[])",
    quote: "$$",
  },
  {
    signature: "private.refund_allocations(uuid,uuid,bigint,jsonb)",
    source: "20270120010000_wp8c2_staff_actions.sql",
    opening: "\nCREATE OR REPLACE FUNCTION private.refund_allocations(",
    quote: "$function$",
  },
  {
    signature:
      "private.write_posted_correction(tenant_guard.command_context,uuid,integer,uuid,text,jsonb,text)",
    source: "20270268052000_al695_void_order_line_names.sql",
    opening: "\nCREATE OR REPLACE FUNCTION private.write_posted_correction(",
    quote: "$function$",
  },
];

const writtenBody = ({ source, opening, quote }: (typeof REPLACED)[number]) => {
  const sql = migrationText(source);
  const start = sql.indexOf(quote, sql.indexOf(opening)) + quote.length;

  return sql.slice(start, sql.indexOf(quote, start));
};

type Action = "refund" | "amount_correction";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "posted ledger: one split rule and its preview (AL-695)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = ledgerKit(db);
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const posted = async (amounts: number[], fee = 0) => {
      const world = await kit.world();
      await kit.directCorrections(world.admin);
      await kit.rows(
        "insert into private.staff_refund_activation(tenant_id) values($1)",
        [world.A.tenant],
      );

      const stage = await kit.stage(world.A, world.admin, {
        lines: [
          ...amounts.map((amount) => ({ amount })),
          ...(fee > 0
            ? [{ amount: fee, fund: await feeFund(db, world.A), fee: true }]
            : []),
        ],
      });

      const { posted_gift_id: gift } = await kit.approve(stage);

      return { ...world, stage, gift };
    };

    const preview = async (
      who: Staff,
      gift: string,
      action: Action,
      cents: number,
      revision?: number,
    ) =>
      await asCaller(db, who, PREVIEW, [
        gift,
        revision ?? (await kit.revision(who.tenant, gift)),
        action,
        cents,
      ]);

    const command = async (
      who: Staff,
      gift: string,
      action: Action,
      cents: number,
      revision?: number,
      lines?: Record<string, number>,
    ) => {
      const proposal: JsonObject = { amountCents: cents };

      if (lines !== undefined) {
        proposal.lines = lines;
      }

      return await asCaller(db, who, COMMAND, [
        gift,
        randomUUID(),
        action,
        proposal,
        revision ?? (await kit.revision(who.tenant, gift)),
      ]);
    };

    const linesOf = (answer: Awaited<ReturnType<typeof preview>>) => {
      expect(answer.ok, answer.message).toBe(true);
      const { lines } = readCommand(answer.rows[0]);

      if (!Array.isArray(lines)) {
        throw new TypeError("Expected the lines of a preview");
      }

      return readRows(lines).map((line) => ({
        id: readText(line.id),
        number: readInteger(line.number),
        current: readInteger(line.currentCents),
        available: readInteger(line.availableCents),
        change: readInteger(line.changeCents),
      }));
    };

    const highestEntry = async (gift: string) =>
      readInteger(
        readRow(
          (
            await kit.rows(
              "select coalesce(max(entry_number),0)::int as last from public.posted_gift_entries where posted_gift_id=$1",
              [gift],
            )
          )[0],
        ).last,
      );

    const entriesAfter = async (gift: string, last: number) =>
      await kit.rows(
        `select l.line_number::int number, e.amount_delta_cents::int change
           from public.posted_gift_entries e
           join public.posted_gift_lines l on (l.tenant_id,l.id)=(e.tenant_id,e.posted_gift_line_id)
          where e.posted_gift_id=$1 and e.entry_number>$2 order by l.line_number`,
        [gift, last],
      );

    const finishRefund = async (
      stage: Stage,
      done: Awaited<ReturnType<typeof command>>,
      cents: number,
      currency = "usd",
    ) => {
      expect(done.ok, done.message).toBe(true);
      const operation = readText(readCommand(done.rows[0]).id);
      const lease = await claim(db, operation, 900);
      const id = `re_${randomUUID().replaceAll("-", "")}`;
      await expect(
        report(db, operation, Number(lease.attempt), {
          result: "succeeded",
          provider_object_id: id,
        }),
      ).resolves.toMatchObject({ outcome: "linked" });

      const { reduced } = await kit.event(
        stage,
        "refund",
        "succeeded",
        cents,
        id,
        currency,
      );

      expect(reduced).toMatchObject({ outcome: "applied" });
    };

    const expectPreviewThenPost = async (
      gift: { admin: Staff; gift: string; stage: Stage; A: Side },
      action: Action,
      cents: number,
      currency = "usd",
    ) => {
      const lines = linesOf(
        await preview(gift.admin, gift.gift, action, cents),
      );

      expect(lines.map((line) => line.current)).toEqual(
        await kit.refundable(gift.A, gift.gift),
      );

      const last = await highestEntry(gift.gift);
      const done = await command(gift.admin, gift.gift, action, cents);
      expect(done.ok, done.message).toBe(true);

      if (action === "refund") {
        await finishRefund(gift.stage, done, cents, currency);
      }

      await expect(entriesAfter(gift.gift, last)).resolves.toEqual(
        lines
          .filter((line) => line.change !== 0)
          .map(({ number, change }) => ({ number, change })),
      );
      await expect(kit.refundable(gift.A, gift.gift)).resolves.toEqual(
        lines.map((line) => line.current + line.change),
      );

      return lines.map((line) => line.change);
    };

    it.each([
      ["one line", 500, [7], [500]],
      ["one cent, equal weights", 1, [1, 1, 1], [1, 0, 0]],
      ["one cent, uneven weights", 1, [4000, 6000], [0, 1]],
      ["5 cents over 1, 2, 2, 2", 5, [1, 2, 2, 2], [1, 2, 1, 1]],
      ["equal remainders, larger weight first", 2, [1, 3], [0, 2]],
      ["equal weights, lower line first", 10, [3, 3, 3], [4, 3, 3]],
      ["a line at zero", 7, [0, 3, 0], [0, 7, 0]],
      ["nothing to share", 0, [5, 4], [0, 0]],
      [
        "the largest amount a gift can have",
        999_999_999_999_999,
        [999_999_999_999_998, 1],
        [999_999_999_999_998, 1],
      ],
    ])("shares %s", async (_name, total, weights, shares) => {
      expect(
        (
          await db.query(
            "select private.split_by_weight($1,$2::bigint[])::text[] as shares",
            [total, weights],
          )
        ).rows,
      ).toEqual([{ shares: shares.map(String) }]);
    });

    it("gives the shares of the earlier text in 6,000 generated cases, and shares every cent", () =>
      inTx(db, async () => {
        await kit.rows("select setseed(0.695)");
        await kit.rows(`
          create temp table cases on commit drop as
          select c.id, c.total, array(
            select case c.id % 5
                     when 0 then 1000
                     when 1 then floor(random()*4)::bigint
                     when 2 then 1+floor(random()*9)::bigint
                     when 3 then 1+floor(random()*999999)::bigint
                     else 1+floor(random()*99999999999999)::bigint
                   end + (n=1 and c.id % 5=1)::int
              from generate_series(1, 1 + c.id % 7) n where c.id > 0) as weights
          from (select id, case id % 4 when 0 then 1 when 1 then floor(random()*20)::bigint
                       when 2 then floor(random()*1000000)::bigint else floor(random()*999999999999999)::bigint end as total
                  from generate_series(1, 6000) id) c`);

        const [checked] = await kit.rows(`
          with earlier as (
            select s.id, array_agg((s.base+(s.rank<=s.total-s.given)::int)::bigint order by s.n) as shares
            from (
              select x.*, row_number() over (partition by id order by remainder desc, w desc, n) as rank,
                     sum(base) over (partition by id) as given
              from (
                select c.id, c.total, a.n, a.w,
                       div(c.total::numeric*a.w, sum(a.w) over (partition by c.id)) as base,
                       mod(c.total::numeric*a.w, sum(a.w) over (partition by c.id)) as remainder
                from cases c cross join lateral unnest(c.weights) with ordinality a(w,n)
              ) x
            ) s group by s.id
          ), now as (
            select c.id, c.total, private.split_by_weight(c.total, c.weights) as shares from cases c
          )
          select count(*)::int as cases,
                 count(*) filter (where n.shares is distinct from e.shares)::int as different,
                 count(*) filter (where n.total<>(select sum(v) from unnest(n.shares) v))::int as unbalanced,
                 count(distinct n.shares)::int > 2000 as varied
            from now n join earlier e using (id)`);

        expect(checked).toEqual({
          cases: 6000,
          different: 0,
          unbalanced: 0,
          varied: true,
        });
      }));

    it("reads and shares the same cents as the earlier functions on generated gifts, corrects them alike, and applies again after its rollback", () =>
      inTx(db, async () => {
        const world = await posted([6000, 3900], 100);
        await allowOlderEntriesWithoutLine(db);
        await kit.rows(
          "alter table public.posted_gift_entries drop constraint posted_gift_entries_number_required",
        );
        await kit.rows("select setseed(0.695)");
        await kit.rows(
          "create temp table made(gift uuid, id int) on commit drop",
        );
        await kit.rows(
          "insert into made select gen_random_uuid(), n from generate_series(1,1500) n",
        );
        await replica(
          db,
          `insert into public.posted_gifts
             (id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,
              fee_cover_amount_cents,currency,gift_date,recorded_outside_asym,import_batch_id,
              receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
           select m.gift,$1,m.gift::text,'import',$2,$3,100000000,0,'usd','2026-03-04',true,gen_random_uuid(),
              'recorded_outside_asym','recorded_outside_asym','import' from made m`,
          [world.A.tenant, world.stage.giver.id, world.A.entity],
        );
        await replica(
          db,
          `insert into public.posted_gift_lines
             (tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount,is_fee_cover)
           select $1,m.gift,$2,'usd',n,$3,
              case m.id % 3 when 0 then 100 when 1 then 1+floor(random()*9) else 1+floor(random()*50000) end,false
             from made m cross join lateral generate_series(1,1+m.id % 5) n`,
          [world.A.tenant, world.A.entity, world.A.fund],
        );
        await replica(
          db,
          `insert into public.posted_gift_entries
             (tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,
              amount_delta_cents,source_key,created_at)
           select $1,m.gift,case when random()<0.4 then
                (select l.id from public.posted_gift_lines l where l.posted_gift_id=m.gift and l.line_number=1) end,
              $2,'usd','correction_delta',
              (case when random()<0.7 then -1 else 1 end)*(1+floor(random()*case m.id % 3 when 2 then 9000 else 6 end)),
              'made/'||k,now()-interval '1 day'+k*interval '1 minute'
             from made m cross join lateral generate_series(1,m.id % 6) k`,
          [world.A.tenant, world.A.entity],
        );

        for (const table of [
          "posted_gifts",
          "posted_gift_lines",
          "posted_gift_entries",
        ]) {
          await kit.rows(`analyze public.${table}`);
        }

        const figures = async () => {
          await kit.rows("select set_config('app.current_tenant_id',$1,true)", [
            world.A.tenant,
          ]);

          const [balances] = await kit.rows(
            `select count(*)::int as lines, md5(string_agg(b.line_id::text||':'||b.cents,',' order by b.line_id)) as digest
               from made m cross join lateral private.historic_designated_balances($1,m.gift) b`,
            [world.A.tenant],
          );

          const [shares] = await kit.rows(
            `select count(distinct (m.gift,x.amount))::int as refunds,
                    md5(string_agg(m.gift::text||x.amount||a.line_id||':'||a.cents,',' order by m.gift,x.amount,a.line_id)) as digest
               from made m
               cross join lateral (select sum(b.cents)::bigint as whole from private.unreserved_refund_lines(m.gift) b) t
               cross join lateral (select distinct greatest(1,ceil(t.whole*p))::bigint as amount
                 from unnest(array[0,0.1,0.37,0.5,0.93,1]) p) x
               cross join lateral private.refund_allocations($1,m.gift,x.amount,null) a
              where m.id<=50 and t.whole>0`,
            [world.A.tenant],
          );

          const corrections = [];

          for (const cents of [101, 4777, 9999, 10_001, 123_457]) {
            await kit.rows("savepoint corrected");
            await kit.correct(world.admin, world.gift, "amount_correction", {
              amountCents: cents,
            });
            corrections.push(await kit.entries(world.gift));
            await kit.rows("rollback to savepoint corrected");
          }

          return { balances, shares, corrections };
        };

        const definitions = async () =>
          await Promise.all(
            REPLACED.map(async ({ signature }) => {
              const [row] = await kit.rows(
                `select prosrc as body, pg_get_functiondef(oid) as definition, proacl::text as grants,
                        proowner::regrole::text as owner
                   from pg_proc where oid=$1::regprocedure`,
                [signature],
              );

              return readRow(row);
            }),
          );

        const latest = await definitions();
        await beforeOnlinePaymentLimit(db, async () => {
          await db.query(transactionBody(`rollback_${LATER_MIGRATION}`));

          const now = await figures();
          const forward = await definitions();
          expect(readRow(now.balances).lines).toBe(4500);
          expect(readInteger(readRow(now.shares).refunds)).toBeGreaterThan(200);
          expect(now.corrections).toHaveLength(5);

          await db.query(transactionBody(`rollback_${MIGRATION}`));
          const back = await definitions();
          expect(back.map((row) => row.body)).toEqual(
            REPLACED.map(writtenBody),
          );
          expect(back.map(({ grants, owner }) => ({ grants, owner }))).toEqual(
            forward.map(({ grants, owner }) => ({ grants, owner })),
          );
          await expect(
            kit.rows(
              `select proname from pg_proc where proname in
               ('split_by_weight','designated_split','amount_correction_split','preview_posted_gift_split')`,
            ),
          ).resolves.toEqual([]);
          await expect(figures()).resolves.toEqual(now);

          await db.query(transactionBody(MIGRATION));
          await expect(definitions()).resolves.toEqual(forward);
          await expect(figures()).resolves.toEqual(now);

          await db.query(transactionBody(LATER_MIGRATION));
          await expect(figures()).resolves.toEqual(now);
        });
        await expect(definitions()).resolves.toEqual(latest);
      }));

    it.each([
      ["one cent", [6000, 3900], 100, 1, [-1, 0, 0]],
      ["uneven weights", [1, 2, 2, 2], 0, 5, [-1, -2, -1, -1]],
      ["the whole gift", [6000, 3900], 100, 10_000, [-6000, -3900, -100]],
    ])(
      "previews the refund that the command posts: %s",
      (_name, amounts, fee, cents, changes) =>
        inTx(db, async () => {
          await expect(
            expectPreviewThenPost(await posted(amounts, fee), "refund", cents),
          ).resolves.toEqual(changes);
        }),
    );

    it.each([
      ["uneven weights", [1, 2, 2, 2], 0, 5, [0, 0, -1, -1]],
      ["beside a covered fee", [6000, 3900], 100, 5050, [-3000, -1950, 0]],
      ["the amount it has", [6000, 3900], 100, 10_000, [0, 0, 0]],
    ])(
      "previews the correction that the command posts: %s",
      (_name, amounts, fee, cents, changes) =>
        inTx(db, async () => {
          await expect(
            expectPreviewThenPost(
              await posted(amounts, fee),
              "amount_correction",
              cents,
            ),
          ).resolves.toEqual(changes);
        }),
    );

    it("previews what is posted in a currency with no minor unit", () =>
      inTx(db, async () => {
        const gift = await posted([1, 2, 2, 2]);
        await kit.rows("set constraints all immediate");
        await kit.rows(
          "alter table public.legal_entities drop constraint legal_entities_currency_check",
        );

        for (const table of [
          "posted_gifts",
          "posted_gift_lines",
          "gift_receipt_facts",
        ]) {
          await kit.rows(
            `alter table public.${table} disable trigger ${table}_no_mutate`,
          );
        }

        for (const table of [
          "legal_entities",
          "funds",
          "donations",
          "staged_gifts",
          "posted_gifts",
          "posted_gift_lines",
          "gift_receipt_facts",
        ]) {
          await replica(
            db,
            `update public.${table} set currency='jpy' where tenant_id=$1`,
            [gift.A.tenant],
          );
        }

        const answer = await preview(gift.admin, gift.gift, "refund", 1);
        expect(readCommand(answer.rows[0]).currency).toBe("jpy");
        await expect(
          expectPreviewThenPost(gift, "refund", 5, "jpy"),
        ).resolves.toEqual([-1, -2, -1, -1]);
        await expectSameRefusal(
          gift.admin,
          gift.gift,
          "amount_correction",
          3,
          "P2671",
        );
        await expect(
          expectPreviewThenPost(gift, "amount_correction", 1, "jpy"),
        ).resolves.toEqual([0, 0, 0, -1]);
        await expect(
          expectPreviewThenPost(gift, "amount_correction", 2, "jpy"),
        ).resolves.toEqual([0, 0, 1, 0]);
      }));

    it("previews what is posted after an earlier refund, correction and lost dispute", () =>
      inTx(db, async () => {
        const gift = await posted([6001, 3898], 101);
        await expectPreviewThenPost(gift, "refund", 1003);
        await expectPreviewThenPost(gift, "amount_correction", 8887);
        expect(
          (await kit.event(gift.stage, "dispute", "lost", 777)).reduced,
        ).toMatchObject({ outcome: "applied" });
        await expectPreviewThenPost(gift, "refund", 333);
        await expectPreviewThenPost(gift, "amount_correction", 7001);
        await expectPreviewThenPost(gift, "refund", 1);
      }));

    it("previews what is posted when every line that is not fee cover stands at zero", () =>
      inTx(db, async () => {
        const gift = await posted([6000, 3900], 100);

        await expectPreviewThenPost(gift, "amount_correction", 5000);

        const [first, second] = linesOf(
          await preview(gift.admin, gift.gift, "refund", 4900),
        );

        await finishRefund(
          gift.stage,
          await command(gift.admin, gift.gift, "refund", 4900, undefined, {
            [readText(first?.id)]: 2970,
            [readText(second?.id)]: 1930,
          }),
          4900,
        );
        await expect(kit.refundable(gift.A, gift.gift)).resolves.toEqual([
          0, 0, 100,
        ]);
        await expect(
          expectPreviewThenPost(gift, "amount_correction", 5000),
        ).resolves.toEqual([2970, 1930, 0]);
      }));

    it("numbers the entries of a correction in line order", () =>
      inTx(db, async () => {
        const gift = await posted([2000, 2003, 1001, 4999]);

        const done = await command(
          gift.admin,
          gift.gift,
          "amount_correction",
          7777,
        );

        expect(done.ok, done.message).toBe(true);
        await expect(kit.numbered(gift.gift)).resolves.toEqual(
          [-445, -446, -223, -1112].map((cents, index) => ({
            number: index + 1,
            kind: "correction_delta",
            line: index + 1,
            cents,
          })),
        );
      }));

    it("shows the money held for a refund on its way, and a refund sent with the previewed shares posts them or is refused", () =>
      inTx(db, async () => {
        const { admin, gift, stage } = await posted([6000, 3900], 100);

        const previewed = async (cents: number) =>
          linesOf(await preview(admin, gift, "refund", cents));

        const shares = (lines: Awaited<ReturnType<typeof previewed>>) =>
          Object.fromEntries(
            lines.flatMap((line) =>
              line.change === 0 ? [] : [[line.id, -line.change]],
            ),
          );

        const small = await previewed(500);
        const large = await previewed(5000);
        expect(small.map((line) => line.available)).toEqual([6000, 3900, 100]);
        expect(small.map((line) => line.change)).toEqual([-300, -195, -5]);
        const revision = await kit.revision(admin.tenant, gift);

        const held = await command(admin, gift, "refund", 5000, revision, {
          [readText(small[0]?.id)]: 5000,
        });

        expect(held.ok, held.message).toBe(true);
        await expect(kit.revision(admin.tenant, gift)).resolves.toBe(revision);
        const later = await previewed(500);
        expect(later.map((line) => line.current)).toEqual([6000, 3900, 100]);
        expect(later.map((line) => line.available)).toEqual([1000, 3900, 100]);
        expect(later.map((line) => line.change)).toEqual([-100, -390, -10]);

        await expect(
          command(admin, gift, "refund", 5000, revision, shares(large)),
        ).resolves.toMatchObject({ ok: false, code: "22023" });

        await finishRefund(
          stage,
          await command(admin, gift, "refund", 500, revision, shares(small)),
          500,
        );
        await expect(entriesAfter(gift, 0)).resolves.toEqual([
          { number: 1, change: -300 },
          { number: 2, change: -195 },
          { number: 3, change: -5 },
        ]);
      }));

    const expectSameRefusal = async (
      who: Staff,
      gift: string,
      action: Action,
      cents: number,
      code: string,
      revision?: number,
    ) => {
      const refused = await command(who, gift, action, cents, revision);
      expect(refused).toMatchObject({ ok: false, code });
      await expect(
        preview(who, gift, action, cents, revision),
      ).resolves.toMatchObject({
        ok: false,
        code,
        message: refused.message,
      });
    };

    it("counts the covered fee in the original payment, even after lowering the total", () =>
      inTx(db, async () => {
        const g = await posted([6000, 3900], 100);
        await expectPreviewThenPost(g, "amount_correction", 7000);
        await expectSameRefusal(
          g.admin,
          g.gift,
          "amount_correction",
          10_001,
          "P2671",
        );
        await expectPreviewThenPost(g, "amount_correction", 10_000);
        expect(
          (await kit.refundable(g.A, g.gift)).reduce(
            (sum, value) => sum + value,
            0,
          ),
        ).toBe(10_000);
      }));

    it.each([
      ["needs_response", 9000, 0],
      ["won", 9000, 0],
      ["lost", 8500, 500],
    ] as const)(
      "counts confirmed refunds and the %s dispute only if lost",
      (status, maximum, lost) =>
        inTx(db, async () => {
          const g = await posted([10_000]);
          await expectPreviewThenPost(g, "refund", 1000);
          await expectPreviewThenPost(g, "amount_correction", 7000);
          expect(
            (await kit.event(g.stage, "dispute", status, 500)).reduced,
          ).toMatchObject({ outcome: "applied" });

          const answer = await asCaller(
            db,
            g.admin,
            "select public.read_contribution_change_approvals($1,false) r",
            [g.gift],
          );

          expect(readCommand(answer.rows[0]).onlinePayment).toEqual({
            paidCents: 10_000,
            refundedCents: 1000,
            lostCents: lost,
            maximumCents: maximum,
            currency: "usd",
          });
          await expectSameRefusal(
            g.admin,
            g.gift,
            "amount_correction",
            maximum + 1,
            "P2671",
          );
          await expectPreviewThenPost(g, "amount_correction", maximum);
        }),
    );

    it.each(["lost", "won"] as const)(
      "limits a request without telling a mobilizer whether a dispute was %s",
      (status) =>
        inTx(db, async () => {
          const { A, stage, gift } = await posted([10_000]);
          const requester = await staff(db, A, "mobilizer");
          const finance = await staff(db, A, "finance");
          const lost = status === "lost" ? 3000 : 0;
          const maximumCents = 10_000 - lost;
          expect(
            (await kit.event(stage, "dispute", status, 3000)).reduced,
          ).toMatchObject({ outcome: "applied" });

          for (const who of [requester, finance]) {
            const expected = {
              currency: "usd",
              paidCents: 10_000,
              refundedCents: who === finance ? 0 : null,
              lostCents: who === finance ? lost : null,
              maximumCents,
            };

            const answer = await asCaller(
              db,
              who,
              "select public.read_contribution_change_approvals($1,false) r",
              [gift],
            );

            expect(answer.ok, answer.message).toBe(true);
            expect(readCommand(answer.rows[0]).onlinePayment).toEqual(expected);

            const tooMuch = await preview(
              who,
              gift,
              "amount_correction",
              maximumCents + 1,
            );

            expect(tooMuch).toMatchObject({ ok: false, code: "P2671" });
            expect(JSON.parse(readText(tooMuch.detail))).toEqual(expected);
          }
        }),
    );

    it.each(["donation", "confirmed refund", "pending refund"] as const)(
      "counts a return recorded only as a %s when it went through",
      (source) =>
        inTx(db, async () => {
          const g = await posted([10_000]);
          await expectPreviewThenPost(g, "amount_correction", 9000);
          const pending = source === "pending refund";

          async function providerRefund() {
            const { reduced } = await kit.event(
              g.stage,
              "refund",
              pending ? "pending" : "succeeded",
              500,
            );

            expect(reduced).toMatchObject({ outcome: "applied" });
          }

          if (source === "donation") {
            await kit.rows(
              "update public.donations set refund_amount=500 where id=$1",
              [g.stage.donation],
            );
          } else {
            await providerRefund();

            if (!pending) {
              await kit.rows(
                "update public.donations set refund_amount=0 where id=$1",
                [g.stage.donation],
              );
            }
          }

          const maximum = pending ? 10_000 : 9500;
          await expectSameRefusal(
            g.admin,
            g.gift,
            "amount_correction",
            maximum + 1,
            "P2671",
          );
          await expectPreviewThenPost(g, "amount_correction", maximum);
        }),
    );

    it("can raise a gift entered outside Asym above its first amount", () =>
      inTx(db, async () => {
        const { A, admin } = await kit.world();
        await kit.directCorrections(admin);
        const gift = await kit.importedGift(A, [6000, 4000]);
        expect(
          linesOf(
            await preview(admin, gift.id, "amount_correction", 10_001),
          ).map((line) => line.change),
        ).toEqual([1, 0]);
        const last = await highestEntry(gift.id);
        await kit.correct(admin, gift.id, "amount_correction", {
          amountCents: 10_001,
        });
        await expect(entriesAfter(gift.id, last)).resolves.toEqual([
          { number: 1, change: 1 },
        ]);
      }));

    it("refuses as the command does: an old revision, another organization's gift, a missing capability and more than is left", () =>
      inTx(db, async () => {
        const { A, admin, adminB, gift } = await posted([6000, 3900], 100);
        const fundraiser = await staff(db, A, "development");

        for (const action of ["refund", "amount_correction"] as const) {
          await expectSameRefusal(admin, gift, action, 500, "40001", 7);
          await expectSameRefusal(adminB, gift, action, 500, "P0002", 0);
        }

        await expectSameRefusal(fundraiser, gift, "refund", 500, "42501", 0);
        await kit.rows(
          "update authz.memberships set revoked_at=now() where user_id=$1",
          [fundraiser.user],
        );
        await expectSameRefusal(
          fundraiser,
          gift,
          "amount_correction",
          500,
          "42501",
          0,
        );
        await expectSameRefusal(admin, gift, "refund", 10_001, "22023");
        await expectSameRefusal(admin, gift, "amount_correction", 100, "22023");
        await expect(kit.refundable(A, gift)).resolves.toEqual([
          6000, 3900, 100,
        ]);
      }));

    it("refuses as the command does: a refund that is still on its way, an open dispute, a voided gift, an imported gift and refunds that are not turned on", () =>
      inTx(db, async () => {
        const { A, admin, gift, stage } = await posted([6000, 3900], 100);

        await kit.rows("savepoint untouched");
        const held = await command(admin, gift, "refund", 400);
        expect(held.ok, held.message).toBe(true);
        await expectSameRefusal(admin, gift, "refund", 9601, "22023");
        await expectSameRefusal(admin, gift, "amount_correction", 900, "55000");
        await kit.rows("rollback to savepoint untouched");

        await kit.event(stage, "dispute", "needs_response", 500);
        await expectSameRefusal(admin, gift, "refund", 400, "55000");
        await expectSameRefusal(admin, gift, "amount_correction", 200, "22023");
        await kit.rows("rollback to savepoint untouched");

        await kit.rows(
          "delete from private.staff_refund_activation where tenant_id=$1",
          [A.tenant],
        );
        await expectSameRefusal(admin, gift, "refund", 400, "55000");

        const imported = await kit.importedGift(A, [700, 300]);
        await kit.rows(
          "insert into private.staff_refund_activation(tenant_id) values($1)",
          [A.tenant],
        );
        await expectSameRefusal(admin, imported.id, "refund", 400, "P0002");
        await kit.correct(admin, imported.id, "imported_void", {});
        await expectSameRefusal(
          admin,
          imported.id,
          "amount_correction",
          400,
          "55000",
        );
      }));

    it("previews a correction for staff who may only ask for one, and refuses an action or an amount it does not know", () =>
      inTx(db, async () => {
        const { A, admin, gift } = await posted([6000, 4000]);
        const fundraiser = await staff(db, A, "development");

        const answer = await preview(
          fundraiser,
          gift,
          "amount_correction",
          5000,
        );

        expect(linesOf(answer).map((line) => line.change)).toEqual([
          -3000, -2000,
        ]);

        for (const [action, cents] of [
          ["imported_void", 500],
          ["refund", 0],
          ["amount_correction", null],
          ["amount_correction", 1_000_000_000_000_000],
        ]) {
          await expect(
            asCaller(db, admin, PREVIEW, [gift, 0, action, cents]),
          ).resolves.toMatchObject({ ok: false, code: "22023" });
        }
      }));

    it("writes nothing", () =>
      inTx(db, async () => {
        const { admin, gift } = await posted([6000, 3900], 100);

        const revision = await kit.revision(admin.tenant, gift);

        const written = async () =>
          new Map(
            (
              await kit.rows(
                `select relid::regclass::text as name, (n_tup_ins+n_tup_upd+n_tup_del)::int as writes
                   from pg_stat_xact_all_tables where n_tup_ins+n_tup_upd+n_tup_del>0`,
              )
            ).map((row) => [readText(row.name), readInteger(row.writes)]),
          );

        const writtenBy = async (sql: string, params: unknown[]) => {
          const before = await written();
          const answer = await asCaller(db, admin, sql, params);
          expect(answer.ok, answer.message).toBe(true);

          return [...(await written())]
            .flatMap(([name, writes]) => {
              const added = writes - (before.get(name) ?? 0);

              return added === 0 ? [] : [`${name}: ${added}`];
            })
            .toSorted();
        };

        expect((await written()).get("posted_gifts")).toBeGreaterThan(0);
        const signingIn = await writtenBy("select 1", []);

        for (const action of ["refund", "amount_correction"]) {
          await expect(
            writtenBy(PREVIEW, [gift, revision, action, 500]),
          ).resolves.toEqual(signingIn);
        }
      }));

    it("is open to signed-in callers alone", async () => {
      const { rows } = await db.query(
        `select p.oid::regprocedure::text as name,
                array(select r from unnest(array['anon','authenticated','service_role','tenant_guard']) r
                       where has_function_privilege(r,p.oid,'execute')) as callers
           from pg_proc p where p.proname in
             ('split_by_weight','designated_split','amount_correction_split','preview_posted_gift_split') order by 1`,
      );

      expect(rows).toEqual([
        {
          name: "preview_posted_gift_split(uuid,integer,text,bigint)",
          callers: ["authenticated"],
        },
        {
          name: "private.amount_correction_split(uuid,uuid,bigint)",
          callers: ["tenant_guard"],
        },
        {
          name: "private.designated_split(uuid,uuid,bigint)",
          callers: [],
        },
        {
          name: "private.split_by_weight(bigint,bigint[])",
          callers: ["tenant_guard"],
        },
        {
          name: "tenant_guard.preview_posted_gift_split(uuid,uuid,integer,text,bigint)",
          callers: ["authenticated", "tenant_guard"],
        },
      ]);
    });
  },
);
