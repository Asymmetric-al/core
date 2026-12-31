import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { addFund } from "../issue-1055/fund-mapping-harness";
import {
  allowOldEntries,
  append,
  onAccount,
  onControl,
  postSuccessor,
} from "../issue-1140/occurrences-harness";
import { readRow, readRowId, readText } from "../issue-2681/postgres-result";
import { ledgerKit } from "../issue-2681/void-order-line-names-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claim,
  claimEvent,
  feeFund,
  inTx,
  outcomeOf,
  role,
  storeEvent,
} from "../issue-2681/wp8a-rest2a-harness";
import { liveBalanceKit } from "./live-balance-harness";
import { assignmentFor, source } from "./support-sources-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1144 live support from Giving", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  const {
    expectExactEntries,
    figures,
    firstLine,
    flush,
    history,
    kinds,
    kit,
    retry,
    setup,
    start,
    work,
  } = liveBalanceKit(db);

  beforeAll(async () => {
    await db.connect();
  });

  afterAll(async () => {
    await db.end();
  });

  it("classifies every entry kind Giving can write", async () => {
    const { rows } = await db.query<{ rule: string }>(
      `SELECT pg_get_constraintdef(oid) AS rule FROM pg_constraint
        WHERE conrelid='public.posted_gift_entries'::regclass AND conname='posted_gift_entries_kind_check'`,
    );

    expect(rows[0]?.rule.match(/'[a-z_]+'/gu)?.toSorted()).toEqual([
      "'correction_delta'",
      "'dispute_reinstatement'",
      "'dispute_reversal'",
      "'refund_reinstatement'",
      "'refund_reversal'",
      "'void'",
      "'write_off'",
    ]);
  });

  it("leaves every entity unstarted, with neither a balance nor pending work", () =>
    inTx(db, async () => {
      const { A, post } = await setup();
      const { gift } = await post();
      await expect(figures(A.tenant)).resolves.toEqual([]);
      await expect(kinds(gift)).resolves.toEqual([]);
      await expect(work(gift)).resolves.toEqual([]);
    }));

  it("leaves nothing waiting on Giving's tables until the entity starts", () =>
    inTx(db, async () => {
      const { A, admin } = await setup();

      const tables = [
        "posted_gifts",
        "posted_gift_lines",
        "posted_gift_entries",
        "posted_gift_successors",
      ];

      const corrected = async () => {
        const stage = await kit.stage(A, admin, {
          lines: [{ amount: 1000, fund: A.fund }],
        });

        const gift = (await kit.approve(stage)).posted_gift_id;
        await kit.correct(admin, gift, "amount_correction", {
          amountCents: 800,
        });
        await role(db, null);
        await db.query(
          "SET CONSTRAINTS posted_gifts_lines_balance, posted_gift_lines_balance IMMEDIATE",
        );
        await db.query(
          "SET CONSTRAINTS posted_gifts_lines_balance, posted_gift_lines_balance DEFERRED",
        );

        return gift;
      };

      const altered = async () => {
        const codes = [];

        for (const table of tables) {
          const { code } = await attempt(
            db,
            `ALTER TABLE public.${table} ALTER COLUMN tenant_id SET NOT NULL`,
          );

          codes.push(code);
        }

        return codes;
      };

      const before = await corrected();
      await expect(altered()).resolves.toEqual(tables.map(() => undefined));

      await start();
      const gift = await corrected();
      await expect(altered()).resolves.toEqual(tables.map(() => "55006"));
      await flush();
      await expect(altered()).resolves.toEqual(tables.map(() => undefined));
      await expect(kinds(gift)).resolves.toEqual(["gift", "gift_correction"]);
      await expect(kinds(before)).resolves.toEqual([]);
      await expect(work(before)).resolves.toEqual([]);
    }));

  it("excludes a test payment outside a shared or disposable environment", () =>
    inTx(db, async () => {
      const { A, admin } = await setup();

      await start();
      const stage = await kit.stage(A, admin, { lines: [{ amount: 500 }] });
      const gift = (await kit.approve(stage)).posted_gift_id;

      await role(db, null);
      await db.query("UPDATE platform.environment SET kind='production'");
      await flush();
      await expect(kinds(gift)).resolves.toEqual([]);
      await expect(work(gift)).resolves.toEqual([]);
    }));

  it("keeps the original, excludes fee cover, splits a refund, moves both sides at once and restores a won dispute", () =>
    inTx(db, async () => {
      const { A, admin, x, y, missionary, link } = await setup();
      await start();

      const staged = await kit.stage(A, admin, {
        lines: [
          { amount: 10_000, missionary },
          { amount: 5000, fund: A.fund },
          { amount: 465, fee: true, fund: await feeFund(db, A) },
        ],
      });

      const gift = (await kit.approve(staged)).posted_gift_id;

      const check = async (one: number, two: number) => {
        await flush();
        await expect(work(gift)).resolves.toEqual([]);

        const drift = await db.query(
          `WITH expected AS (
             SELECT t.line_id, t.account_id, l.effective_amount_cents AS amount
               FROM private.field_account_gift_targets($1,$2) t
               JOIN private.posted_gift_current_lines l ON l.tenant_id=$1 AND l.posted_gift_id=$2
                AND l.posted_gift_line_id=t.line_id
           ), credited AS (
             SELECT posted_gift_line_id AS line_id, field_account_id AS account_id, sum(amount_minor) AS amount
               FROM private.field_account_entries
              WHERE tenant_id=$1 AND posted_gift_id=$2 AND side='account'
              GROUP BY posted_gift_line_id,field_account_id
           )
           SELECT * FROM expected e FULL JOIN credited c USING (line_id, account_id)
            WHERE coalesce(e.amount,0)<>coalesce(c.amount,0)`,
          [A.tenant, gift],
        );

        expect(drift.rows).toEqual([]);
        await expect(figures(A.tenant)).resolves.toEqual(
          expect.arrayContaining([
            { support_assignment_id: x, cents: String(one), pending: 0 },
            { support_assignment_id: y, cents: String(two), pending: 0 },
          ]),
        );
      };

      await check(10_000, 5000);
      await kit.event(staged, "refund", "succeeded", 3000);
      await check(8060, 4030);

      const split = await db.query(
        `SELECT e.amount_delta_cents::int AS cents
           FROM public.posted_gift_entries e JOIN public.posted_gift_lines l ON l.id=e.posted_gift_line_id
          WHERE e.posted_gift_id=$1 ORDER BY l.line_number`,
        [gift],
      );

      expect(split.rows).toEqual([
        { cents: -1940 },
        { cents: -970 },
        { cents: -90 },
      ]);

      const lineId = await firstLine(gift);

      await kit.correct(admin, gift, "fund_correction", {
        lineId,
        fundId: A.fund,
      });
      await check(0, 12_090);
      await link(y, source("missionary", missionary, 1));
      await link(x, source("fund", A.fund, 1));
      const dispute = await kit.event(staged, "dispute", "lost", 12_465);
      await check(0, 0);
      await kit.event(staged, "dispute", "won", 12_465, dispute.id);
      await check(0, 12_090);
      await expect(kinds(gift)).resolves.toEqual([
        "gift",
        "gift_reversal",
        "gift_moved",
        "gift_reversal",
        "gift_reinstated",
      ]);
    }));

  it("takes from each account only the part of a dispute that falls on the gift, and gives back the same", () =>
    inTx(db, async () => {
      const { A, admin, x, y, missionary } = await setup();
      await start();

      const staged = await kit.stage(A, admin, {
        lines: [
          { amount: 10_000, missionary },
          { amount: 5000, fund: A.fund },
        ],
      });

      const gift = (await kit.approve(staged)).posted_gift_id;

      const holds = async (one: number, two: number) => {
        await flush();
        await expectExactEntries(gift);
        await expect(work(gift)).resolves.toEqual([]);
        await expect(figures(A.tenant)).resolves.toEqual(
          expect.arrayContaining([
            { support_assignment_id: x, cents: String(one), pending: 0 },
            { support_assignment_id: y, cents: String(two), pending: 0 },
          ]),
        );
      };

      await kit.event(staged, "refund", "succeeded", 3000);
      await holds(8000, 4000);

      const dispute = await kit.event(
        staged,
        "dispute",
        "needs_response",
        15_000,
      );

      await holds(8000, 4000);
      await kit.event(staged, "dispute", "lost", 15_000, dispute.id);
      await holds(0, 0);
      await kit.event(staged, "dispute", "won", 15_000, dispute.id);
      await holds(8000, 4000);

      const known = [
        "gift",
        "gift_reversal",
        "gift_reversal",
        "gift_reinstated",
      ];

      await expect(kinds(gift)).resolves.toEqual(known);

      await kit.event(staged, "refund", "succeeded", 12_000);
      await holds(0, 0);
      await kit.event(staged, "dispute", "lost", 15_000);
      await holds(0, 0);
      await expect(kinds(gift)).resolves.toEqual([...known, "gift_reversal"]);

      const { rows } = await db.query(
        "SELECT amount_cents::int AS amount, gift_cents::int AS gift FROM public.gift_disputes WHERE tenant_id=$1 AND status='lost'",
        [A.tenant],
      );

      expect(rows).toEqual([{ amount: 15_000, gift: 0 }]);
    }));

  it("recovers a refused dispute loss before its win even when the balance is unchanged", () =>
    inTx(db, async () => {
      const { A, post, y } = await setup();
      await start();
      await db.query(
        "ALTER TABLE private.field_account_occurrences ADD CONSTRAINT refuse_loss CHECK(kind <> 'gift_reversal') NOT VALID",
      );
      const { gift, staged } = await post();
      const dispute = await kit.event(staged, "dispute", "lost", 10_000);
      await flush();
      await expect(work(gift)).resolves.toEqual([
        { reason: "error", last_error_code: "23514" },
      ]);
      await db.query(
        "ALTER TABLE private.field_account_occurrences DROP CONSTRAINT refuse_loss",
      );
      await kit.event(staged, "dispute", "won", 10_000, dispute.id);
      await flush();
      await retry(gift);
      await retry(gift);
      await expect(history(gift)).resolves.toEqual([
        { kind: "gift", cents: 10_000, facts: 1 },
        { kind: "gift_reversal", cents: -10_000, facts: 1 },
        { kind: "gift_reinstated", cents: 10_000, facts: 1 },
      ]);
      await expectExactEntries(gift);
      await expect(work(gift)).resolves.toEqual([]);
      await expect(figures(A.tenant)).resolves.toContainEqual({
        support_assignment_id: y,
        cents: "10000",
        pending: 0,
      });
    }));

  it("recovers a fee-inclusive refund, both sides of a move and a later loss as separate events", () =>
    inTx(db, async () => {
      const { A, admin, missionary } = await setup();
      await start();
      await db.query(
        "ALTER TABLE private.field_account_occurrences ADD CONSTRAINT refuse_adjustment CHECK(kind='gift') NOT VALID",
      );

      const staged = await kit.stage(A, admin, {
        lines: [
          { amount: 10_000, missionary },
          { amount: 5000, fund: A.fund },
          { amount: 465, fee: true, fund: await feeFund(db, A) },
        ],
      });

      const gift = (await kit.approve(staged)).posted_gift_id;
      await flush();
      await kit.event(staged, "refund", "succeeded", 3000);
      await flush();
      await kit.correct(admin, gift, "fund_correction", {
        lineId: await firstLine(gift),
        fundId: A.fund,
      });
      await flush();
      await kit.event(staged, "dispute", "lost", 12_465);
      await flush();
      await expect(work(gift)).resolves.toEqual([
        { reason: "error", last_error_code: "23514" },
      ]);
      await db.query(
        "ALTER TABLE private.field_account_occurrences DROP CONSTRAINT refuse_adjustment",
      );
      await retry(gift);
      await retry(gift);
      await expect(history(gift)).resolves.toEqual([
        { kind: "gift", cents: 5000, facts: 2 },
        { kind: "gift", cents: 10_000, facts: 2 },
        { kind: "gift_reversal", cents: -1940, facts: 2 },
        { kind: "gift_reversal", cents: -970, facts: 2 },
        { kind: "gift_moved", cents: -8060, facts: 3 },
        { kind: "gift_moved", cents: 8060, facts: 3 },
        { kind: "gift_reversal", cents: -8060, facts: 2 },
        { kind: "gift_reversal", cents: -4030, facts: 2 },
      ]);
      await expectExactEntries(gift);
      await expect(work(gift)).resolves.toEqual([]);
    }));

  it("saves the gift and receipt when the append fails, then recovers gross and refund once each", () =>
    inTx(db, async () => {
      const { A, post, y } = await setup();
      await start();
      await db.query(
        "ALTER TABLE private.field_account_occurrences ADD CONSTRAINT forced_failure CHECK(false) NOT VALID",
      );
      const { gift, staged } = await post();
      await kit.event(staged, "refund", "succeeded", 10_000);
      await flush();
      await expect(work(gift)).resolves.toEqual([
        { reason: "error", last_error_code: "23514" },
      ]);
      expect(
        (
          await db.query(
            "SELECT 1 FROM public.gift_receipt_facts WHERE posted_gift_id=$1",
            [gift],
          )
        ).rowCount,
      ).toBeGreaterThan(0);
      await expect(figures(A.tenant)).resolves.toContainEqual({
        support_assignment_id: y,
        cents: "0",
        pending: 1,
      });
      await db.query(
        "ALTER TABLE private.field_account_occurrences DROP CONSTRAINT forced_failure",
      );
      await retry(gift);
      await retry(gift);
      await expect(kinds(gift)).resolves.toEqual(["gift", "gift_reversal"]);
      await expect(work(gift)).resolves.toEqual([]);
      await expect(figures(A.tenant)).resolves.toContainEqual({
        support_assignment_id: y,
        cents: "0",
        pending: 0,
      });
    }));

  it("leaves support unchanged when Giving refunds only the fee line", () =>
    inTx(db, async () => {
      const { A, admin, y } = await setup();
      await start();

      const staged = await kit.stage(A, admin, {
        lines: [
          { amount: 10_000, fund: A.fund },
          { amount: 300, fee: true, fund: await feeFund(db, A) },
        ],
      });

      const gift = (await kit.approve(staged)).posted_gift_id;
      await flush();

      const fee = await db.query(
        "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id=$1 AND is_fee_cover",
        [gift],
      );

      const feeId = readRowId(fee.rows[0]);
      await db.query(
        "INSERT INTO private.staff_refund_activation(tenant_id) VALUES($1)",
        [A.tenant],
      );

      const requested = await asCaller(
        db,
        admin,
        "SELECT public.request_gift_refund($1,300,$2,$3,$4,true) r",
        [
          gift,
          JSON.stringify({ [feeId]: 300 }),
          randomUUID(),
          "Return just the fee",
        ],
      );

      const operation = readRowId(outcomeOf(requested));
      await expect(claim(db, operation, 900)).resolves.toMatchObject({
        outcome: "claimed",
      });

      const event = await storeEvent(db, A, {
        type: "refund.updated",
        payload: (base) => ({
          ...base,
          data: {
            object: {
              object: "refund",
              id: `re_${randomUUID().replaceAll("-", "")}`,
              status: "succeeded",
              amount: 300,
              currency: "usd",
              livemode: false,
              payment_intent: staged.pi,
              metadata: {
                asym_operation: operation,
                asym_intake: staged.donation,
              },
            },
          },
        }),
      });

      const held = await claimEvent(db, event.id);
      await kit.machine("SELECT public.defer_payment_event($1,$2) r", [
        event.id,
        held.attempt,
      ]);

      const job = await kit.machine(
        "SELECT public.claim_deferred_refund($1) r",
        [event.id],
      );

      await kit.machine("SELECT public.reduce_deferred_refund($1,$2) r", [
        event.id,
        job.attempt,
      ]);
      await flush();

      const refund = await db.query(
        "SELECT posted_gift_line_id, amount_delta_cents FROM public.posted_gift_entries WHERE posted_gift_id=$1",
        [gift],
      );

      expect(refund.rows).toEqual([
        { posted_gift_line_id: feeId, amount_delta_cents: "-300" },
      ]);
      await expectExactEntries(gift);
      await expect(work(gift)).resolves.toEqual([]);
      await expect(history(gift)).resolves.toEqual([
        { kind: "gift", cents: 10_000, facts: 1 },
      ]);
      await expect(figures(A.tenant)).resolves.toContainEqual({
        support_assignment_id: y,
        cents: "10000",
        pending: 0,
      });
    }));

  it("keeps the figure negative when a full reversal takes it below zero", () =>
    inTx(db, async () => {
      const { A, post, y } = await setup();
      const opening = await post(3000);
      const line = await firstLine(opening.gift);

      const account = readRowId(
        (
          await db.query(
            "SELECT id FROM private.field_accounts WHERE support_assignment_id=$1",
            [y],
          )
        ).rows[0],
      );

      const original = await db.query<{ body: string }>(
        "SELECT pg_get_functiondef('private.check_field_account_occurrence(uuid,uuid)'::regprocedure) AS body",
      );

      await db.query(`ALTER TABLE private.field_account_occurrences DROP CONSTRAINT field_account_occurrences_kind_check;
        CREATE OR REPLACE FUNCTION private.check_field_account_occurrence(p_tenant_id uuid,p_occurrence_id uuid)
        RETURNS void LANGUAGE plpgsql SET search_path='' AS $$BEGIN RETURN; END$$`);
      await append(db, A, {
        kind: "test_opening",
        gift: opening.gift,
        entries: [onAccount(account, line, -3000), onControl(line, 3000)],
        coverage: [],
      });
      await flush();
      await db.query(readText(readRow(original.rows[0]).body));
      await start();
      const { staged, gift } = await post();

      await kit.event(staged, "refund", "succeeded", 10_000);
      await flush();
      await expect(kinds(gift)).resolves.toEqual(["gift", "gift_reversal"]);
      await expect(figures(A.tenant)).resolves.toContainEqual({
        support_assignment_id: y,
        cents: "-3000",
        pending: 0,
      });
    }));

  it("replays an unnumbered gift-wide correction before moving only the first line's remaining support", () =>
    inTx(db, async () => {
      const {
        A,
        admin,
        link,
        missionary,
        x: sibling,
        y: origin,
      } = await setup();

      const org = { ...A, finance: admin };
      const destination = await assignmentFor(db, org, "New project", false);
      const fundId = await addFund(db, A, "New project fund");
      await link(destination, source("fund", fundId));

      const stage = await kit.stage(A, admin, {
        lines: [
          { amount: 100, fund: A.fund },
          { amount: 200, missionary },
        ],
      });

      const gift = (await kit.approve(stage)).posted_gift_id;
      await flush();
      const correction = await postSuccessor(db, org, gift, null);
      await allowOldEntries(db);
      await db.query(
        `ALTER TABLE public.posted_gift_entries
           DROP CONSTRAINT posted_gift_entries_number_required,
           DISABLE TRIGGER posted_gift_entries_number`,
      );
      await db.query(
        `INSERT INTO public.posted_gift_entries
          (tenant_id, posted_gift_id, legal_entity_id, currency, entry_kind, amount_delta_cents,
           source_key, actor_user_id, actor_assignment_id, entry_reason)
         SELECT tenant_id, posted_gift_id, $2, 'usd', 'correction_delta', -21,
                id::text, actor_user_id, actor_assignment_id, reason
           FROM public.posted_gift_successors WHERE id=$1`,
        [correction, A.entity],
      );
      await flush();
      await db.query(
        `ALTER TABLE public.posted_gift_entries
           ENABLE TRIGGER posted_gift_entries_number,
           ADD CONSTRAINT posted_gift_entries_line_required
             CHECK (posted_gift_line_id IS NOT NULL) NOT VALID,
           ADD CONSTRAINT posted_gift_entries_number_required
             CHECK (entry_number IS NOT NULL AND entry_number > 0) NOT VALID`,
      );
      await expect(kinds(gift)).resolves.toEqual([]);
      await start();
      await kit.correct(admin, gift, "fund_correction", {
        lineId: await firstLine(gift),
        fundId,
      });
      await flush();
      await expect(ledgerKit(db).numbered(gift)).resolves.toEqual([
        { number: null, kind: "correction_delta", line: null, cents: -21 },
        { number: 2, kind: "correction_delta", line: 1, cents: -93 },
        { number: 3, kind: "correction_delta", line: 1, cents: 93 },
      ]);

      const expectSettled = async () => {
        await expect(work(gift)).resolves.toEqual([]);
        await expect(history(gift)).resolves.toEqual([
          { kind: "gift", cents: 100, facts: 2 },
          { kind: "gift", cents: 200, facts: 2 },
          { kind: "gift_correction", cents: -14, facts: 4 },
          { kind: "gift_correction", cents: -7, facts: 4 },
          { kind: "gift_moved", cents: -93, facts: 3 },
          { kind: "gift_moved", cents: 93, facts: 3 },
        ]);
        await expect(figures(A.tenant)).resolves.toEqual(
          expect.arrayContaining([
            { support_assignment_id: origin, cents: "0", pending: 0 },
            { support_assignment_id: destination, cents: "93", pending: 0 },
            { support_assignment_id: sibling, cents: "186", pending: 0 },
          ]),
        );
      };

      await expectSettled();
      await kit.correct(admin, gift, "anonymity_correction", {
        anonymous: true,
      });
      await flush();
      await expect(retry(gift)).resolves.toEqual({ result: null });
      await expectSettled();
    }));

  it("uses Giving's historic split for a gift-wide entry and covers it once for each affected line", () =>
    inTx(db, async () => {
      const { A, admin, missionary, x, y } = await setup();

      await start();

      const stage = await kit.stage(A, admin, {
        lines: [
          { amount: 2000, missionary },
          { amount: 1000, fund: A.fund },
        ],
      });

      const gift = (await kit.approve(stage)).posted_gift_id;

      await flush();
      await allowOldEntries(db);
      await db.query(
        `INSERT INTO public.posted_gift_entries
          (tenant_id, posted_gift_id, legal_entity_id, currency, entry_kind, amount_delta_cents, source_key)
         VALUES ($1,$2,$3,'usd','correction_delta',-300,gen_random_uuid()::text)`,
        [A.tenant, gift, A.entity],
      );
      await flush();
      await expect(figures(A.tenant)).resolves.toEqual(
        expect.arrayContaining([
          { support_assignment_id: x, cents: "1800", pending: 0 },
          { support_assignment_id: y, cents: "900", pending: 0 },
        ]),
      );
      await expect(kinds(gift)).resolves.toEqual(["gift", "gift_correction"]);
      expect(
        (
          await db.query(
            "SELECT 1 FROM private.field_account_coverage WHERE posted_gift_id=$1 AND source_kind='entry'",
            [gift],
          )
        ).rowCount,
      ).toBe(2);

      const refund = randomUUID();
      const dispute = randomUUID();

      const later = [
        ["refund_reversal", refund, -300, "gift_reversal", -200, -100],
        ["refund_reinstatement", refund, 300, "gift_reinstated", 200, 100],
        ["dispute_reversal", dispute, -300, "gift_reversal", -200, -100],
        ["dispute_reinstatement", dispute, 300, "gift_reinstated", 200, 100],
        ["write_off", randomUUID(), -300, "gift_reversal", -200, -100],
        ["void", randomUUID(), -2400, "gift_reversal", -1600, -800],
      ] as const;

      for (const [entry, key, delta, kind, one, two] of later) {
        const inserted = await db.query(
          `INSERT INTO public.posted_gift_entries
            (tenant_id, posted_gift_id, legal_entity_id, currency, entry_kind, amount_delta_cents, source_key, created_at)
           VALUES ($1,$2,$3,'usd',$4,$5,$6,clock_timestamp()) RETURNING id`,
          [A.tenant, gift, A.entity, entry, delta, key],
        );

        await flush();
        await expect(work(gift)).resolves.toEqual([]);

        const effects = await db.query(
          `SELECT a.support_assignment_id AS account, o.kind, e.amount_minor::int AS cents
             FROM private.field_account_coverage c
             JOIN private.field_account_occurrences o ON o.id=c.occurrence_id
             JOIN private.field_account_entries e ON e.occurrence_id=o.id AND e.side='account'
              AND e.posted_gift_line_id=c.posted_gift_line_id
             JOIN private.field_accounts a ON a.id=e.field_account_id
             JOIN public.posted_gift_lines l ON l.id=e.posted_gift_line_id
            WHERE c.source_kind='entry' AND c.source_id=$1 ORDER BY l.line_number`,
          [readRowId(inserted.rows[0])],
        );

        expect(effects.rows).toEqual([
          { account: x, kind, cents: one },
          { account: y, kind, cents: two },
        ]);
      }
    }));
});
