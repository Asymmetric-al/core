import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  claimEvent,
  failEvent,
  inTx,
  outcomeOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  APPLIED,
  CHANGED,
  EARLY,
  FIRST_MOMENT,
  GIVEN,
  HELD,
  INCOMPLETE,
  LAST_MOMENT_BEFORE,
  LATER,
  OPENING,
  UNFINISHED,
  disputed,
  disputesKit,
} from "./openings-disputes-harness";
import {
  BANK,
  carried,
  findingsOf,
  packageAt,
  rowsIn,
  saved,
  secondsAt,
  simple,
} from "./openings-harness";
import { answerOf, reference, settleKit } from "./settle-message-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: an opening goes by the day the provider's money moved",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const { giving, ready, opening, withoutGift, abandoned } = disputesKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function withGift(isPosted: boolean) {
      const org = await ready();

      const preparation = await saved(db, org, simple(org.fund), {
        attested: true,
      });

      const stage = isPosted
        ? (await giving.posted(org, GIVEN)).stage
        : await giving.given(org, GIVEN);

      const review = () => packageAt(db, org, preparation);

      const giftsBefore = async () =>
        rowsIn((await review()).gifts_before).map(({ amount }) => amount);

      return { org, stage, giftsBefore, review };
    }

    const either = [
      ["posted", true],
      ["not posted yet", false],
    ] as const;

    describe("a refund that waited as pending", () => {
      const waiting = {
        status: "pending",
        cents: 3000,
        created: LAST_MOMENT_BEFORE,
        at: LAST_MOMENT_BEFORE,
      };

      it.each([
        [
          "the provider paid it since the opening, from later income",
          false,
          [10_000],
          CHANGED,
        ],
        ["the provider took the money at once", true, [7000], APPLIED],
      ] as const)(
        "stops the opening while it waits, and then counts from the day its money left: %s",
        async (_name, taken, left, answer) => {
          await inTx(db, async () => {
            const { org, stage, giftsBefore } = await withGift(true);

            const { id } = await giving.refund(org, stage, {
              ...waiting,
              taken,
            });

            await db.query("SAVEPOINT waiting");
            await expect(opening(org)).resolves.toEqual(UNFINISHED);
            await db.query("ROLLBACK TO SAVEPOINT waiting");
            await giving.refund(org, stage, {
              ...waiting,
              id,
              taken,
              status: "succeeded",
              at: FIRST_MOMENT,
            });
            await expect(giftsBefore()).resolves.toEqual(left);
            await expect(opening(org)).resolves.toMatchObject(answer);
          });
        },
      );

      it("counts from that day also when Giving worked off the later message first", async () => {
        await inTx(db, async () => {
          const { org, stage, giftsBefore } = await withGift(true);

          const { id } = await giving.refund(org, stage, {
            ...waiting,
            status: "succeeded",
            at: FIRST_MOMENT,
          });

          await expect(giftsBefore()).resolves.toEqual([7000]);
          await giving.refund(org, stage, { ...waiting, id });
          await expect(giftsBefore()).resolves.toEqual([10_000]);
          await expect(opening(org)).resolves.toMatchObject(CHANGED);
        });
      });

      it("stops the opening while the message about it waits too", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift(true);
          await giving.refund(org, stage, { ...waiting, worked: false });
          await expect(opening(org)).resolves.toEqual(UNFINISHED);
        });
      });

      describe.each(either)("of a gift that is %s", (_gift, isPosted) => {
        it.each([
          ["never left", false, APPLIED],
          ["had left before the opening", true, CHANGED],
        ] as const)(
          "when it fails since the opening, counts money that %s",
          async (_name, taken, answer) => {
            await inTx(db, async () => {
              const { org, stage } = await withGift(isPosted);

              const { id } = await giving.refund(org, stage, {
                ...waiting,
                taken,
              });

              await giving.refund(org, stage, {
                ...waiting,
                id,
                status: "failed",
                at: FIRST_MOMENT,
              });
              await expect(opening(org)).resolves.toMatchObject(answer);
            });
          },
        );
      });

      it("finds the messages about it through their own index", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift(true);
          const { id } = await giving.refund(org, stage, waiting);
          await giving.refund(org, stage, {
            ...waiting,
            id,
            status: "succeeded",
            at: FIRST_MOMENT,
          });
          await role(db, null);
          await db.query(
            `INSERT INTO public.stripe_connect_events
               (tenant_id, stripe_event_id, event_type, livemode, provider_account_id, event_created_at,
                payload_sha256, raw_payload, processing_status, processing_outcome)
             SELECT $1::uuid, 'evt_' || md5($1::text || n), 'refund.updated', false, $2, now(), repeat('a', 64),
                    jsonb_build_object('data', jsonb_build_object('object', jsonb_build_object('id', 're_other' || n))),
                    'processed', '{}'
               FROM generate_series(1, 2000) AS n`,
            [org.tenant, org.account],
          );
          await db.query("ANALYZE public.stripe_connect_events");
          await db.query("DISCARD PLANS");

          const entries = async () => {
            const { rows } = await db.query(
              `SELECT pg_stat_get_xact_tuples_returned(
                        'public.stripe_connect_events_reversal_messages_idx'::regclass)::int AS read,
                      pg_stat_get_xact_tuples_returned('public.stripe_connect_events'::regclass)::int AS scanned`,
            );

            const { read, scanned } = readRow(rows[0]);

            return [readInteger(read), readInteger(scanned)];
          };

          const [read = 0, scanned = 0] = await entries();

          const { rows } = await db.query(
            "SELECT private.gift_refund_made_at(r) AS day FROM private.gift_refunds AS r WHERE r.refund_id = $1",
            [id],
          );

          expect(rows).toEqual([{ day: new Date(FIRST_MOMENT) }]);
          const [readNow = 0, scannedNow = 0] = await entries();
          expect(readNow - read).toBeGreaterThan(0);
          expect(readNow - read).toBeLessThan(100);
          expect(scannedNow - scanned).toBe(0);
        });
      });
    });

    it("asks for a day only when nothing cheaper has answered", async () => {
      await inTx(db, async () => {
        const { org, stage } = await withGift(true);
        const refund = { status: "succeeded", cents: 3000, at: EARLY };
        await giving.refund(org, stage, refund);
        await giving.chargeRefunded(org, stage, 4000, EARLY);
        const { id } = await giving.dispute(org, stage, disputed(1000));
        await giving.dispute(org, stage, { ...disputed(1000, "won"), id });
        const unposted = await giving.given(org, GIVEN);
        await giving.refund(org, unposted, refund);
        await role(db, null);
        await db.query("SET LOCAL track_functions = 'all'");
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);

        const calls = async () => {
          const { rows } = await db.query(
            `SELECT COALESCE(sum(calls) FILTER (WHERE funcname = 'gift_refund_made_at'), 0)::int AS refunds,
                    COALESCE(sum(calls) FILTER (WHERE funcname = 'gift_dispute_days'), 0)::int AS disputes,
                    COALESCE(sum(calls) FILTER (WHERE funcname = 'gift_refund_answers'), 0)::int AS answers
               FROM pg_stat_xact_user_functions`,
          );

          const { refunds, disputes, answers } = readRow(rows[0]);

          return [refunds, disputes, answers].map(readInteger);
        };

        const asking = async (question: string) => {
          const before = await calls();
          await db.query(question, [org.tenant, org.entity]);

          return (await calls()).map(
            (count, place) => count - (before[place] ?? 0),
          );
        };

        const since =
          "SELECT private.accounting_gift_changes_since($1, $2, '2999-01-01')";

        await expect(asking(since)).resolves.toEqual([1, 0, 1]);

        const unfinished = (from: string) =>
          `SELECT * FROM private.accounting_gift_changes_unfinished($1, $2, ${from}, NULL)`;

        await expect(asking(unfinished("'2999-01-01'"))).resolves.toEqual([
          0, 0, 0,
        ]);
        await expect(asking(unfinished("NULL"))).resolves.toEqual([0, 0, 1]);
      });
    });

    it("doesn't forget the money of a refund that came back since the opening when the gift is posted after that", async () => {
      await inTx(db, async () => {
        const { org, stage } = await withGift(false);
        const refund = { status: "succeeded", cents: 3000 };

        const { id } = await giving.refund(org, stage, {
          ...refund,
          at: LAST_MOMENT_BEFORE,
        });

        const { event } = await giving.refund(org, stage, {
          ...refund,
          id,
          status: "failed",
          at: FIRST_MOMENT,
        });

        await db.query("SAVEPOINT returned");
        await expect(opening(org)).resolves.toMatchObject(CHANGED);
        await db.query("ROLLBACK TO SAVEPOINT returned");
        await giving.rows(
          `UPDATE public.mission_control_tasks AS t SET status = 'completed', completed_at = now()
             FROM public.stripe_connect_events AS e
            WHERE e.id = $1 AND t.id = (e.processing_outcome ->> 'task_id')::uuid`,
          [event],
        );
        await giving.approve(stage);
        await expect(opening(org)).resolves.toMatchObject(CHANGED);
      });
    });

    describe("a dispute", () => {
      const year = Number(OPENING.slice(0, 4));
      const began = `${year - 1}-12-20T12:00:00Z`;
      const prevented = `${year - 1}-12-27T12:00:00Z`;
      const january2 = `${year}-01-02T12:00:00Z`;
      const january3 = `${year}-01-03T12:00:00Z`;
      const reports = settleKit(db);

      async function heldGift(at = began) {
        const gift = await withGift(true);
        const hold = { ...disputed(15_000), at, created: at };
        const { org, stage } = gift;
        const { id } = await giving.dispute(org, stage, hold);

        const tell = (status: string, when: string) =>
          giving.dispute(org, stage, { ...hold, id, status, at: when });

        return { ...gift, tell };
      }

      async function changesSince(org: Books, from: string) {
        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);

        const { rows } = await db.query(
          "SELECT private.accounting_gift_changes_since($1, $2, $3) AS changed",
          [org.tenant, org.entity, from],
        );

        return readRows(rows);
      }

      async function stagedAt(org: Books, donation: string, day: string) {
        const { rows } = await db.query(
          "SELECT amount::int FROM private.accounting_staged_gifts_left($1, $2, $3, ARRAY[$4]::uuid[])",
          [org.tenant, org.entity, day, donation],
        );

        return readRows(rows);
      }

      it.each([false, true])(
        "checks both movements when the withdrawal was later than creation (proof arrived after the decisions %s)",
        async (late) => {
          await inTx(db, async () => {
            const { org, stage } = await withGift(false);
            const gift = { A: org, pi: stage.pi };
            const created = `${year - 1}-12-05T12:00:00Z`;

            const hold = {
              id: reference("dp"),
              amount: 4000,
              created: secondsAt(created),
            };

            const first = await reports.dispute(
              gift,
              hold,
              secondsAt(late ? created : began),
            );

            const withdrawal = () =>
              reports.dispute(
                gift,
                {
                  ...hold,
                  status: "under_review",
                  balance_transactions: [
                    { amount: -4000, created: secondsAt(began) },
                  ],
                },
                secondsAt(`${year - 1}-12-21T12:00:00Z`),
              );

            const tell = (status: string, at: string) =>
              reports.dispute(gift, { ...hold, status }, secondsAt(at));

            const early = late ? undefined : await withdrawal();
            const loss = await tell("lost", `${year - 1}-12-12T12:00:00Z`);
            const win = await tell("won", `${year - 1}-12-24T12:00:00Z`);
            const updated = early ?? (await withdrawal());
            const debit = await tell("lost", january2);
            const credit = await tell("won", january3);
            const changes = await changesSince(org, OPENING);

            const { rows } = await db.query(
              `SELECT kind, event_id, applied_event_id, happened_at, applied_happened_at
               FROM private.effective_gift_dispute_steps WHERE tenant_id = $1 ORDER BY step`,
              [org.tenant],
            );

            expect(rows).toMatchObject([
              {
                kind: "opened",
                event_id: updated.id,
                applied_event_id: first.id,
                happened_at: new Date(began),
                applied_happened_at: new Date(created),
              },
              {
                kind: "lost",
                event_id: debit.id,
                applied_event_id: loss.id,
                happened_at: new Date(january2),
              },
              {
                kind: "won_after_loss",
                event_id: credit.id,
                applied_event_id: win.id,
                happened_at: new Date(january3),
              },
            ]);
            const after = `${year}-01-04`;
            await expect(
              stagedAt(org, stage.donation, OPENING),
            ).resolves.toEqual([{ amount: 10_000 }]);
            await expect(
              stagedAt(org, stage.donation, january3.slice(0, 10)),
            ).resolves.toEqual([{ amount: 6000 }]);
            await expect(stagedAt(org, stage.donation, after)).resolves.toEqual(
              [{ amount: 10_000 }],
            );
            await expect(changesSince(org, after)).resolves.toEqual([
              { changed: false },
            ]);
            expect({ changes, approval: await opening(org) }).toMatchObject({
              changes: [{ changed: true }],
              approval: CHANGED,
            });
          });
        },
      );

      it.each(["warning_closed", "prevented"])(
        "distinguishes a withdrawal after %s from a new hold after prevention",
        async (status) => {
          await inTx(db, async () => {
            const { org, stage, review } = await withGift(true);
            const gift = { A: org, pi: stage.pi };
            const december1 = secondsAt(`${year - 1}-12-01T12:00:00Z`);

            const hold = {
              id: reference("dp"),
              amount: 4000,
              created: december1,
            };

            const inquiry = status === "warning_closed";
            await reports.dispute(
              gift,
              { ...hold, status },
              inquiry ? december1 : secondsAt(prevented),
            );

            const accepted = await reports.dispute(
              gift,
              {
                ...hold,
                balance_transactions: [
                  { amount: -4000, created: secondsAt(began) },
                ],
              },
              secondsAt(january2),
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
                  happened_at: new Date(inquiry ? began : january2),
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
            at: began,
          });
          const win = { ...hold, id, status: "won" };

          const applied = await giving.dispute(org, stage, {
            ...win,
            at: `${year - 1}-12-19T12:00:00Z`,
          });

          const { event } = await giving.dispute(org, stage, {
            ...win,
            at: january2,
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
                happened_at: new Date(january2),
              },
            ],
            balance: [{ amount: 6000 }],
            changes: [{ changed: true }],
            approval: CHANGED,
          });
        });
      });

      it.each([
        ["a win before the loss", `${year - 1}-12-19T12:00:00Z`, true],
        ["a win after the loss", prevented, false],
      ] as const)(
        "checks the effective reinstatement of a staged gift after %s and a January repeat",
        async (_when, firstWin, corrected) => {
          await inTx(db, async () => {
            const { org, stage } = await withGift(false);
            const created = `${year - 1}-12-10T12:00:00Z`;
            const hold = { ...disputed(4000), at: created, created };
            const { id } = await giving.dispute(org, stage, hold);

            const tell = (status: string, at: string) =>
              giving.dispute(org, stage, { ...hold, id, status, at });

            await tell("lost", began);
            const applied = await tell("won", firstWin);
            const repeat = await tell("won", january2);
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
                happened_at: new Date(corrected ? january2 : firstWin),
                observed_at: new Date(corrected ? began : firstWin),
              },
            ]);

            const later = await db.query(
              "SELECT * FROM private.accounting_gift_disputes($1, $2, $3)",
              [org.tenant, org.entity, january3.slice(0, 10)],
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
        ["a corrected decision when listing open holds", "infinity", began],
      ])(
        "skips %s without reading provider messages",
        async (_case, from, win) => {
          await inTx(db, async () => {
            const { org, tell } = await heldGift();
            await tell("lost", prevented);
            await tell("won", win);
            await tell("won", january2);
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
          const hold = { ...disputed(15_000), created: began };

          const { id } = await giving.dispute(org, stage, {
            ...hold,
            status: "prevented",
            at: january2,
          });

          await giving.dispute(org, stage, { ...hold, id, at: began });
          await expect(changesSince(org, OPENING)).resolves.toEqual([
            { changed: false },
          ]);
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      });

      it("dates the first hold after a prevention from the accepted opening even when the original report arrives late", async () => {
        await inTx(db, async () => {
          const { org, stage, review } = await withGift(true);
          const hold = { ...disputed(15_000), created: began };

          const { id } = await giving.dispute(org, stage, {
            ...hold,
            status: "prevented",
            at: prevented,
          });

          await giving.dispute(org, stage, { ...hold, id, at: began });

          const accepted = await giving.dispute(org, stage, {
            ...hold,
            id,
            at: january2,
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
                happened_at: new Date(january2),
                applied_happened_at: new Date(january2),
              },
            ],
          });
        });
      });

      async function effectiveSteps(org: Books) {
        const { rows } = await db.query(
          `SELECT kind, event_id, happened_at FROM private.effective_gift_dispute_steps
            WHERE tenant_id = $1 ORDER BY step`,
          [org.tenant],
        );

        return readRows(rows);
      }

      async function disputesFrom(org: Books, from: string | null) {
        const { rows } = await db.query(
          `SELECT status, opened_on::text, last_change_on::text
             FROM private.accounting_gift_disputes($1, $2, $3)`,
          [org.tenant, org.entity, from],
        );

        return readRows(rows);
      }

      const withdrawn = (...days: string[]) => ({
        status: "under_review",
        balance_transactions: days.map((day) => ({
          amount: -4000,
          created: secondsAt(day),
        })),
      });

      it("counts a loss before the opening that staff settled as already recorded, though Giving worked off a later one", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift(false);
          const hold = { ...disputed(4000), at: began, created: began };
          const { id } = await giving.dispute(org, stage, hold);
          const lost = { ...hold, id, status: "lost" };
          await giving.dispute(org, stage, { ...lost, at: january2 });
          await giving.dispute(org, stage, {
            ...hold,
            id,
            status: "won",
            at: january3,
          });

          const { event } = await giving.dispute(org, stage, {
            ...lost,
            at: prevented,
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
            { kind: "lost", event_id: event, happened_at: new Date(prevented) },
            { kind: "won_after_loss", happened_at: new Date(january3) },
          ]);
          await expect(stagedAt(org, stage.donation, OPENING)).resolves.toEqual(
            [{ amount: 6000 }],
          );
        });
      });

      const december21 = `${year - 1}-12-21T12:00:00Z`;

      it.each([
        ["only that withdrawal", [january3], began],
        [
          "the withdrawal of the first hold too",
          [december21, january3],
          december21,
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
              created: secondsAt(began),
            };

            const tell = (told: JsonObject, at: string) =>
              reports.dispute(gift, { ...hold, ...told }, secondsAt(at));

            await tell({}, began);
            const calledOff = await tell({ status: "prevented" }, prevented);
            await tell({}, january2);
            const proof = await tell(withdrawn(...days), LATER);
            await changesSince(org, OPENING);
            await expect(effectiveSteps(org)).resolves.toMatchObject([
              { kind: "opened", happened_at: new Date(first) },
              {
                kind: "called_off",
                event_id: calledOff.id,
                happened_at: new Date(prevented),
              },
              {
                kind: "opened",
                event_id: proof.id,
                happened_at: new Date(january3),
              },
            ]);
            await expect(disputesFrom(org, null)).resolves.toMatchObject([
              { status: "open", opened_on: january3.slice(0, 10) },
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
            created: secondsAt(began),
          };

          const tell = (told: JsonObject, at: string) =>
            reports.dispute(gift, { ...hold, ...told }, secondsAt(at));

          await tell({ status: "prevented" }, prevented);
          await tell({}, january2);
          const proof = await tell(withdrawn(january3), LATER);
          await changesSince(org, OPENING);
          await expect(effectiveSteps(org)).resolves.toMatchObject([
            {
              kind: "opened",
              event_id: proof.id,
              happened_at: new Date(january3),
            },
          ]);
          await expect(disputesFrom(org, null)).resolves.toMatchObject([
            { opened_on: january3.slice(0, 10) },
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
            created: secondsAt(began),
          };

          const tell = (told: JsonObject, at: string) =>
            reports.dispute(gift, { ...hold, ...told }, secondsAt(at));

          await tell({}, began);
          await tell({ status: "prevented" }, prevented);
          await tell(withdrawn(january2), december21);
          await expect(changesSince(org, OPENING)).resolves.toEqual([
            { changed: true },
          ]);
          await expect(disputesFrom(org, OPENING)).resolves.toEqual([
            {
              status: "closed",
              opened_on: january2.slice(0, 10),
              last_change_on: prevented.slice(0, 10),
            },
          ]);
          await expect(
            changesSince(org, january3.slice(0, 10)),
          ).resolves.toEqual([{ changed: false }]);
          await expect(opening(org)).resolves.toMatchObject(CHANGED);
        });
      });

      it("dates the last call-off of a reopened dispute from the first report of it", async () => {
        await inTx(db, async () => {
          const { org, tell } = await heldGift();
          await tell("prevented", prevented);
          await tell("needs_response", january2);
          await tell("prevented", LATER);
          const sooner = await tell("prevented", january3);
          await changesSince(org, OPENING);
          await expect(effectiveSteps(org)).resolves.toMatchObject([
            { kind: "opened", happened_at: new Date(began) },
            { kind: "called_off", happened_at: new Date(prevented) },
            { kind: "opened", happened_at: new Date(january2) },
            {
              kind: "called_off",
              event_id: sooner.event,
              happened_at: new Date(january3),
            },
          ]);
        });
      });

      it.each([january2, FIRST_MOMENT])(
        "carries nothing between a prevention and a reopening at %s, and refuses the later change",
        async (at) => {
          await inTx(db, async () => {
            const { org, tell, review } = await heldGift();
            await tell("prevented", prevented);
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
          await tell("prevented", prevented);
          await tell("needs_response", prevented);
          await tell("prevented", LAST_MOMENT_BEFORE);
          await tell("needs_response", LAST_MOMENT_BEFORE);
          await tell("under_review", january2);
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

      it.each([
        ["without a prevention", false],
        ["after a prevention", true],
      ] as const)(
        "ignores a repeated loss predating the hold %s",
        async (_when, reopened) => {
          await inTx(db, async () => {
            const { tell, giftsBefore } = await heldGift(
              reopened ? began : january2,
            );

            if (reopened) {
              await tell("prevented", prevented);
              await tell("needs_response", january2);
            }

            await tell("lost", january3);
            await tell("won", LATER);
            await tell("lost", LAST_MOMENT_BEFORE);
            await expect(giftsBefore()).resolves.toEqual([10_000]);
            await tell("won", january2);
            await expect(giftsBefore()).resolves.toEqual([10_000]);
          });
        },
      );

      it.each([false, true])(
        "never restores a gift before the loss (older win delivered first %s)",
        async (olderFirst) => {
          await inTx(db, async () => {
            const { org, tell, giftsBefore } = await heldGift();
            const loss = await tell("lost", january2);

            const first = await tell(
              "won",
              olderFirst ? LAST_MOMENT_BEFORE : january3,
            );

            const second = await tell(
              "won",
              olderFirst ? january3 : LAST_MOMENT_BEFORE,
            );

            await expect(giftsBefore()).resolves.toEqual([10_000]);
            await role(db, null);

            const effective = await db.query(
              `SELECT kind, event_id, applied_event_id, happened_at
                 FROM private.effective_gift_dispute_steps
                WHERE tenant_id = $1 AND step > 1 ORDER BY step`,
              [org.tenant],
            );

            expect(effective.rows).toEqual([
              {
                kind: "lost",
                event_id: loss.event,
                applied_event_id: loss.event,
                happened_at: new Date(january2),
              },
              {
                kind: "won_after_loss",
                event_id: olderFirst ? second.event : first.event,
                applied_event_id: first.event,
                happened_at: new Date(january3),
              },
            ]);
          });
        },
      );

      it("keeps the reversal when its only loss report predates the accepted hold", async () => {
        await inTx(db, async () => {
          const { tell, giftsBefore } = await heldGift();
          await tell("lost", GIVEN);
          await tell("won", january2);
          await expect(giftsBefore()).resolves.toEqual([]);
        });
      });

      it("keeps an immediate loss despite a later ignored open message", async () => {
        await inTx(db, async () => {
          const { org, stage, giftsBefore } = await withGift(true);
          const lost = { ...disputed(15_000, "lost"), at: began };
          const { id } = await giving.dispute(org, stage, lost);
          await giving.dispute(org, stage, {
            ...lost,
            id,
            status: "under_review",
            at: january2,
          });
          await giving.dispute(org, stage, {
            ...lost,
            id,
            status: "won",
            at: january3,
          });
          await expect(giftsBefore()).resolves.toEqual([]);
        });
      });

      it.each([
        ["since the opening", FIRST_MOMENT, CHANGED],
        ["before it", LAST_MOMENT_BEFORE, APPLIED],
      ] as const)(
        "that the provider called off %s gave its money back on that day",
        async (_name, at, answer) => {
          await inTx(db, async () => {
            const { org, stage } = await withGift(true);
            const { id } = await giving.dispute(org, stage, disputed(1000));
            await giving.dispute(org, stage, {
              ...disputed(1000, "prevented"),
              id,
              at,
            });
            await expect(opening(org)).resolves.toMatchObject(answer);
          });
        },
      );

      it("that the provider prevented before it became one held no money", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift(true);
          await giving.dispute(org, stage, {
            ...disputed(1000, "prevented"),
            at: FIRST_MOMENT,
          });
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      });

      it.each(["lost", "won"])(
        "was %s on the day the provider first said so, whichever message Giving worked off first",
        async (status) => {
          await inTx(db, async () => {
            const { org, stage, giftsBefore } = await withGift(true);
            const { id } = await giving.dispute(org, stage, disputed(1000));
            const ended = { ...disputed(1000, status), id, created: EARLY };

            const applied = await giving.dispute(org, stage, {
              ...ended,
              at: LATER,
            });

            const earlier = await giving.dispute(org, stage, {
              ...ended,
              at: LAST_MOMENT_BEFORE,
            });

            await role(db, null);

            const history = await db.query(
              `select s.kind,s.event_id,extract(epoch from s.happened_at)::int as at
                 from private.effective_gift_dispute_steps s
                where s.tenant_id=$1 and s.step=2`,
              [org.tenant],
            );

            expect(history.rows).toEqual([
              {
                kind: status,
                event_id: earlier.event,
                at: secondsAt(LAST_MOMENT_BEFORE),
              },
            ]);
            expect(applied.event).not.toBe(earlier.event);
            await expect(giftsBefore()).resolves.toEqual([
              status === "lost" ? 9000 : 10_000,
            ]);
            await expect(opening(org)).resolves.toMatchObject(APPLIED);
          });
        },
      );

      it("was lost on that day for a gift that isn't posted too", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift(false);
          const { id } = await giving.dispute(org, stage, disputed(1000));
          const lost = { ...disputed(1000, "lost"), id, created: EARLY };
          await giving.dispute(org, stage, { ...lost, at: LATER });
          await giving.dispute(org, stage, { ...lost, at: LAST_MOMENT_BEFORE });
          await role(db, null);
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [org.tenant],
          );

          const { rows } = await db.query(
            "SELECT amount::int FROM private.accounting_staged_gifts_left($1, $2, $3, ARRAY[$4]::uuid[])",
            [org.tenant, org.entity, OPENING, stage.donation],
          );

          expect(rows).toEqual([{ amount: 9000 }]);
        });
      });

      it.each(["warning_needs_response", "warning_under_review"])(
        "that is only an inquiry stops nothing while its message waits: %s",
        async (status) => {
          await inTx(db, async () => {
            const { org, stage } = await withGift(true);

            for (const at of [EARLY, LATER]) {
              await giving.dispute(org, stage, {
                ...disputed(1000, status),
                at,
                worked: false,
              });
            }

            await withoutGift(org, disputed(1000, status));
            await expect(opening(org)).resolves.toMatchObject(APPLIED);
          });
        },
      );
    });

    describe("a dispute of a payment that Core has no gift for", () => {
      it.each(["lost", "won", "prevented"])(
        "stops the opening, once Giving gave up, only while the provider holds the money: %s",
        async (status) => {
          await inTx(db, async () => {
            const { org } = await withGift(true);
            const { id } = await abandoned(org, disputed(1000));
            await db.query("SAVEPOINT held");
            await expect(opening(org)).resolves.toMatchObject(INCOMPLETE);
            await db.query("ROLLBACK TO SAVEPOINT held");
            const ended = { ...disputed(1000, status), id };
            await db.query("SAVEPOINT unended");
            await abandoned(org, { ...ended, at: FIRST_MOMENT });
            await expect(opening(org)).resolves.toMatchObject(INCOMPLETE);
            await db.query("ROLLBACK TO SAVEPOINT unended");
            await abandoned(org, { ...ended, at: LAST_MOMENT_BEFORE });
            await expect(findingsOf(db, org, [])).resolves.toEqual([
              { reason: "lines_missing" },
            ]);
            await saved(db, org, simple(org.fund), { attested: true });
            await expect(opening(org)).resolves.toMatchObject(APPLIED);
          });
        },
      );

      it("isn't ended by the end of another one", async () => {
        await inTx(db, async () => {
          const { org } = await withGift(true);
          await abandoned(org, disputed(1000));
          await abandoned(org, {
            ...disputed(1000, "won"),
            at: LAST_MOMENT_BEFORE,
          });
          await expect(opening(org)).resolves.toMatchObject(INCOMPLETE);
        });
      });
    });

    describe("what the comparison with the provider found", () => {
      type Item = {
        kind: "refund" | "dispute";
        status: string;
        created: string;
        id?: string;
        cents?: number;
      };

      async function compared(
        org: Books,
        pi: string,
        { kind, status, created, id, cents = 1000 }: Item,
      ) {
        await role(db, null);

        const { rows } = await db.query(
          "SELECT id FROM public.payment_provider_accounts WHERE tenant_id = $1 AND provider_account_id = $2",
          [org.tenant, org.account],
        );

        const item: JsonObject = {
          id:
            id ??
            `${kind === "refund" ? "re" : "dp"}_${randomUUID().replaceAll("-", "")}`,
          object: kind,
          status,
          amount: cents,
          currency: "usd",
          payment_intent: pi,
          created: secondsAt(created),
          ...(kind === "dispute" && { livemode: false }),
        };

        const answer = await giving.machine(
          "select public.compare_provider_reversals($1,$2::jsonb) r",
          [
            readRowId(rows[0]),
            JSON.stringify({
              kind,
              items: [item],
              complete: true,
              next_cursor: null,
              listed_at: Date.now() / 1000,
              created_gte: secondsAt(GIVEN),
              starting_after: null,
            }),
          ],
        );

        await role(db, null);

        return readRows(z.array(z.unknown()).parse(answer.opened)).map(
          (found) => ({
            kind: readText(found.kind),
            id: readText(found.case_id),
          }),
        );
      }

      const settle = async (org: Books, found: string) => {
        outcomeOf(
          await asCaller(
            db,
            org.admin,
            "select public.resolve_parked_provider_work('event_case',$1,0,'abandon','Reviewed at the provider',true) r",
            [found],
          ),
        );
        await role(db, null);
      };

      it.each([
        ["refund", "succeeded", LAST_MOMENT_BEFORE],
        ["refund", "succeeded", FIRST_MOMENT],
        ["dispute", "needs_response", LAST_MOMENT_BEFORE],
        ["dispute", "needs_response", FIRST_MOMENT],
        ["dispute", "won", LAST_MOMENT_BEFORE],
      ] as const)(
        "stops the opening until somebody settles it, as nobody can say when the money moved: a %s that is %s, made at %s",
        async (kind, status, created) => {
          await inTx(db, async () => {
            const { org, stage } = await withGift(true);

            const [found] = await compared(org, stage.pi, {
              kind,
              status,
              created,
            });

            expect(found?.kind).toBe(`${kind}_missing_in_core`);
            await db.query("SAVEPOINT found");
            await expect(opening(org)).resolves.toEqual(UNFINISHED);
            await db.query("ROLLBACK TO SAVEPOINT found");
            await expect(
              findingsOf(db, org, [
                carried(BANK, org.fund, 100),
                carried(HELD, org.fund, -100, {
                  gift_reference: stage.donation,
                }),
              ]),
            ).resolves.toEqual([{ reason: "gift_change_unfinished", line: 2 }]);
            await saved(db, org, simple(org.fund), { attested: true });
            await settle(org, readText(found?.id));
            await expect(opening(org)).resolves.toMatchObject(APPLIED);
          });
        },
      );

      it.each([
        ["refund", "succeeded", "failed"],
        ["dispute", "won", "lost"],
      ] as const)(
        "stops it too when a %s that Core has as %s is %s at the provider",
        async (kind, recorded, status) => {
          await inTx(db, async () => {
            const { org, stage } = await withGift(true);

            const { id } = await giving[kind](org, stage, {
              status: recorded,
              cents: 1000,
              at: LAST_MOMENT_BEFORE,
            });

            const found = await compared(org, stage.pi, {
              kind,
              status,
              id,
              created: LAST_MOMENT_BEFORE,
            });

            expect(found).toMatchObject([{ kind: `${kind}_mismatch` }]);
            await expect(opening(org)).resolves.toEqual(UNFINISHED);
          });
        },
      );

      it("stops nothing for an inquiry, which holds no money", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift(true);

          const found = await compared(org, stage.pi, {
            kind: "dispute",
            status: "warning_needs_response",
            created: FIRST_MOMENT,
          });

          expect(found).toHaveLength(1);
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      });
    });
  },
);
