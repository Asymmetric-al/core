import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readInteger, readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  claimEvent,
  failEvent,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { OPENING } from "./native-books-answers";
import {
  APPLIED,
  CHANGED,
  EARLY,
  FIRST_MOMENT,
  INCOMPLETE,
  LAST_MOMENT_BEFORE,
  LATER,
  disputed,
  noonFromOpening,
} from "./openings-disputes-harness";
import { secondsAt } from "./openings-harness";
import { answerOf, reference } from "./settle-message-harness";
import {
  BEGAN,
  DAY_AFTER_IT_BEGAN,
  SECOND_DAY,
  THIRD_DAY,
  PREVENTED,
  providerDaysKit,
  withdrawn,
} from "./openings-provider-days-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: an opening goes by the day the provider's money moved",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const {
      giving,
      opening,
      reports,
      withGift,
      heldGift,
      changesSince,
      stagedAt,
      effectiveSteps,
      disputesFrom,
    } = providerDaysKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    describe("a dispute", () => {
      it.each(["warning_closed", "prevented"])(
        "distinguishes a withdrawal after %s from a new hold after prevention",
        async (status) => {
          await inTx(db, async () => {
            const { org, stage, review } = await withGift(true);
            const gift = { A: org, pi: stage.pi };
            const created = secondsAt(noonFromOpening(-31));

            const hold = {
              id: reference("dp"),
              amount: 4000,
              created,
            };

            const inquiry = status === "warning_closed";
            await reports.dispute(
              gift,
              { ...hold, status },
              inquiry ? created : secondsAt(PREVENTED),
            );

            const accepted = await reports.dispute(
              gift,
              {
                ...hold,
                balance_transactions: [
                  { amount: -4000, created: secondsAt(BEGAN) },
                ],
              },
              secondsAt(SECOND_DAY),
            );

            const shown = await review();
            const changes = await changesSince(org, OPENING);

            const steps = await db.query(
              "SELECT kind, event_id, happened_at FROM private.effective_gift_dispute_steps WHERE tenant_id = $1",
              [org.tenant],
            );

            expect({
              holds: shown.open_disputes,
              changes,
              steps: steps.rows,
              approval: await opening(org),
            }).toMatchObject({
              holds: inquiry
                ? [{ amount: 4000, parts: [{ amount: 4000 }] }]
                : [],
              changes: [{ changed: !inquiry }],
              steps: [
                {
                  kind: "opened",
                  event_id: accepted.id,
                  happened_at: new Date(inquiry ? BEGAN : SECOND_DAY),
                },
              ],
              approval: inquiry ? INCOMPLETE : CHANGED,
            });
          });
        },
      );

      it("uses a matching win settled as already recorded to date the reinstatement without applying it twice", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift(false);
          const hold = { ...disputed(4000), at: EARLY, created: EARLY };
          const { id } = await giving.dispute(org, stage, hold);
          await giving.dispute(org, stage, {
            ...hold,
            id,
            status: "lost",
            at: BEGAN,
          });
          const win = { ...hold, id, status: "won" };

          const applied = await giving.dispute(org, stage, {
            ...win,
            at: noonFromOpening(-13),
          });

          const { event } = await giving.dispute(org, stage, {
            ...win,
            at: SECOND_DAY,
            worked: false,
          });

          const claim = await claimEvent(db, event);
          await failEvent(db, event, readInteger(claim.attempt), false);
          await expect(reports.event(event)).resolves.toMatchObject({
            status: "dead_letter",
          });
          await expect(changesSince(org, OPENING)).resolves.toEqual([
            { changed: false },
          ]);
          await db.query("SAVEPOINT uncorroborated");
          await db.query(
            `UPDATE public.stripe_connect_events
                SET processing_status = 'ignored', dead_letter_at = NULL,
                    processing_outcome = jsonb_build_object('outcome', 'settled_without_change',
                      'settled_as', 'already_recorded', 'settled_generation', process_attempts)
              WHERE tenant_id = $1 AND id = $2`,
            [org.tenant, event],
          );
          await expect(stagedAt(org, stage.donation, OPENING)).resolves.toEqual(
            [{ amount: 10_000 }],
          );
          await expect(changesSince(org, OPENING)).resolves.toEqual([
            { changed: false },
          ]);
          await db.query("ROLLBACK TO SAVEPOINT uncorroborated");
          const seen = await reports.stopped(org.admin, event);
          expect(seen.message.settle).toBe("already_recorded");
          expect(answerOf(await reports.settle(org.admin, seen))).toMatchObject(
            {
              outcome: "abandoned",
              settledAs: "already_recorded",
            },
          );
          const changes = await changesSince(org, OPENING);

          const steps = await db.query(
            "SELECT kind, event_id, applied_event_id, happened_at FROM private.effective_gift_dispute_steps WHERE tenant_id = $1 ORDER BY step",
            [org.tenant],
          );

          expect({
            steps: steps.rows,
            balance: await stagedAt(org, stage.donation, OPENING),
            changes,
            approval: await opening(org),
          }).toMatchObject({
            steps: [
              { kind: "opened" },
              { kind: "lost" },
              {
                kind: "won_after_loss",
                event_id: event,
                applied_event_id: applied.event,
                happened_at: new Date(SECOND_DAY),
              },
            ],
            balance: [{ amount: 6000 }],
            changes: [{ changed: true }],
            approval: CHANGED,
          });
        });
      });

      it.each([
        ["a win before the loss", noonFromOpening(-13), true],
        ["a win after the loss", PREVENTED, false],
      ] as const)(
        "checks the effective reinstatement of a staged gift after %s and a repeat after the opening day",
        async (_when, firstWin, corrected) => {
          await inTx(db, async () => {
            const { org, stage } = await withGift(false);
            const created = noonFromOpening(-22);
            const hold = { ...disputed(4000), at: created, created };
            const { id } = await giving.dispute(org, stage, hold);

            const tell = (status: string, at: string) =>
              giving.dispute(org, stage, { ...hold, id, status, at });

            await tell("lost", BEGAN);
            const applied = await tell("won", firstWin);
            const repeat = await tell("won", SECOND_DAY);
            const changes = await changesSince(org, OPENING);

            const balance = await db.query(
              "SELECT amount::int FROM private.accounting_staged_gifts_left($1, $2, $3, ARRAY[$4]::uuid[])",
              [org.tenant, org.entity, OPENING, stage.donation],
            );

            expect(balance.rows).toEqual([
              { amount: corrected ? 6000 : 10_000 },
            ]);

            const win = await db.query(
              `SELECT s.event_id, s.applied_event_id, s.happened_at, d.observed_at
                 FROM private.effective_gift_dispute_steps s
                 JOIN public.gift_disputes d ON d.tenant_id = s.tenant_id AND d.id = s.gift_dispute_id
                WHERE s.tenant_id = $1 AND s.kind = 'won_after_loss'`,
              [org.tenant],
            );

            expect(win.rows).toEqual([
              {
                event_id: corrected ? repeat.event : applied.event,
                applied_event_id: applied.event,
                happened_at: new Date(corrected ? SECOND_DAY : firstWin),
                observed_at: new Date(corrected ? BEGAN : firstWin),
              },
            ]);

            const later = await db.query(
              "SELECT * FROM private.accounting_gift_disputes($1, $2, $3)",
              [org.tenant, org.entity, THIRD_DAY.slice(0, 10)],
            );

            expect(later.rows).toEqual([]);
            expect({ changes, approval: await opening(org) }).toMatchObject({
              changes: [{ changed: corrected }],
              approval: corrected ? CHANGED : APPLIED,
            });
          });
        },
      );

      it.each([
        ["old decisions in order", OPENING, LAST_MOMENT_BEFORE],
        ["a corrected decision when listing open holds", "infinity", BEGAN],
      ])(
        "skips %s without reading provider messages",
        async (_case, from, win) => {
          await inTx(db, async () => {
            const { org, tell } = await heldGift();
            await tell("lost", PREVENTED);
            await tell("won", win);
            await tell("won", SECOND_DAY);
            await role(db, null);
            await db.query(
              "SELECT set_config('app.current_tenant_id', $1, true)",
              [org.tenant],
            );

            const messagesRead = async () => {
              const { rows } = await db.query(
                `SELECT (pg_stat_get_xact_tuples_fetched('public.stripe_connect_events'::regclass)
                     + pg_stat_get_xact_tuples_returned('public.stripe_connect_events'::regclass))::int AS reads`,
              );

              return readInteger(readRow(rows[0]).reads);
            };

            const before = await messagesRead();

            const decisions = await db.query(
              "SELECT * FROM private.accounting_gift_disputes($1, $2, $3)",
              [org.tenant, org.entity, from],
            );

            expect(decisions.rows).toEqual([]);
            await expect(messagesRead()).resolves.toBe(before);
          });
        },
      );

      it("ignores a stale opening when the only accepted report prevented the dispute", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift(true);
          const hold = { ...disputed(15_000), created: BEGAN };

          const { id } = await giving.dispute(org, stage, {
            ...hold,
            status: "prevented",
            at: SECOND_DAY,
          });

          await giving.dispute(org, stage, { ...hold, id, at: BEGAN });
          await expect(changesSince(org, OPENING)).resolves.toEqual([
            { changed: false },
          ]);
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      });

      it("dates the first hold after a prevention from the accepted opening even when the original report arrives late", async () => {
        await inTx(db, async () => {
          const { org, stage, review } = await withGift(true);
          const hold = { ...disputed(15_000), created: BEGAN };

          const { id } = await giving.dispute(org, stage, {
            ...hold,
            status: "prevented",
            at: PREVENTED,
          });

          await giving.dispute(org, stage, { ...hold, id, at: BEGAN });

          const accepted = await giving.dispute(org, stage, {
            ...hold,
            id,
            at: SECOND_DAY,
          });

          const shown = await review();
          const changes = await changesSince(org, OPENING);

          const steps = await db.query(
            `SELECT kind, event_id, applied_event_id, happened_at, applied_happened_at
               FROM private.effective_gift_dispute_steps WHERE tenant_id = $1`,
            [org.tenant],
          );

          expect({
            holds: shown.open_disputes,
            findings: shown.findings,
            changes,
            approval: await opening(org),
            steps: steps.rows,
          }).toMatchObject({
            holds: [],
            findings: [],
            changes: [{ changed: true }],
            approval: CHANGED,
            steps: [
              {
                kind: "opened",
                event_id: accepted.event,
                applied_event_id: accepted.event,
                happened_at: new Date(SECOND_DAY),
                applied_happened_at: new Date(SECOND_DAY),
              },
            ],
          });
        });
      });

      it("counts a loss before the opening that staff settled as already recorded, though Giving worked off a later one", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift(false);
          const hold = { ...disputed(4000), at: BEGAN, created: BEGAN };
          const { id } = await giving.dispute(org, stage, hold);
          const lost = { ...hold, id, status: "lost" };
          await giving.dispute(org, stage, { ...lost, at: SECOND_DAY });
          await giving.dispute(org, stage, {
            ...hold,
            id,
            status: "won",
            at: THIRD_DAY,
          });

          const { event } = await giving.dispute(org, stage, {
            ...lost,
            at: PREVENTED,
            worked: false,
          });

          const claim = await claimEvent(db, event);
          await failEvent(db, event, readInteger(claim.attempt), false);
          const seen = await reports.stopped(org.admin, event);
          expect(seen.message.settle).toBe("already_recorded");
          expect(answerOf(await reports.settle(org.admin, seen))).toMatchObject(
            { settledAs: "already_recorded" },
          );
          await expect(changesSince(org, OPENING)).resolves.toEqual([
            { changed: true },
          ]);
          await expect(effectiveSteps(org)).resolves.toMatchObject([
            { kind: "opened" },
            { kind: "lost", event_id: event, happened_at: new Date(PREVENTED) },
            { kind: "won_after_loss", happened_at: new Date(THIRD_DAY) },
          ]);
          await expect(stagedAt(org, stage.donation, OPENING)).resolves.toEqual(
            [{ amount: 6000 }],
          );
        });
      });

      it.each([
        ["only that withdrawal", [THIRD_DAY], BEGAN],
        [
          "the withdrawal of the first hold too",
          [DAY_AFTER_IT_BEGAN, THIRD_DAY],
          DAY_AFTER_IT_BEGAN,
        ],
      ] as const)(
        "dates a reopened hold from the withdrawal after its prevention when the report has %s",
        async (_what, days, first) => {
          await inTx(db, async () => {
            const { org, stage } = await withGift(true);
            const gift = { A: org, pi: stage.pi };

            const hold = {
              id: reference("dp"),
              amount: 4000,
              created: secondsAt(BEGAN),
            };

            const tell = (told: JsonObject, at: string) =>
              reports.dispute(gift, { ...hold, ...told }, secondsAt(at));

            await tell({}, BEGAN);
            const calledOff = await tell({ status: "prevented" }, PREVENTED);
            await tell({}, SECOND_DAY);
            const proof = await tell(withdrawn(...days), LATER);
            await changesSince(org, OPENING);
            await expect(effectiveSteps(org)).resolves.toMatchObject([
              { kind: "opened", happened_at: new Date(first) },
              {
                kind: "called_off",
                event_id: calledOff.id,
                happened_at: new Date(PREVENTED),
              },
              {
                kind: "opened",
                event_id: proof.id,
                happened_at: new Date(THIRD_DAY),
              },
            ]);
            await expect(
              disputesFrom(org, THIRD_DAY.slice(0, 10)),
            ).resolves.toStrictEqual([]);
            await expect(
              disputesFrom(org, LATER.slice(0, 10)),
            ).resolves.toMatchObject([
              { status: "open", opened_on: THIRD_DAY.slice(0, 10) },
            ]);
            await expect(disputesFrom(org, null)).resolves.toMatchObject([
              { status: "open", opened_on: THIRD_DAY.slice(0, 10) },
            ]);
          });
        },
      );

      it("dates the first hold after a prevention from its own withdrawal", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift(true);
          const gift = { A: org, pi: stage.pi };

          const hold = {
            id: reference("dp"),
            amount: 4000,
            created: secondsAt(BEGAN),
          };

          const tell = (told: JsonObject, at: string) =>
            reports.dispute(gift, { ...hold, ...told }, secondsAt(at));

          await tell({ status: "prevented" }, PREVENTED);
          await tell({}, SECOND_DAY);
          const proof = await tell(withdrawn(THIRD_DAY), LATER);
          await changesSince(org, OPENING);
          await expect(effectiveSteps(org)).resolves.toMatchObject([
            {
              kind: "opened",
              event_id: proof.id,
              happened_at: new Date(THIRD_DAY),
            },
          ]);
          await expect(disputesFrom(org, null)).resolves.toMatchObject([
            { opened_on: THIRD_DAY.slice(0, 10) },
          ]);
        });
      });

      it("refuses the opening for a dispute called off before it whose money left since", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift(true);
          const gift = { A: org, pi: stage.pi };

          const hold = {
            id: reference("dp"),
            amount: 4000,
            created: secondsAt(BEGAN),
          };

          const tell = (told: JsonObject, at: string) =>
            reports.dispute(gift, { ...hold, ...told }, secondsAt(at));

          await tell({}, BEGAN);
          await tell({ status: "prevented" }, PREVENTED);
          await tell(withdrawn(SECOND_DAY), DAY_AFTER_IT_BEGAN);
          await expect(changesSince(org, OPENING)).resolves.toEqual([
            { changed: true },
          ]);
          await expect(disputesFrom(org, OPENING)).resolves.toEqual([]);
          await expect(
            changesSince(org, THIRD_DAY.slice(0, 10)),
          ).resolves.toEqual([{ changed: false }]);
          await expect(opening(org)).resolves.toMatchObject(CHANGED);
        });
      });

      it("dates the last call-off of a reopened dispute from the first report of it", async () => {
        await inTx(db, async () => {
          const { org, tell } = await heldGift();
          await tell("prevented", PREVENTED);
          await tell("needs_response", SECOND_DAY);
          await tell("prevented", LATER);
          const sooner = await tell("prevented", THIRD_DAY);
          await changesSince(org, OPENING);
          await expect(effectiveSteps(org)).resolves.toMatchObject([
            { kind: "opened", happened_at: new Date(BEGAN) },
            { kind: "called_off", happened_at: new Date(PREVENTED) },
            { kind: "opened", happened_at: new Date(SECOND_DAY) },
            {
              kind: "called_off",
              event_id: sooner.event,
              happened_at: new Date(THIRD_DAY),
            },
          ]);
        });
      });

      it.each([SECOND_DAY, FIRST_MOMENT])(
        "carries nothing between a prevention and a reopening at %s, and refuses the later change",
        async (at) => {
          await inTx(db, async () => {
            const { org, tell, review } = await heldGift();
            await tell("prevented", PREVENTED);
            await tell("needs_response", at);

            const shown = await review();
            expect(shown.open_disputes).toEqual([]);
            expect(shown.findings).toEqual([]);
            await expect(changesSince(org, OPENING)).resolves.toEqual([
              { changed: true },
            ]);
            await expect(opening(org)).resolves.toMatchObject(CHANGED);
          });
        },
      );

      it("carries the last of three holds once, ignoring later updates and stale preventions", async () => {
        await inTx(db, async () => {
          const { org, tell, review } = await heldGift();
          await tell("prevented", PREVENTED);
          await tell("needs_response", PREVENTED);
          await tell("prevented", LAST_MOMENT_BEFORE);
          await tell("needs_response", LAST_MOMENT_BEFORE);
          await tell("under_review", SECOND_DAY);
          await tell("prevented", FIRST_MOMENT);

          const shown = await review();
          expect(shown.open_disputes).toMatchObject([
            { amount: 15_000, beyond: 5000, parts: [{ amount: 10_000 }] },
          ]);
          await expect(changesSince(org, OPENING)).resolves.toEqual([
            { changed: false },
          ]);
        });
      });
    });
  },
);
