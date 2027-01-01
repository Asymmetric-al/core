import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { OPENING } from "./native-books-answers";
import { noonFromOpening } from "./openings-disputes-harness";
import { secondsAt } from "./openings-harness";
import { SECOND_DAY, providerDaysKit } from "./openings-provider-days-harness";
import { reference } from "./settle-message-harness";

const HISTORIES = 60;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: which hold of a dispute a withdrawal belongs to",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const { withGift, reports, changesSince, disputesFrom, effectiveSteps } =
      providerDaysKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const taking = (id: string, at: string) => ({
      balance_transactions: [{ id, amount: -4000, created: secondsAt(at) }],
    });

    async function defer(
      gift: { A: Books; pi: string },
      { at, ...report }: JsonObject & { at: number },
    ) {
      const id = await reports.send(
        gift,
        "charge.dispute.updated",
        { object: "dispute", amount: 4000, ...report },
        { created: at },
      );

      await db.query(
        `UPDATE public.stripe_connect_events SET processing_status = 'deferred', updated_at = clock_timestamp(),
                processing_outcome = '{"outcome": "needs_review"}' WHERE id = $1`,
        [id],
      );

      return id;
    }

    async function told() {
      const { org, stage } = await withGift(true);
      const gift = { A: org, pi: stage.pi };
      const id = reference("dp");

      const tell = (status: string, at: string, more: JsonObject = {}) =>
        reports.dispute(
          gift,
          {
            id,
            amount: 4000,
            created: secondsAt(noonFromOpening(-12)),
            status,
            ...more,
          },
          secondsAt(at),
        );

      const wait = (status: string, at: string, more: JsonObject = {}) =>
        defer(gift, { id, status, at: secondsAt(at), ...more });

      const settledBy = async (event: string) => {
        const { rows } = await db.query(
          "SELECT processing_outcome ->> 'reconciled_by' AS by FROM public.stripe_connect_events WHERE id = $1",
          [event],
        );

        return readRow(rows[0]).by;
      };

      const days = async () => {
        await changesSince(org, OPENING);

        return (await effectiveSteps(org)).map((step) => [
          readText(step.kind),
          step.happened_at,
        ]);
      };

      return { org, tell, wait, settledBy, days };
    }

    const step = (kind: string, at: string) => [kind, new Date(at)];

    async function heldOn(org: Books, day: string) {
      const { rows } = await db.query(
        `SELECT disputed::int FROM private.native_package_disputes($1, $2,
           jsonb_build_object('opening_date', $3::text, 'currency', 'usd', 'package', '{"lines": []}'::jsonb))`,
        [org.tenant, org.entity, day],
      );

      return readRows(rows);
    }

    it("leaves a withdrawal first told of before the prevention with the hold of that time, though it is dated later", async () => {
      await inTx(db, async () => {
        const { org, tell, days } = await told();
        await tell("needs_response", noonFromOpening(-12));
        await tell("prevented", noonFromOpening(-10));
        await tell(
          "needs_response",
          noonFromOpening(-11),
          taking("txn_1", SECOND_DAY),
        );
        await tell("needs_response", noonFromOpening(9));

        const reopened = [
          step("opened", noonFromOpening(-12)),
          step("called_off", noonFromOpening(-10)),
          step("opened", noonFromOpening(9)),
        ];

        await expect(days()).resolves.toEqual(reopened);
        await expect(disputesFrom(org, null)).resolves.toMatchObject([
          { status: "open", opened_on: noonFromOpening(9).slice(0, 10) },
        ]);
        await expect(
          heldOn(org, noonFromOpening(4).slice(0, 10)),
        ).resolves.toEqual([]);
        await expect(
          heldOn(org, noonFromOpening(10).slice(0, 10)),
        ).resolves.toEqual([{ disputed: 4000 }]);
        await tell(
          "under_review",
          noonFromOpening(11),
          taking("txn_1", SECOND_DAY),
        );
        await tell(
          "prevented",
          noonFromOpening(19),
          taking("txn_1", SECOND_DAY),
        );
        await expect(days()).resolves.toEqual([
          ...reopened,
          step("called_off", noonFromOpening(19)),
        ]);
      });
    });

    it.each(["lost", "won"])(
      "moves no hold by a withdrawal first told of when nothing was open: called off, then %s",
      async (status) => {
        await inTx(db, async () => {
          const { tell, days } = await told();
          await tell("needs_response", noonFromOpening(-12));
          await tell("prevented", noonFromOpening(-10));
          await tell(
            status,
            noonFromOpening(14),
            taking("txn_1", noonFromOpening(9)),
          );
          await expect(days()).resolves.toEqual([
            step("opened", noonFromOpening(-12)),
            step("called_off", noonFromOpening(-10)),
            step(status, noonFromOpening(14)),
          ]);
        });
      },
    );

    it("gives a withdrawal of the second of the prevention, first told of by the reopening, to the new hold", async () => {
      await inTx(db, async () => {
        const { tell, days } = await told();
        await tell("needs_response", noonFromOpening(-12));
        await tell("prevented", noonFromOpening(4));
        await tell(
          "needs_response",
          noonFromOpening(5),
          taking("txn_1", noonFromOpening(4)),
        );
        await expect(days()).resolves.toEqual([
          step("opened", noonFromOpening(-12)),
          step("called_off", noonFromOpening(4)),
          step("opened", noonFromOpening(4)),
        ]);
      });
    });

    it("goes by the corrected day of a prevention before a reopening, and shows that day", async () => {
      await inTx(db, async () => {
        const { tell, days } = await told();
        await tell("needs_response", noonFromOpening(-12));
        await tell("prevented", noonFromOpening(9));
        const sooner = await tell("prevented", noonFromOpening(4));
        await tell(
          "needs_response",
          noonFromOpening(10),
          taking("txn_1", noonFromOpening(6)),
        );
        await expect(days()).resolves.toEqual([
          step("opened", noonFromOpening(-12)),
          step("called_off", noonFromOpening(4)),
          step("opened", noonFromOpening(6)),
        ]);

        const { rows } = await db.query(
          "SELECT 1 FROM private.effective_gift_dispute_steps WHERE event_id = $1 AND kind = 'called_off'",
          [sooner.id],
        );

        expect(rows).toHaveLength(1);
      });
    });

    it("counts a withdrawal without an ID once, by its time and amount", async () => {
      await inTx(db, async () => {
        const { tell, days } = await told();

        const nameless = {
          balance_transactions: [
            { amount: -4000, created: secondsAt(SECOND_DAY) },
          ],
        };

        await tell("needs_response", noonFromOpening(-11), nameless);
        await tell("prevented", noonFromOpening(-10), nameless);
        await tell("needs_response", noonFromOpening(9), nameless);
        await expect(days()).resolves.toEqual([
          step("opened", noonFromOpening(-12)),
          step("called_off", noonFromOpening(-10)),
          step("opened", noonFromOpening(9)),
        ]);
      });
    });

    it("keeps the first of two holds from beginning after its end when the provider also dates its money later", async () => {
      await inTx(db, async () => {
        const { org, tell, days } = await told();
        await tell(
          "needs_response",
          noonFromOpening(-12),
          taking("txn_1", SECOND_DAY),
        );
        await tell("prevented", noonFromOpening(-10));
        await expect(days()).resolves.toEqual([
          step("opened", noonFromOpening(-12)),
          step("called_off", noonFromOpening(-10)),
        ]);
        await expect(changesSince(org, OPENING)).resolves.toEqual([
          { changed: true },
        ]);
        await expect(
          changesSince(org, noonFromOpening(2).slice(0, 10)),
        ).resolves.toEqual([{ changed: false }]);
      });
    });

    it.each([
      ["of the second of the prevention", -12, -7],
      ["from before the prevention", -17, -16],
    ])(
      "keeps a report %s that waited until the prevention out of the next hold",
      async (_when, at, taken) => {
        await inTx(db, async () => {
          const { org, tell, wait, settledBy, days } = await told();
          await tell("needs_response", noonFromOpening(-22));
          await tell("prevented", noonFromOpening(-20));

          const listed = taking("txn_1", noonFromOpening(taken));

          const waited = await wait(
            "needs_response",
            noonFromOpening(at),
            listed,
          );

          const prevention = await tell("prevented", noonFromOpening(-12));
          await tell("needs_response", noonFromOpening(9), listed);
          await expect(settledBy(waited)).resolves.toBe(prevention.id);
          expect((await days()).at(-1)).toEqual(
            step("opened", noonFromOpening(9)),
          );
          await expect(
            heldOn(org, noonFromOpening(4).slice(0, 10)),
          ).resolves.toEqual([]);
          await expect(
            heldOn(org, noonFromOpening(10).slice(0, 10)),
          ).resolves.toEqual([{ disputed: 4000 }]);
        });
      },
    );

    it("dates a hold by the reopening that waited until a later report of it", async () => {
      await inTx(db, async () => {
        const { org, tell, wait, settledBy, days } = await told();
        await tell("needs_response", noonFromOpening(-12));
        await tell("prevented", noonFromOpening(-10));

        const waited = await wait(
          "needs_response",
          noonFromOpening(4),
          taking("txn_1", noonFromOpening(3)),
        );

        const reopening = await tell(
          "needs_response",
          noonFromOpening(9),
          taking("txn_1", noonFromOpening(3)),
        );

        await expect(settledBy(waited)).resolves.toBe(reopening.id);
        await expect(days()).resolves.toEqual([
          step("opened", noonFromOpening(-12)),
          step("called_off", noonFromOpening(-10)),
          step("opened", noonFromOpening(3)),
        ]);
        await expect(
          heldOn(org, noonFromOpening(4).slice(0, 10)),
        ).resolves.toEqual([{ disputed: 4000 }]);
      });
    });

    it("gives the withdrawal of a hold that Giving never saw, between two preventions, to no other hold", async () => {
      await inTx(db, async () => {
        const { tell, wait, settledBy, days } = await told();
        await tell("needs_response", noonFromOpening(-22));
        await tell("prevented", noonFromOpening(-12));

        const listed = taking("txn_1", noonFromOpening(-9));

        const missed = await wait(
          "needs_response",
          noonFromOpening(-8),
          listed,
        );

        const prevention = await tell("prevented", noonFromOpening(-4), listed);
        await tell("needs_response", noonFromOpening(9), listed);
        await expect(settledBy(missed)).resolves.toBe(prevention.id);
        await expect(days()).resolves.toEqual([
          step("opened", noonFromOpening(-22)),
          step("called_off", noonFromOpening(-12)),
          step("opened", noonFromOpening(9)),
        ]);
      });
    });

    it.each([
      ["the later first", [-12, -17]],
      ["the earlier first", [-17, -12]],
    ])(
      "ends what came before the first step at the earliest of its preventions, %s",
      async (_order, preventions) => {
        await inTx(db, async () => {
          const { tell, days } = await told();

          for (const day of preventions) {
            await tell("prevented", noonFromOpening(day));
          }

          await tell(
            "needs_response",
            noonFromOpening(-10),
            taking("txn_1", noonFromOpening(-14)),
          );
          await expect(days()).resolves.toEqual([
            step("opened", noonFromOpening(-14)),
          ]);
        });
      },
    );

    it("shows in the effective steps that the shares of a step are unknown", async () => {
      await inTx(db, async () => {
        const { org, tell } = await told();
        await tell("needs_response", noonFromOpening(-12));
        await db.query(
          "SET CONSTRAINTS ALL IMMEDIATE; ALTER TABLE private.gift_dispute_steps DISABLE TRIGGER USER",
        );

        const marks = async () => {
          const { rows } = await db.query(
            "SELECT shares_unknown FROM private.effective_gift_dispute_steps WHERE tenant_id = $1",
            [org.tenant],
          );

          return readRows(rows);
        };

        await expect(marks()).resolves.toEqual([{ shares_unknown: false }]);
        await db.query(
          "UPDATE private.gift_dispute_steps SET shares_unknown = TRUE, line_shares = NULL WHERE tenant_id = $1",
          [org.tenant],
        );
        await expect(marks()).resolves.toEqual([{ shares_unknown: true }]);
      });
    });

    function dice(seed: number) {
      let state = seed;

      return (sides: number) => {
        state = (state * 48_271) % 2_147_483_647;

        return state % sides;
      };
    }

    function history(seed: number) {
      const roll = dice(seed);
      const before = roll(3) ? 0 : 1 + roll(3);

      const statuses = [
        ...Array.from({ length: before }, () => "prevented"),
        "needs_response",
      ];

      for (let reopened = roll(3); reopened >= 0; reopened -= 1) {
        statuses.push(
          ...(roll(2) ? ["under_review"] : []),
          "prevented",
          ...(roll(3) ? ["needs_response"] : []),
        );
      }

      if (roll(2)) {
        statuses.push(
          ...(roll(2) ? ["lost", "won"] : [roll(2) ? "won" : "lost"]),
        );
      }

      const start = secondsAt(noonFromOpening(-31));
      let at = start;
      const listed: { id?: string; amount: number; created: number }[] = [];

      const sent = statuses.map((status) => {
        at += roll(4) * 43_200;

        if (roll(2)) {
          listed.push({
            ...(roll(4) && { id: `txn_${listed.length}` }),
            amount: -4000,
            created: Math.max(start, at + (roll(9) - 4) * 86_400),
          });
        }

        const waits = !["prevented", "won"].includes(status) && roll(2) === 0;

        const lists = status !== "prevented" || roll(2) === 0;

        return {
          status,
          at,
          waits,
          balance_transactions: lists ? [...listed] : [],
        };
      });

      const arrived = sent.slice(roll(4) ? 0 : 1);

      for (let moves = roll(4); moves > 0; moves -= 1) {
        const [late] = arrived.splice(roll(arrived.length), 1);

        if (late) {
          arrived.splice(roll(arrived.length + 1), 0, late);
        }
      }

      const repeated = arrived[roll(arrived.length)];

      return repeated ? [...arrived, repeated] : arrived;
    }

    async function misdated(org: Books) {
      const { rows } = await db.query(
        `WITH told AS MATERIALIZED (
           SELECT e.id, e.raw_payload #>> '{data,object,status}' AS status, e.event_created_at AS at,
                  COALESCE(by.updated_at, e.updated_at) AS seen, by.id IS NOT NULL AS waited,
                  e.raw_payload #> '{data,object,balance_transactions}' AS listed
             FROM public.stripe_connect_events AS e
             LEFT JOIN public.stripe_connect_events AS by
               ON by.id = (e.processing_outcome ->> 'reconciled_by')::uuid
            WHERE e.tenant_id = $1 AND e.processing_status = 'processed'
         ), taken AS (
           SELECT DISTINCT ON (key) to_timestamp((c ->> 'created')::bigint) AS day, t.at, t.seen,
                  t.status <> 'prevented' AS open
             FROM told AS t CROSS JOIN LATERAL jsonb_array_elements(t.listed) AS c
            CROSS JOIN LATERAL (SELECT COALESCE(c -> 'id', c -> 'created') AS key) AS k
            ORDER BY key, t.at, t.seen, t.id
         ), hold AS (
           SELECT s.step, s.happened_at AS day, o.at, o.seen, p.at AS freed_at, p.seen AS freed_seen,
                  CASE WHEN s.step > 1 THEN lag(s.happened_at) OVER (ORDER BY s.step) ELSE (
                    SELECT min(f.at) FROM told AS f
                     WHERE f.status = 'prevented' AND f.at <= p.at AND NOT EXISTS (
                       SELECT 1 FROM told AS n
                        WHERE n.status IN ('needs_response', 'under_review') AND NOT n.waited
                          AND n.at > f.at AND (n.at, n.seen) < (p.at, p.seen))) END AS ended,
                  s.kind = 'opened' AND k.after_close AS again
             FROM private.effective_gift_dispute_steps AS s
             JOIN private.gift_dispute_steps AS k USING (tenant_id, gift_dispute_id, step)
             JOIN told AS o ON o.id = s.applied_event_id
             LEFT JOIN LATERAL (
               SELECT f.at, f.seen FROM told AS f
                WHERE f.status = 'prevented' AND (f.at, f.seen) < (o.at, o.seen)
                ORDER BY f.at DESC, f.seen DESC LIMIT 1) AS p ON TRUE
            WHERE s.tenant_id = $1
         ), own AS (
           SELECT h.step, h.day AS begins, h.ended, t.day FROM hold AS h JOIN taken AS t
               ON (t.at, t.seen) > (h.freed_at, h.freed_seen) AND (t.open OR (t.at, t.seen) >= (h.at, h.seen))
            WHERE h.again
         )
         SELECT (SELECT count(*) FROM hold AS h WHERE h.again AND h.day <> h.at
                    AND NOT EXISTS (SELECT 1 FROM own WHERE own.step = h.step AND own.day = h.day))::int AS borrowed,
                (SELECT count(*) FROM own WHERE day > ended AND day < begins)::int AS missed,
                (SELECT count(*) FROM told WHERE waited)::int AS waited,
                (SELECT count(*) FROM hold WHERE again AND step = 1)::int AS freed_before`,
        [org.tenant],
      );

      return readRow(rows[0]);
    }

    it("never lets a hold begin after its end or overlap another, in any order of reports, and rebuilds the same steps", async () => {
      await inTx(db, async () => {
        const { org, stage } = await withGift(true);
        const gift = { A: org, pi: stage.pi };
        const wrong: unknown[] = [];
        let reopened = 0;
        let waited = 0;
        let freedBefore = 0;

        for (let seed = 1; seed <= HISTORIES; seed += 1) {
          await db.query("SAVEPOINT one_history");
          const id = reference("dp");
          const sent = history(seed * 7919);

          for (const { at, waits, ...report } of sent) {
            if (waits) {
              await defer(gift, { id, at, ...report });
              continue;
            }

            await reports.dispute(
              gift,
              {
                id,
                amount: 4000,
                created: secondsAt(noonFromOpening(-31)),
                ...report,
              },
              at,
            );
          }

          await changesSince(org, OPENING);

          const { rows } = await db.query(
            `WITH step AS (
               SELECT s.step, s.kind, s.happened_at,
                      lag(s.happened_at) OVER (ORDER BY s.step) AS before
                 FROM private.effective_gift_dispute_steps AS s WHERE s.tenant_id = $1
             )
             SELECT (SELECT count(*) FROM step WHERE kind = 'opened')::int AS holds,
                    (SELECT count(*) FROM step WHERE happened_at < before)::int AS backwards,
                    (SELECT count(*) FROM private.accounting_gift_disputes($1, $2, NULL)
                      WHERE status <> 'open' AND opened_on > last_change_on)::int AS inverted,
                    (SELECT count(*) FROM (
                       SELECT to_jsonb(k) FROM private.gift_dispute_steps AS k WHERE k.tenant_id = $1
                       EXCEPT ALL
                       SELECT to_jsonb(r) FROM public.gift_disputes AS d
                         CROSS JOIN LATERAL private.rebuild_gift_dispute_steps(d) AS r
                        WHERE d.tenant_id = $1) AS other)::int
                    + abs((SELECT count(*) FROM private.gift_dispute_steps AS k WHERE k.tenant_id = $1)
                        - (SELECT count(*) FROM public.gift_disputes AS d
                             CROSS JOIN LATERAL private.rebuild_gift_dispute_steps(d)
                            WHERE d.tenant_id = $1))::int AS rebuilt`,
            [org.tenant, org.entity],
          );

          const [found] = readRows(rows);
          reopened += readInteger(found?.holds) > 1 ? 1 : 0;

          const { backwards, inverted, rebuilt } = readRow(found);
          const dated = await misdated(org);
          const { borrowed, missed } = dated;
          waited += readInteger(dated.waited) > 0 ? 1 : 0;
          freedBefore += readInteger(dated.freed_before);

          if (
            [backwards, inverted, rebuilt, borrowed, missed].some(
              (count) => count !== 0,
            )
          ) {
            wrong.push({ seed, found, dated, sent });
          }

          await db.query("ROLLBACK TO SAVEPOINT one_history");
        }

        expect(wrong.slice(0, 2)).toEqual([]);
        expect(reopened).toBeGreaterThan(HISTORIES / 4);
        expect(waited).toBeGreaterThan(HISTORIES / 5);
        expect(freedBefore).toBeGreaterThan(HISTORIES / 10);
      });
    });
  },
);
