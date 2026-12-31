import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRows } from "../issue-2681/postgres-result";
import { settle } from "../issue-1041/accounting-release-harness";
import {
  ADMIN_URL,
  endClean,
  IN_MIGRATE_JOB,
  inTx,
  paymentIntent,
} from "../issue-2681/wp8a-rest2a-harness";
import { filesFrom, undoing } from "./books-files";
import { disputeKit, STEPS_MIGRATION } from "./dispute-steps-harness";
import { LOCKS_MIGRATION } from "./missionary-gifts-harness";
import { sqlOf } from "./posted-gifts-harness";
import { answerOf, reference } from "./settle-message-harness";

const JANUARY = Date.UTC(2026, 0, 1) / 1000;
const FEBRUARY = Date.UTC(2026, 1, 1) / 1000;
const MARCH = Date.UTC(2026, 2, 1) / 1000;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702 dispute history across upgrade and rollback",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = disputeKit(db);
    const since = filesFrom(STEPS_MIGRATION);
    const sinceEntryTimes = [LOCKS_MIGRATION, ...since];

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    async function migrate(files: readonly string[]) {
      await settle(db);

      for (const file of files) {
        await db.query(sqlOf(file));
        await db.query("reset search_path");
      }

      await settle(db);
    }

    async function history(tenant: string) {
      return readRows(
        (
          await db.query(
            `select to_jsonb(s) as facts from private.gift_dispute_steps s
        where tenant_id=$1 order by gift_dispute_id,step`,
            [tenant],
          )
        ).rows,
      );
    }

    async function facts(tenant: string) {
      return readRows(
        (
          await db.query(
            `select s.step,s.kind,s.event_id as event, extract(epoch from s.happened_at)::int as at,
                s.line_shares as shares
           from private.gift_dispute_steps s
          where s.tenant_id=$1 order by s.step`,
            [tenant],
          )
        ).rows,
      );
    }

    async function committed<T>(act: () => Promise<T>) {
      await db.query("BEGIN");

      try {
        const result = await act();
        await db.query("COMMIT");

        return result;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    it("rebuilds a dispute received and reduced in separate worker transactions", async () => {
      const f = await committed(() => kit.gift({ post: true }));

      const event = await committed(() =>
        kit.send(
          f,
          "charge.dispute.updated",
          {
            object: "dispute",
            id: reference("dp"),
            amount: 4000,
            status: "needs_response",
          },
          { created: JANUARY },
        ),
      );

      const job = await committed(() =>
        kit.service(db, "select public.claim_deferred_dispute($1) r", [event]),
      );

      expect(job.claimed).toBe(true);
      await committed(async () => {
        const receipt = await db.query(
          "SELECT received_at < now() AS earlier FROM public.stripe_connect_events WHERE id = $1",
          [event],
        );

        expect(receipt.rows).toEqual([{ earlier: true }]);
        await expect(
          kit.service(db, "select public.reduce_deferred_dispute($1,$2) r", [
            event,
            job.attempt,
          ]),
        ).resolves.toMatchObject({ outcome: "applied" });
      });

      await inTx(db, async () => {
        await expect(facts(f.A.tenant)).resolves.toMatchObject([
          { kind: "opened", event, at: JANUARY },
        ]);

        const recorded = await db.query(
          `SELECT s.recorded_at = e.updated_at AND s.recorded_at > e.received_at AS at_reduction,
                  s.gift_cents::int AS cents
             FROM private.gift_dispute_steps s
             JOIN public.stripe_connect_events e ON e.tenant_id = s.tenant_id AND e.id = s.event_id
            WHERE s.tenant_id = $1 AND s.event_id = $2`,
          [f.A.tenant, event],
        );

        expect(recorded.rows).toEqual([{ at_reduction: true, cents: 4000 }]);
        const before = await history(f.A.tenant);
        await migrate(undoing(since));
        await migrate(since);
        await expect(history(f.A.tenant)).resolves.toEqual(before);
      });
    });

    it.each([false, true])(
      "keeps the initial evidence and the corrected withdrawal through replay (closed inquiry %s)",
      (inquiry) =>
        inTx(db, async () => {
          const f = await kit.gift();
          const hold = { id: reference("dp"), amount: 4000, created: JANUARY };

          if (inquiry) {
            await kit.dispute(
              f,
              { ...hold, status: "warning_closed" },
              JANUARY,
            );
          }

          const first = await kit.dispute(f, hold, FEBRUARY + 1);

          const updated = await kit.dispute(
            f,
            {
              ...hold,
              status: "under_review",
              balance_transactions: [{ amount: -4000, created: FEBRUARY }],
            },
            FEBRUARY + 2,
          );

          const tell = (status: string, at: number) =>
            kit.dispute(f, { ...hold, status }, at);

          const loss = await tell("lost", JANUARY + 1);
          const win = await tell("won", FEBRUARY + 3);
          const debit = await tell("lost", MARCH);
          const credit = await tell("won", MARCH + 1);

          const check = async () => {
            await db.query(
              "select set_config('app.current_tenant_id', $1, true)",
              [f.A.tenant],
            );

            const { rows } = await db.query(
              `SELECT kind, event_id, applied_event_id, extract(epoch FROM happened_at)::int AS at,
                      extract(epoch FROM applied_happened_at)::int AS original
                 FROM private.effective_gift_dispute_steps WHERE tenant_id = $1 ORDER BY step`,
              [f.A.tenant],
            );

            expect(rows).toEqual([
              {
                kind: "opened",
                event_id: updated.id,
                applied_event_id: first.id,
                at: FEBRUARY,
                original: inquiry ? FEBRUARY + 1 : JANUARY,
              },
              {
                kind: "lost",
                event_id: debit.id,
                applied_event_id: loss.id,
                at: MARCH,
                original: JANUARY + 1,
              },
              {
                kind: "won_after_loss",
                event_id: credit.id,
                applied_event_id: win.id,
                at: MARCH + 1,
                original: FEBRUARY + 3,
              },
            ]);

            const guard = await db.query(
              "SELECT private.accounting_gift_changes_since($1, $2, '2026-02-15') AS changed",
              [f.A.tenant, f.A.entity],
            );

            expect(guard.rows).toEqual([{ changed: true }]);
          };

          await check();
          const before = await history(f.A.tenant);
          await migrate(undoing(since));
          await migrate(since);
          await expect(history(f.A.tenant)).resolves.toEqual(before);
          await check();
        }),
    );

    it("does not credit a settled loss report for a dispute that was won without a loss", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const hold = { id: reference("dp"), amount: 4000 };
        const first = await kit.dispute(f, hold, JANUARY);
        const win = await kit.dispute(f, { ...hold, status: "won" }, MARCH);

        const obsolete = await kit.send(
          f,
          "charge.dispute.updated",
          {
            ...hold,
            object: "dispute",
            status: "lost",
            balance_transactions: [{ amount: -4000, created: JANUARY }],
          },
          { created: FEBRUARY },
        );

        await kit.deadLetter(obsolete);
        const seen = await kit.stopped(f.finance, obsolete);
        expect(seen.message.settle).toBe("already_recorded");
        expect(answerOf(await kit.settle(f.finance, seen))).toMatchObject({
          outcome: "abandoned",
          settledAs: "already_recorded",
        });

        const steps = await db.query(
          `SELECT kind, event_id, applied_event_id FROM private.effective_gift_dispute_steps
            WHERE tenant_id = $1 ORDER BY step`,
          [f.A.tenant],
        );

        expect(steps.rows).toEqual([
          { kind: "opened", event_id: first.id, applied_event_id: first.id },
          { kind: "won", event_id: win.id, applied_event_id: win.id },
        ]);
      }));

    it.each([true, false])(
      "distinguishes an accepted staged loss from an ignored loss after a win (loss applied first %s)",
      (lossFirst) =>
        inTx(db, async () => {
          await migrate(undoing(since));
          const f = await kit.gift();
          const dispute = { id: reference("dp"), amount: 10_000 };
          const opening = await kit.dispute(f, dispute, JANUARY);

          const lose = () =>
            kit.dispute(f, { ...dispute, status: "lost" }, FEBRUARY);

          const win = () =>
            kit.dispute(f, { ...dispute, status: "won" }, MARCH);

          const first = lossFirst ? await lose() : await win();
          await expect(kit.stage(f)).resolves.toMatchObject({
            status: lossFirst ? "voided" : "needs_review",
          });
          const second = lossFirst ? await win() : await lose();
          expect([opening.outcome, first.outcome, second.outcome]).toEqual([
            "applied",
            "applied",
            "applied",
          ]);
          await expect(kit.entries(f, dispute.id)).resolves.toEqual([]);
          await migrate(since);

          const dates = await db.query(
            `select extract(epoch from t.lost_at)::int lost_at
               from public.gift_disputes d cross join lateral private.gift_dispute_days(d) t
              where d.tenant_id=$1`,
            [f.A.tenant],
          );

          expect(dates.rows).toEqual([
            { lost_at: lossFirst ? FEBRUARY : null },
          ]);
          await expect(facts(f.A.tenant)).resolves.toEqual([
            {
              step: 1,
              kind: "opened",
              event: opening.id,
              at: JANUARY,
              shares: null,
            },
            ...(lossFirst
              ? [
                  {
                    step: 2,
                    kind: "lost",
                    event: first.id,
                    at: FEBRUARY,
                    shares: null,
                  },
                  {
                    step: 3,
                    kind: "won_after_loss",
                    event: second.id,
                    at: MARCH,
                    shares: null,
                  },
                ]
              : [
                  {
                    step: 2,
                    kind: "won",
                    event: first.id,
                    at: MARCH,
                    shares: null,
                  },
                ]),
          ]);
        }),
    );

    it.each(["lost", "won"])(
      "keeps the change guard through rollback and upgrade when a later report corrects a backdated %s decision",
      (decision) =>
        inTx(db, async () => {
          const f = await kit.gift();
          const dispute = { id: reference("dp"), amount: 4000 };

          const tell = (status: string, at: number) =>
            kit.dispute(f, { ...dispute, status }, at);

          await tell("needs_response", FEBRUARY);
          await tell("lost", decision === "lost" ? JANUARY : FEBRUARY + 2);
          await tell("won", decision === "lost" ? FEBRUARY + 3 : FEBRUARY + 1);
          await tell(decision, MARCH);

          const changes = async () => {
            await db.query(
              "SELECT set_config('app.current_tenant_id', $1, true)",
              [f.A.tenant],
            );

            const { rows } = await db.query(
              `SELECT private.accounting_gift_changes_since($1, $2, '2026-02-15') AS since_february,
                      private.accounting_gift_changes_since($1, $2, '2026-03-02') AS after_correction`,
              [f.A.tenant, f.A.entity],
            );

            return readRows(rows);
          };

          const expected = [{ since_february: true, after_correction: false }];
          await expect(changes()).resolves.toEqual(expected);
          const before = await history(f.A.tenant);
          expect(before).toHaveLength(3);
          await migrate(undoing(since));
          await migrate(since);
          await expect(history(f.A.tenant)).resolves.toEqual(before);
          await expect(changes()).resolves.toEqual(expected);
        }),
    );

    it.each([false, true])(
      "keeps only the first accepted hold after a prevention and ignores stale opening dates (upgrade %s)",
      (upgrade) =>
        inTx(db, async () => {
          if (upgrade) {
            await migrate(undoing(since));
          }

          const f = await kit.gift({ post: true });

          const dispute = {
            id: reference("dp"),
            amount: 5000,
            created: JANUARY,
          };

          await kit.dispute(f, { ...dispute, status: "prevented" }, FEBRUARY);
          await kit.dispute(f, dispute, JANUARY);
          const accepted = await kit.dispute(f, dispute, MARCH);
          await kit.dispute(
            f,
            { ...dispute, status: "under_review" },
            MARCH + 1,
          );
          await kit.dispute(f, { ...dispute, status: "lost" }, MARCH + 2);
          await kit.dispute(f, { ...dispute, status: "lost" }, JANUARY + 1);

          if (upgrade) {
            await migrate(since);
          }

          const effective = async () =>
            readRows(
              (
                await db.query(
                  `SELECT kind, event_id, extract(epoch FROM happened_at)::int AS at
                     FROM private.effective_gift_dispute_steps
                    WHERE tenant_id = $1 ORDER BY step`,
                  [f.A.tenant],
                )
              ).rows,
            );

          const expected = [
            { kind: "opened", event_id: accepted.id, at: MARCH },
            { kind: "lost", at: MARCH + 2 },
          ];

          await expect(facts(f.A.tenant)).resolves.toMatchObject([
            { kind: "opened", event: accepted.id, at: MARCH },
            { kind: "lost", at: MARCH + 2 },
          ]);
          await expect(effective()).resolves.toMatchObject(expected);
          const before = await history(f.A.tenant);
          await migrate(undoing(since));
          await migrate(since);
          await expect(history(f.A.tenant)).resolves.toEqual(before);
          await expect(effective()).resolves.toMatchObject(expected);
        }),
    );

    it("restores each opening and call-off without turning repeats and stale messages into steps", () =>
      inTx(db, async () => {
        await migrate(undoing(since));
        const f = await kit.gift({ post: true, lines: [6000, 4000] });
        const dispute = { id: reference("dp"), amount: 5000 };
        const first = await kit.dispute(f, dispute, JANUARY);
        await kit.dispute(
          f,
          { ...dispute, status: "under_review" },
          JANUARY + 1,
        );

        const end = await kit.dispute(
          f,
          { ...dispute, status: "prevented" },
          FEBRUARY,
        );

        await kit.dispute(f, dispute, JANUARY + 2);
        await kit.refundLines(f, [4000, 0]);
        const again = await kit.dispute(f, dispute, MARCH);
        await migrate(since);
        await expect(kit.steps(f, dispute.id)).resolves.toMatchObject([
          { step: 1, kind: "opened", lines: [3000, 2000] },
          { step: 2, kind: "called_off", lines: [3000, 2000] },
          { step: 3, kind: "opened", lines: [1667, 3333] },
        ]);
        await expect(facts(f.A.tenant)).resolves.toMatchObject([
          { event: first.id, at: JANUARY },
          { event: end.id, at: FEBRUARY },
          { event: again.id, at: MARCH },
        ]);
        const before = await history(f.A.tenant);
        await migrate(undoing(since));
        await migrate(since);
        await expect(history(f.A.tenant)).resolves.toEqual(before);
      }));

    it.each([
      { upgrade: false, prevented: false },
      { upgrade: false, prevented: true },
      { upgrade: true, prevented: false },
      { upgrade: true, prevented: true },
    ])(
      "copies the posted opening split to a win only if it immediately follows the opening (upgrade $upgrade, prevented $prevented)",
      ({ upgrade, prevented }) =>
        inTx(db, async () => {
          if (upgrade) {
            await migrate(undoing(since));
          }

          const f = await kit.gift({ post: true, lines: [6000, 4000] });
          const dispute = { id: reference("dp"), amount: 5000 };
          await kit.dispute(f, dispute, JANUARY);

          if (prevented) {
            await kit.dispute(f, { ...dispute, status: "prevented" }, FEBRUARY);
          }

          await kit.dispute(f, { ...dispute, status: "won" }, MARCH);

          await (upgrade ? migrate(since) : settle(db));

          const lines = [3000, 2000];
          await expect(kit.steps(f, dispute.id)).resolves.toMatchObject([
            { kind: "opened", lines },
            ...(prevented ? [{ kind: "called_off", lines }] : []),
            { kind: "won", lines: prevented ? null : lines },
          ]);
          await expect(kit.entries(f, dispute.id)).resolves.toEqual([]);
          const before = await history(f.A.tenant);
          await migrate(undoing(since));
          await migrate(since);
          await expect(history(f.A.tenant)).resolves.toEqual(before);
        }),
    );

    it.each([true, false])(
      "binds the first day and source to the payment, amount and currency (upgrade %s)",
      (upgrade) =>
        inTx(db, async () => {
          if (upgrade) {
            await migrate(undoing(since));
          }

          const f = await kit.gift();
          const id = reference("dp");
          const told = { id, amount: 5000 };

          const wrong = await kit.dispute(
            f,
            { ...told, currency: "eur" },
            JANUARY,
          );

          expect(wrong.outcome).toBe("needs_review");
          const valid = await kit.dispute(f, told, FEBRUARY);
          await kit.dispute(
            f,
            { ...told, amount: 4000, status: "lost" },
            FEBRUARY + 1,
          );
          await kit.dispute(
            f,
            { ...told, payment_intent: paymentIntent(), status: "lost" },
            FEBRUARY + 2,
          );
          const loss = await kit.dispute(f, { ...told, status: "lost" }, MARCH);

          if (upgrade) {
            await migrate(since);
          }

          await expect(facts(f.A.tenant)).resolves.toEqual([
            {
              step: 1,
              kind: "opened",
              event: valid.id,
              at: FEBRUARY,
              shares: null,
            },
            { step: 2, kind: "lost", event: loss.id, at: MARCH, shares: null },
          ]);
        }),
    );

    it.each([
      { upgrade: false, earlyFirst: false },
      { upgrade: false, earlyFirst: true },
      { upgrade: true, earlyFirst: false },
      { upgrade: true, earlyFirst: true },
    ])(
      "uses the same effective loss and keeps the evidence that changed the gift (upgrade $upgrade, earlier first $earlyFirst)",
      ({ upgrade, earlyFirst }) =>
        inTx(db, async () => {
          if (upgrade) {
            await migrate(undoing(since));
          }

          const f = await kit.gift({ post: true });
          const dispute = { id: reference("dp"), amount: 5000 };
          const opening = await kit.dispute(f, dispute, JANUARY);
          const lost = { ...dispute, status: "lost" };

          const first = await kit.dispute(
            f,
            lost,
            earlyFirst ? FEBRUARY : MARCH,
          );

          const second = await kit.dispute(
            f,
            lost,
            earlyFirst ? MARCH : FEBRUARY,
          );

          if (upgrade) {
            await migrate(since);
          }

          await expect(kit.entries(f, dispute.id)).resolves.toEqual([
            { kind: "dispute_reversal", cents: [-5000] },
          ]);

          const effective = await db.query(
            `select step,kind,event_id as event,extract(epoch from happened_at)::int at
             from private.effective_gift_dispute_steps where tenant_id=$1 order by step`,
            [f.A.tenant],
          );

          expect(effective.rows).toEqual([
            { step: 1, kind: "opened", event: opening.id, at: JANUARY },
            {
              step: 2,
              kind: "lost",
              event: earlyFirst ? first.id : second.id,
              at: FEBRUARY,
            },
          ]);
          await expect(facts(f.A.tenant)).resolves.toMatchObject([
            { event: opening.id, at: JANUARY },
            { event: first.id, at: earlyFirst ? FEBRUARY : MARCH },
          ]);
        }),
    );

    it.each([false, true])(
      "pairs a late loss correction with a win in the same second after reopening (upgrade %s)",
      (upgrade) =>
        inTx(db, async () => {
          if (upgrade) {
            await migrate(undoing(since));
          }

          const f = await kit.gift({ post: true });
          const id = reference("dp");

          const tell = (status: string, at: number) =>
            kit.dispute(f, { id, amount: 5000, status, created: JANUARY }, at);

          const start = await tell("needs_response", JANUARY);
          const stop = await tell("prevented", FEBRUARY);
          const reopen = await tell("needs_response", MARCH);
          const debit = await tell("lost", MARCH + 2);
          const credit = await tell("won", MARCH + 3);
          await tell("lost", FEBRUARY + 1);
          await tell("won", FEBRUARY + 2);
          const win = await tell("won", MARCH + 1);
          const loss = await tell("lost", MARCH + 1);

          if (upgrade) {
            await migrate(since);
          }

          const effective = async () =>
            readRows(
              (
                await db.query(
                  `SELECT kind, event_id, applied_event_id, extract(epoch FROM happened_at)::int AS at
                     FROM private.effective_gift_dispute_steps
                    WHERE tenant_id = $1 ORDER BY step`,
                  [f.A.tenant],
                )
              ).rows,
            );

          const expected = [
            {
              kind: "opened",
              event_id: start.id,
              applied_event_id: start.id,
              at: JANUARY,
            },
            {
              kind: "called_off",
              event_id: stop.id,
              applied_event_id: stop.id,
              at: FEBRUARY,
            },
            {
              kind: "opened",
              event_id: reopen.id,
              applied_event_id: reopen.id,
              at: MARCH,
            },
            {
              kind: "lost",
              event_id: loss.id,
              applied_event_id: debit.id,
              at: MARCH + 1,
            },
            {
              kind: "won_after_loss",
              event_id: win.id,
              applied_event_id: credit.id,
              at: MARCH + 1,
            },
          ];

          await expect(effective()).resolves.toEqual(expected);
          const before = await history(f.A.tenant);
          await migrate(undoing(since));
          await migrate(since);
          await expect(history(f.A.tenant)).resolves.toEqual(before);
          await expect(effective()).resolves.toEqual(expected);
        }),
    );

    it.each([false, true])(
      "retains the first signed opening and corrects its day when an earlier message arrives (upgrade %s)",
      (upgrade) =>
        inTx(db, async () => {
          if (upgrade) {
            await migrate(undoing(since));
          }

          const f = await kit.gift();
          const dispute = { id: reference("dp"), amount: 5000 };
          const opening = await kit.dispute(f, dispute, FEBRUARY);
          const early = await kit.dispute(f, dispute, JANUARY);

          if (upgrade) {
            await migrate(since);
          }

          const effective = await db.query(
            `select event_id,applied_event_id,extract(epoch from happened_at)::int at
             from private.effective_gift_dispute_steps where tenant_id=$1`,
            [f.A.tenant],
          );

          expect(effective.rows).toEqual([
            { event_id: early.id, applied_event_id: opening.id, at: JANUARY },
          ]);
        }),
    );

    it.each([false, true])(
      "keeps the accepted reservation ahead of a later stopped dispute on upgrade (loss first %s)",
      (lossFirst) =>
        inTx(db, async () => {
          await migrate(undoing(since));
          const f = await kit.gift({ post: true });
          const first = { id: reference("dp"), amount: 6000 };
          const second = { id: reference("dp"), amount: 6000 };
          expect((await kit.dispute(f, first, JANUARY)).outcome).toBe(
            "applied",
          );
          const deferred = await kit.dispute(f, second, FEBRUARY);
          expect(deferred.outcome).toBe("needs_review");
          await migrate(since);
          const accepted = await kit.disputeRow(f, first.id);
          const before = await history(f.A.tenant);
          await migrate(undoing(since));
          await migrate(since);
          await expect(history(f.A.tenant)).resolves.toEqual(before);
          const lose = () => kit.tell(f, first.id, "lost", 6000, MARCH);
          const earlierLoss = lossFirst ? await lose() : undefined;
          await expect(kit.available(f)).resolves.toBe(0);
          const seen = await kit.stopped(f.finance, deferred.id);
          answerOf(await kit.retry(f.finance, seen));
          expect((await kit.run(deferred.id)).outcome).toBe("applied");
          const retried = await kit.disputeRow(f, second.id);
          const loss = earlierLoss ?? (await lose());
          expect(loss.outcome).toBe("applied");
          await kit.tell(f, second.id, "won", 6000, MARCH + 1);

          expect({
            accepted: accepted.reserved,
            lost: (await kit.disputeRow(f, first.id)).gift,
            retried: retried.reserved,
            left: await kit.left(f),
          }).toEqual({
            accepted: 6000,
            lost: 6000,
            retried: 4000,
            left: [4000],
          });
        }),
    );

    it.each(["open", "lost", "won"] as const)(
      "restores the original Fund shares after a refund failed and the dispute is %s",
      (state) =>
        inTx(db, async () => {
          await migrate(undoing(since));
          const f = await kit.gift({ post: true, lines: [6000, 4000] });
          const refund = await kit.refundLines(f, [4000, 0]);
          const dispute = { id: reference("dp"), amount: 5000 };
          await kit.dispute(f, dispute, JANUARY);
          await kit.refund(f, { id: refund, status: "failed" }, FEBRUARY);

          if (state !== "open") {
            await kit.dispute(f, { ...dispute, status: state }, MARCH);
          }

          await migrate(since);
          const opened = { kind: "opened", lines: [1667, 3333] };
          const next = state === "lost" ? [3000, 2000] : opened.lines;
          await expect(kit.steps(f, dispute.id)).resolves.toMatchObject(
            state === "open"
              ? [opened]
              : [opened, { kind: state, lines: next }],
          );
          const before = await history(f.A.tenant);
          await migrate(undoing(since));
          await migrate(since);
          await expect(history(f.A.tenant)).resolves.toEqual(before);
        }),
    );

    it.each([
      { upgrade: false, advanced: false },
      { upgrade: true, advanced: false },
      { upgrade: false, advanced: true },
      { upgrade: true, advanced: true },
    ])(
      "dates the call-off to the accepted prevention (upgrade $upgrade, observation advanced $advanced)",
      ({ upgrade, advanced }) =>
        inTx(db, async () => {
          if (upgrade) {
            await migrate(undoing(since));
          }

          const f = await kit.gift({ post: true });
          const dispute = { id: reference("dp"), amount: 5000 };
          const prevented = { ...dispute, status: "prevented" };
          await kit.dispute(f, prevented, JANUARY);
          const opening = await kit.dispute(f, dispute, FEBRUARY);

          if (advanced) {
            await kit.dispute(
              f,
              { ...dispute, status: "under_review" },
              FEBRUARY + 20,
            );
            await kit.dispute(f, prevented, FEBRUARY + 10);
          }

          const current = await db.query(
            "select status, extract(epoch from observed_at)::int as observed from public.gift_disputes where tenant_id=$1 and dispute_id=$2",
            [f.A.tenant, dispute.id],
          );

          expect(current.rows).toEqual([
            { status: "open", observed: advanced ? FEBRUARY + 20 : FEBRUARY },
          ]);
          const release = await kit.dispute(f, prevented, MARCH);

          if (upgrade) {
            await migrate(since);
          }

          const effective = await db.query(
            `select s.kind,s.event_id,s.applied_event_id,
                    extract(epoch from s.happened_at)::int at,
                    extract(epoch from t.changed_at)::int changed
               from private.effective_gift_dispute_steps s
               join public.gift_disputes d on d.tenant_id=s.tenant_id and d.id=s.gift_dispute_id
              cross join lateral private.gift_dispute_days(d) t
              where s.tenant_id=$1 order by s.step`,
            [f.A.tenant],
          );

          expect(effective.rows).toEqual([
            {
              kind: "opened",
              event_id: opening.id,
              applied_event_id: opening.id,
              at: FEBRUARY,
              changed: MARCH,
            },
            {
              kind: "called_off",
              event_id: release.id,
              applied_event_id: release.id,
              at: MARCH,
              changed: MARCH,
            },
          ]);
        }),
    );

    async function disputeAfterPartialList() {
      const f = await kit.gift({ post: true, lines: [6000, 4000] });
      const id = await kit.refundLines(f, [4000, 0]);
      await expect(kit.left(f)).resolves.toEqual([2000, 4000]);
      const charge = reference("ch");

      const failure = {
        object: "refund",
        currency: "usd",
        payment_intent: f.pi,
        charge,
        id,
        status: "failed",
        amount: 4000,
      };

      const list = await kit.deliver(
        f,
        "charge.refunded",
        {
          object: "charge",
          id: charge,
          amount: 10_000,
          amount_refunded: 1000,
          refunds: { has_more: true, data: [failure] },
        },
        { created: JANUARY },
      );

      expect(list.outcome).toBe("waiting_for_evidence");
      await expect(kit.left(f)).resolves.toEqual([6000, 4000]);
      const dispute = { id: reference("dp"), amount: 5000 };
      expect((await kit.dispute(f, dispute, FEBRUARY)).outcome).toBe("applied");

      return { f, list, dispute };
    }

    async function unknownThenLost(
      f: Awaited<ReturnType<typeof kit.gift>>,
      dispute: { id: string; amount: number },
    ) {
      const steps = async () =>
        (await history(f.A.tenant)).map((row) => row.facts);

      await migrate(sinceEntryTimes);
      await expect(steps()).resolves.toMatchObject([
        {
          kind: "opened",
          gift_cents: 5000,
          line_shares: null,
          shares_unknown: true,
        },
      ]);
      await kit.tell(f, dispute.id, "lost", dispute.amount, MARCH);
      await expect(kit.left(f)).resolves.toEqual([3000, 2000]);
      await expect(kit.steps(f, dispute.id)).resolves.toMatchObject([
        { kind: "opened", lines: null },
        { kind: "lost", lines: [3000, 2000] },
      ]);
      const before = await history(f.A.tenant);
      await migrate(undoing(since));
      await migrate(since);
      await expect(history(f.A.tenant)).resolves.toEqual(before);
    }

    it("marks the split as unknown when retrying a partial refund list obscures the time of reinstatement", () =>
      inTx(db, async () => {
        await migrate(undoing(sinceEntryTimes));
        const { f, list, dispute } = await disputeAfterPartialList();
        await db.query("savepoint before_retry");
        await migrate(sinceEntryTimes);
        await expect(kit.steps(f, dispute.id)).resolves.toMatchObject([
          { kind: "opened", lines: [3000, 2000] },
        ]);
        await db.query("rollback to savepoint before_retry");
        await kit.exhaust(list, "needs_review");
        await expect(kit.left(f)).resolves.toEqual([6000, 4000]);
        await unknownThenLost(f, dispute);
      }));

    it("upgrades after a retried partial refund list when the entry has the time it was written", () =>
      inTx(db, async () => {
        await migrate(undoing(since));
        const { f, list, dispute } = await disputeAfterPartialList();
        await kit.exhaust(list, "needs_review");
        await migrate(since);
        await expect(kit.steps(f, dispute.id)).resolves.toMatchObject([
          { kind: "opened", lines: [3000, 2000] },
        ]);
      }));

    it("marks the split as unknown when the refund failure and opening have no provable order", () =>
      inTx(db, async () => {
        await migrate(undoing(sinceEntryTimes));
        const f = await kit.gift({ post: true, lines: [6000, 4000] });
        const refund = await kit.refundLines(f, [4000, 0]);
        const dispute = { id: reference("dp"), amount: 5000 };
        const opening = await kit.dispute(f, dispute, JANUARY);

        const failure = await kit.refund(
          f,
          { id: refund, status: "failed" },
          FEBRUARY,
        );

        await db.query(
          `update public.stripe_connect_events failure set updated_at=opening.updated_at
             from public.stripe_connect_events opening
            where failure.id=$1 and opening.id=$2 and failure.tenant_id=opening.tenant_id`,
          [failure.id, opening.id],
        );
        await expect(kit.left(f)).resolves.toEqual([6000, 4000]);
        await unknownThenLost(f, dispute);
      }));

    async function refusedUndo(tenant: string) {
      const before = await history(tenant);
      await db.query("savepoint before_undo");
      await expect(migrate(undoing(since))).rejects.toMatchObject({
        code: "23514",
        message:
          "dispute history cannot be reconstructed exactly; repair forward instead",
      });
      await db.query("rollback to savepoint before_undo");
      await expect(history(tenant)).resolves.toEqual(before);
    }

    it("allows an exact round trip but refuses to replace an opening with a different split of the same amount", () =>
      inTx(db, async () => {
        await migrate(undoing(sinceEntryTimes));
        const f = await kit.gift({ post: true, lines: [6000, 4000] });
        const id = reference("dp");
        const refund = await kit.refundLines(f, [4000, 0]);
        const dispute = { id, amount: 5000 };
        const opening = await kit.dispute(f, dispute, JANUARY);

        const failure = await kit.refund(
          f,
          { id: refund, status: "failed" },
          FEBRUARY,
        );

        await kit.dispute(f, { ...dispute, status: "lost" }, MARCH);
        await migrate(sinceEntryTimes);
        await expect(kit.steps(f, id)).resolves.toMatchObject([
          { kind: "opened", gift: 5000, lines: [1667, 3333] },
          { kind: "lost", gift: 5000, lines: [3000, 2000] },
        ]);
        const before = await history(f.A.tenant);
        await migrate(undoing(since));
        await migrate(since);
        await expect(history(f.A.tenant)).resolves.toEqual(before);
        await db.query(
          `update public.stripe_connect_events failure
              set updated_at=opening.updated_at-interval '1 microsecond'
             from public.stripe_connect_events opening
            where failure.id=$1 and opening.id=$2 and failure.tenant_id=opening.tenant_id`,
          [failure.id, opening.id],
        );
        await refusedUndo(f.A.tenant);
      }));

    it("refuses to erase the smaller opening even when the loss equals the provider amount", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const id = reference("dp");
        const refund = reference("re");
        await kit.refund(f, { id: refund }, JANUARY - 1);
        await kit.tell(f, id, "needs_response", 10_000, JANUARY);
        await kit.refund(f, { id: refund, status: "failed" }, FEBRUARY);
        await kit.tell(f, id, "lost", 10_000, MARCH);
        await expect(kit.steps(f, id)).resolves.toMatchObject([
          { kind: "opened", gift: 6000, lines: [6000] },
          { kind: "lost", gift: 10_000, lines: [10_000] },
        ]);
        await refusedUndo(f.A.tenant);
      }));

    it("rebuilds every field of a recoverable posted dispute after an allowed rollback", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true, lines: [6000, 4000] });
        const id = reference("dp");
        await kit.tell(f, id, "needs_response", 5000, JANUARY);
        await kit.tell(f, id, "lost", 5000, FEBRUARY);
        await kit.tell(f, id, "won", 5000, MARCH);
        const before = await history(f.A.tenant);
        expect(before).toHaveLength(3);
        await migrate(undoing(since));
        await migrate(since);
        await expect(history(f.A.tenant)).resolves.toEqual(before);
      }));
  },
);
