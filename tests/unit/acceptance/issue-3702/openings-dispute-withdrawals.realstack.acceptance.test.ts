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
import { secondsAt } from "./openings-harness";
import {
  JANUARY_2,
  LAST_YEAR,
  providerDaysKit,
} from "./openings-provider-days-harness";
import { reference } from "./settle-message-harness";

const DECEMBER = (day: number) =>
  `${LAST_YEAR}-12-${String(day).padStart(2, "0")}T12:00:00Z`;

const JANUARY = (day: number) =>
  `${LAST_YEAR + 1}-01-${String(day).padStart(2, "0")}T12:00:00Z`;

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
            created: secondsAt(DECEMBER(20)),
            status,
            ...more,
          },
          secondsAt(at),
        );

      const days = async () => {
        await changesSince(org, `${LAST_YEAR + 1}-01-01`);

        return (await effectiveSteps(org)).map((step) => [
          readText(step.kind),
          step.happened_at,
        ]);
      };

      return { org, tell, days };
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
        await tell("needs_response", DECEMBER(20));
        await tell("prevented", DECEMBER(22));
        await tell("needs_response", DECEMBER(21), taking("txn_1", JANUARY_2));
        await tell("needs_response", JANUARY(10));

        const reopened = [
          step("opened", DECEMBER(20)),
          step("called_off", DECEMBER(22)),
          step("opened", JANUARY(10)),
        ];

        await expect(days()).resolves.toEqual(reopened);
        await expect(disputesFrom(org, null)).resolves.toMatchObject([
          { status: "open", opened_on: JANUARY(10).slice(0, 10) },
        ]);
        await expect(heldOn(org, JANUARY(5).slice(0, 10))).resolves.toEqual([]);
        await expect(heldOn(org, JANUARY(11).slice(0, 10))).resolves.toEqual([
          { disputed: 4000 },
        ]);
        await tell("under_review", JANUARY(12), taking("txn_1", JANUARY_2));
        await tell("prevented", JANUARY(20), taking("txn_1", JANUARY_2));
        await expect(days()).resolves.toEqual([
          ...reopened,
          step("called_off", JANUARY(20)),
        ]);
      });
    });

    it.each(["lost", "won"])(
      "moves no hold by a withdrawal first told of when nothing was open: called off, then %s",
      async (status) => {
        await inTx(db, async () => {
          const { tell, days } = await told();
          await tell("needs_response", DECEMBER(20));
          await tell("prevented", DECEMBER(22));
          await tell(status, JANUARY(15), taking("txn_1", JANUARY(10)));
          await expect(days()).resolves.toEqual([
            step("opened", DECEMBER(20)),
            step("called_off", DECEMBER(22)),
            step(status, JANUARY(15)),
          ]);
        });
      },
    );

    it("gives a withdrawal of the second of the prevention, first told of by the reopening, to the new hold", async () => {
      await inTx(db, async () => {
        const { tell, days } = await told();
        await tell("needs_response", DECEMBER(20));
        await tell("prevented", JANUARY(5));
        await tell("needs_response", JANUARY(6), taking("txn_1", JANUARY(5)));
        await expect(days()).resolves.toEqual([
          step("opened", DECEMBER(20)),
          step("called_off", JANUARY(5)),
          step("opened", JANUARY(5)),
        ]);
      });
    });

    it("goes by the corrected day of a prevention before a reopening, and shows that day", async () => {
      await inTx(db, async () => {
        const { tell, days } = await told();
        await tell("needs_response", DECEMBER(20));
        await tell("prevented", JANUARY(10));
        const sooner = await tell("prevented", JANUARY(5));
        await tell("needs_response", JANUARY(11), taking("txn_1", JANUARY(7)));
        await expect(days()).resolves.toEqual([
          step("opened", DECEMBER(20)),
          step("called_off", JANUARY(5)),
          step("opened", JANUARY(7)),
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
            { amount: -4000, created: secondsAt(JANUARY_2) },
          ],
        };

        await tell("needs_response", DECEMBER(21), nameless);
        await tell("prevented", DECEMBER(22), nameless);
        await tell("needs_response", JANUARY(10), nameless);
        await expect(days()).resolves.toEqual([
          step("opened", DECEMBER(20)),
          step("called_off", DECEMBER(22)),
          step("opened", JANUARY(10)),
        ]);
      });
    });

    it("keeps the first of two holds from beginning after its end when the provider also dates its money later", async () => {
      await inTx(db, async () => {
        const { org, tell, days } = await told();
        await tell("needs_response", DECEMBER(20), taking("txn_1", JANUARY_2));
        await tell("prevented", DECEMBER(22));
        await expect(days()).resolves.toEqual([
          step("opened", DECEMBER(20)),
          step("called_off", DECEMBER(22)),
        ]);
        await expect(
          changesSince(org, `${LAST_YEAR + 1}-01-01`),
        ).resolves.toEqual([{ changed: true }]);
        await expect(
          changesSince(org, JANUARY(3).slice(0, 10)),
        ).resolves.toEqual([{ changed: false }]);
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
      const statuses = ["needs_response"];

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

      const start = secondsAt(DECEMBER(1));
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

        return { status, at, balance_transactions: [...listed] };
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

    it("never lets a hold begin after its end or overlap another, in any order of reports, and rebuilds the same steps", async () => {
      await inTx(db, async () => {
        const { org, stage } = await withGift(true);
        const gift = { A: org, pi: stage.pi };
        const wrong: unknown[] = [];
        let reopened = 0;

        for (let seed = 1; seed <= HISTORIES; seed += 1) {
          await db.query("SAVEPOINT one_history");
          const id = reference("dp");
          const sent = history(seed * 7919);

          for (const { at, ...report } of sent) {
            await reports.dispute(
              gift,
              { id, amount: 4000, created: secondsAt(DECEMBER(1)), ...report },
              at,
            );
          }

          await changesSince(org, `${LAST_YEAR + 1}-01-01`);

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

          if ([backwards, inverted, rebuilt].some((count) => count !== 0)) {
            wrong.push({ seed, found, sent });
          }

          await db.query("ROLLBACK TO SAVEPOINT one_history");
        }

        expect(wrong.slice(0, 2)).toEqual([]);
        expect(reopened).toBeGreaterThan(HISTORIES / 4);
      });
    });
  },
);
