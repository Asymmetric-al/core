import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import {
  append,
  atCommit,
  covered,
  onAccount,
  onControl,
} from "../issue-1140/occurrences-harness";
import { readRowId } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { liveBalanceKit } from "./live-balance-harness";
import { source } from "./support-sources-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1144 live support from Giving — late links",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const {
      activity,
      dueGifts,
      expectExactEntries,
      figures,
      firstLine,
      flush,
      history,
      kinds,
      kit,
      onLine,
      retry,
      roundTrip,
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

    it("holds only the arrival of a move to an unlinked fund and credits it when linked", () =>
      inTx(db, async () => {
        const { A, admin, link, post, x, y } = await setup();
        await start();
        const target = await addFund(db, A, "Destination");
        const { gift } = await post();
        await kit.correct(admin, gift, "fund_correction", {
          lineId: await firstLine(gift),
          fundId: target,
        });
        await flush();
        await expect(work(gift)).resolves.toEqual([
          { reason: "no_link", last_error_code: null },
        ]);
        await expect(figures(A.tenant)).resolves.toContainEqual({
          support_assignment_id: y,
          cents: "0",
          pending: 0,
        });

        const unlinked = await db.query(
          "SELECT * FROM private.unlinked_field_account_gifts($1,$2,'usd')",
          [A.tenant, A.entity],
        );

        expect(unlinked.rows).toEqual([
          { gift_count: "1", amount_minor: "10000" },
        ]);
        await expect(retry(gift)).resolves.toEqual({
          result: { outcome: "no_link" },
        });
        await expect(retry(gift)).resolves.toEqual({ result: null });
        await link(x, source("fund", target));
        expect(
          (
            await db.query(
              "SELECT * FROM private.unlinked_field_account_gifts($1,$2,'usd')",
              [A.tenant, A.entity],
            )
          ).rows,
        ).toEqual([{ gift_count: "0", amount_minor: "0" }]);
        await expect(figures(A.tenant)).resolves.toEqual(
          expect.arrayContaining([
            { support_assignment_id: x, cents: "0", pending: 1 },
            { support_assignment_id: y, cents: "0", pending: 0 },
          ]),
        );
        await retry(gift);
        await expect(work(gift)).resolves.toEqual([]);
        await expect(figures(A.tenant)).resolves.toContainEqual({
          support_assignment_id: x,
          cents: "10000",
          pending: 0,
        });
      }));

    it("counts a newly assignable gift once and keeps its settled sibling out of pending", () =>
      inTx(db, async () => {
        const { A, admin, link, x, y } = await setup();
        await start();
        const first = await addFund(db, A, "First project");
        const second = await addFund(db, A, "Second project");

        const staged = await kit.stage(A, admin, {
          lines: [
            { amount: 10_000, fund: A.fund },
            { amount: 1000, fund: first },
            { amount: 2000, fund: second },
          ],
        });

        const gift = (await kit.approve(staged)).posted_gift_id;
        await flush();
        await expect(work(gift)).resolves.toEqual([
          { reason: "no_link", last_error_code: null },
        ]);
        await link(x, source("fund", first), source("fund", second));
        await expect(figures(A.tenant)).resolves.toEqual(
          expect.arrayContaining([
            { support_assignment_id: x, cents: "0", pending: 1 },
            { support_assignment_id: y, cents: "10000", pending: 0 },
          ]),
        );
        await retry(gift);
        await expect(work(gift)).resolves.toEqual([]);
        await expect(figures(A.tenant)).resolves.toEqual(
          expect.arrayContaining([
            { support_assignment_id: x, cents: "3000", pending: 0 },
            { support_assignment_id: y, cents: "10000", pending: 0 },
          ]),
        );
      }));

    it.each([
      ["without a link", "no_link", "'2000-01-01'"],
      ["from before the start", "needs_opening", "now() + interval '1 day'"],
    ])(
      "asks about a gift %s once more and then monthly, until a link wakes it",
      (_gift, reason, startedAt) =>
        inTx(db, async () => {
          const { A, link, post, x } = await setup();
          const target = await addFund(db, A, "Waiting for a link");
          await start(startedAt);
          const { gift } = await post(10_000, target);
          await expect(retry(gift)).resolves.toEqual({
            result: { outcome: reason },
          });

          const { rows } = await db.query(
            `SELECT next_attempt - attempted_at = interval '30 days' AS monthly
             FROM private.field_account_gift_work WHERE posted_gift_id=$1`,
            [gift],
          );

          expect(rows).toEqual([{ monthly: true }]);
          await expect(dueGifts()).resolves.not.toContain(gift);
          await start();
          await link(x, source("fund", target));
          await expect(dueGifts()).resolves.toContain(gift);
          await expect(retry(gift)).resolves.toEqual({
            result: { outcome: "settled" },
          });
          await expect(figures(A.tenant)).resolves.toContainEqual({
            support_assignment_id: x,
            cents: "10000",
            pending: 0,
          });
        }),
    );

    it("wakes a waiting gift to a missionary at that missionary's first link", () =>
      inTx(db, async () => {
        const { A, admin, link, x } = await setup();
        const missionary = await addMissionary(db, A, "Linked Later");
        const other = await addMissionary(db, A, "Never Linked");
        await start();

        const waitingFor = async (person: string) => {
          const staged = await kit.stage(A, admin, {
            lines: [{ amount: 2000, missionary: person }],
          });

          const gift = (await kit.approve(staged)).posted_gift_id;
          await flush();
          await expect(retry(gift)).resolves.toEqual({
            result: { outcome: "no_link" },
          });

          return gift;
        };

        const gift = await waitingFor(missionary);
        const unlinked = await waitingFor(other);

        await expect(dueGifts()).resolves.not.toContain(gift);
        await link(x, source("missionary", missionary));

        const due = await dueGifts();

        expect(due).toContain(gift);
        expect(due).not.toContain(unlinked);
      }));

    it("wakes a gift for a link saved 28 days ago when no recovery ran since", () =>
      inTx(db, async () => {
        const { A, link, post, x } = await setup();
        const target = await addFund(db, A, "Linked long ago");
        await start();
        const { gift } = await post(1000, target);
        await expect(retry(gift)).resolves.toEqual({
          result: { outcome: "no_link" },
        });
        await link(x, source("fund", target));
        await flush();
        await db.query(
          "ALTER TABLE private.field_support_sources DISABLE TRIGGER field_support_sources_no_mutate",
        );
        await db.query(
          `UPDATE private.field_support_sources
              SET recorded_at = clock_timestamp() - interval '28 days'
            WHERE tenant_id = $1 AND fund_id = $2`,
          [A.tenant, target],
        );
        await db.query(
          `UPDATE private.field_account_gift_work
              SET attempted_at = clock_timestamp() - make_interval(days => $2),
                  next_attempt = clock_timestamp() + make_interval(days => 30 - $2)
            WHERE posted_gift_id = $1`,
          [gift, 29],
        );
        await expect(dueGifts()).resolves.toContain(gift);
        await db.query(
          `UPDATE private.field_account_gift_work
              SET attempted_at = clock_timestamp() - make_interval(days => $2),
                  next_attempt = clock_timestamp() + make_interval(days => 30 - $2)
            WHERE posted_gift_id = $1`,
          [gift, 27],
        );
        await expect(dueGifts()).resolves.not.toContain(gift);
      }));

    it("takes a gift that can be placed before any number of older gifts without a link", () =>
      inTx(db, async () => {
        const { A, link, post, x } = await setup();
        const general = await addFund(db, A, "General fund");
        const linked = await addFund(db, A, "Linked later");
        const target = await addFund(db, A, "Busy link");
        await start();
        const waiting = await post(1000, general);
        const alsoWaiting = await post(1000, general);
        const woken = await post(1000, linked);
        const busy = await post(1000, target);
        await db.query(
          "UPDATE private.field_account_gift_work SET reason='link_busy' WHERE posted_gift_id=$1",
          [busy.gift],
        );
        await link(x, source("fund", linked));
        const order = await dueGifts();

        const ours = new Set(
          [waiting, alsoWaiting, woken, busy].map(({ gift }) => gift),
        );

        expect(order.filter((gift) => ours.has(gift))).toEqual([
          woken.gift,
          busy.gift,
          waiting.gift,
          alsoWaiting.gift,
        ]);
      }));

    it("reads a balance without working through gifts that no linked target touches", () =>
      inTx(db, async () => {
        const { A, post, x, y } = await setup();
        await start();
        await post();
        const other = await addFund(db, A, "General fund");
        const { gift } = await post(5000, other);
        await expect(work(gift)).resolves.toEqual([
          { reason: "no_link", last_error_code: null },
        ]);
        await db.query(`CREATE OR REPLACE FUNCTION private.field_account_line_changes(p_tenant_id uuid, p_gift_id uuid)
        RETURNS TABLE (ordinal bigint, kind text, happened timestamptz, line_id uuid,
          account_id uuid, minor bigint, coverage jsonb, provider_kind text, provider_source text)
        LANGUAGE plpgsql STABLE SET search_path='' AS $$ BEGIN RAISE EXCEPTION 'worked through %', p_gift_id; END $$`);
        await expect(figures(A.tenant)).resolves.toEqual(
          expect.arrayContaining([
            { support_assignment_id: x, cents: "0", pending: 0 },
            { support_assignment_id: y, cents: "10000", pending: 0 },
          ]),
        );
      }));

    it("credits the full held arrival before its refund and covers each transfer leg once", () =>
      inTx(db, async () => {
        const { A, admin, link, post, x } = await setup();
        await start();
        const target = await addFund(db, A, "Waiting for a link");
        const { gift, staged } = await post();
        await kit.correct(admin, gift, "fund_correction", {
          lineId: await firstLine(gift),
          fundId: target,
        });
        await flush();
        await kit.event(staged, "refund", "succeeded", 1000);
        await flush();
        await expect(history(gift)).resolves.toEqual([
          { kind: "gift", cents: 10_000, facts: 1 },
          { kind: "gift_moved", cents: -10_000, facts: 1 },
        ]);
        await link(x, source("fund", target));
        await retry(gift);
        await retry(gift);
        await expect(history(gift)).resolves.toEqual([
          { kind: "gift", cents: 10_000, facts: 1 },
          { kind: "gift_moved", cents: -10_000, facts: 1 },
          { kind: "gift_moved", cents: 10_000, facts: 2 },
          { kind: "gift_reversal", cents: -1000, facts: 1 },
        ]);
        await expectExactEntries(gift);
        await expect(work(gift)).resolves.toEqual([]);
        await expect(figures(A.tenant)).resolves.toContainEqual({
          support_assignment_id: x,
          cents: "9000",
          pending: 0,
        });
      }));

    it("finishes both uncovered legs when a late first link resolves a round trip to the same account", () =>
      inTx(db, async () => {
        const { A, link, y, target, gift, line, day, outbound, back, refund } =
          await roundTrip(false);

        await link(y, source("fund", target));
        const reversal = await refund();
        await retry(gift);
        await retry(gift);
        await expect(work(gift)).resolves.toEqual([]);
        await expect(figures(A.tenant)).resolves.toContainEqual({
          support_assignment_id: y,
          cents: "9000",
          pending: 0,
        });
        const credited = onLine(y, line);
        await expect(activity(gift)).resolves.toEqual([
          credited(day, "gift", 10_000, -10_000, `line:${line}`),
          credited(day, "gift_moved", -10_000, 10_000, `${outbound}:from`),
          credited(
            day,
            "gift_moved",
            10_000,
            -10_000,
            `${back}:to`,
            `successor:${back}`,
          ),
          credited(
            day,
            "gift_moved",
            10_000,
            -10_000,
            `${outbound}:to`,
            `successor:${outbound}`,
          ),
          credited(day, "gift_moved", -10_000, 10_000, `${back}:from`),
          credited(day, "gift_reversal", -1000, 1000, `${reversal}/${line}`),
        ]);
        await expectExactEntries(gift);
      }));

    it("wakes a held intermediate fund after the line has returned, with no further Giving write", () =>
      inTx(db, async () => {
        const {
          A,
          link,
          x,
          y,
          target,
          gift,
          line,
          day,
          outbound,
          back,
          early,
        } = await roundTrip(true);

        await expect(retry(gift)).resolves.toEqual({
          result: { outcome: "no_link" },
        });
        await expect(retry(gift)).resolves.toEqual({ result: null });
        await link(x, source("fund", target));
        await expect(figures(A.tenant)).resolves.toEqual(
          expect.arrayContaining([
            { support_assignment_id: x, cents: "0", pending: 1 },
            { support_assignment_id: y, cents: "9000", pending: 0 },
          ]),
        );
        await role(db, "service_role");

        const due = await db.query(
          "SELECT gift_id FROM public.due_field_account_gifts(100) WHERE gift_id=$1",
          [gift],
        );

        expect(due.rows).toEqual([{ gift_id: gift }]);
        await expect(retry(gift)).resolves.toEqual({
          result: { outcome: "settled" },
        });
        await expect(retry(gift)).resolves.toEqual({ result: null });
        await expect(work(gift)).resolves.toEqual([]);
        await expect(figures(A.tenant)).resolves.toEqual(
          expect.arrayContaining([
            { support_assignment_id: x, cents: "0", pending: 0 },
            { support_assignment_id: y, cents: "9000", pending: 0 },
          ]),
        );
        const original = onLine(y, line);
        const held = onLine(x, line);
        await expect(activity(gift)).resolves.toEqual([
          original(day, "gift", 10_000, -10_000, `line:${line}`),
          original(day, "gift_moved", -10_000, 10_000, `${outbound}:from`),
          original(
            day,
            "gift_moved",
            9000,
            -9000,
            `${back}:to`,
            `successor:${back}`,
          ),
          held(
            day,
            "gift_moved",
            10_000,
            -10_000,
            `${outbound}:to`,
            `successor:${outbound}`,
          ),
          held(day, "gift_reversal", -1000, 1000, `${early}/${line}`),
          held(day, "gift_moved", -9000, 9000, `${back}:from`),
        ]);
        await expectExactEntries(gift);
      }));

    it.each(["early", "late"] as const)(
      "recovers both the origin and intermediate history when the first link comes %s",
      (order) =>
        inTx(db, async () => {
          const {
            A,
            link,
            x,
            y,
            origin,
            target,
            gift,
            line,
            day,
            outbound,
            back,
            early,
          } = await roundTrip(true, order);

          const held = onLine(x, line);
          const final = onLine(y, line);

          const arrival = final(
            day,
            "gift_moved",
            9000,
            -9000,
            `${back}:to`,
            `successor:${back}`,
          );

          const effects = [
            held(
              day,
              "gift_moved",
              10_000,
              -10_000,
              `${outbound}:to`,
              `successor:${outbound}`,
            ),
            held(day, "gift_reversal", -1000, 1000, `${early}/${line}`),
            held(day, "gift_moved", -9000, 9000, `${back}:from`),
          ];

          const initial =
            order === "late"
              ? [{ kind: "gift_moved", cents: 9000, facts: 2 }]
              : [
                  { kind: "gift_moved", cents: 10_000, facts: 2 },
                  { kind: "gift_reversal", cents: -1000, facts: 1 },
                  { kind: "gift_moved", cents: -9000, facts: 3 },
                  { kind: "gift_moved", cents: 9000, facts: 3 },
                ];

          await expect(history(gift)).resolves.toEqual(initial);
          await expect(retry(gift)).resolves.toEqual({
            result: { outcome: "no_link" },
          });
          await expect(retry(gift)).resolves.toEqual({ result: null });

          if (order === "late") {
            await link(x, source("fund", target));
          }

          await expect(figures(A.tenant)).resolves.toEqual(
            expect.arrayContaining([
              {
                support_assignment_id: x,
                cents: "0",
                pending: order === "late" ? 1 : 0,
              },
              { support_assignment_id: y, cents: "9000", pending: 0 },
            ]),
          );
          await expect(retry(gift)).resolves.toEqual({
            result: order === "late" ? { outcome: "no_link" } : null,
          });
          await expect(retry(gift)).resolves.toEqual({ result: null });
          await expect(activity(gift, order === "early")).resolves.toEqual(
            expect.arrayContaining([arrival, ...effects]),
          );
          await link(y, source("fund", origin));
          await expect(retry(gift)).resolves.toEqual({
            result: { outcome: "settled" },
          });
          await expect(retry(gift)).resolves.toEqual({ result: null });
          await expect(work(gift)).resolves.toEqual([]);
          const all = await activity(gift, order === "early");
          expect(all).toHaveLength(6);
          expect(all).toEqual(
            expect.arrayContaining([
              arrival,
              ...effects,
              final(day, "gift", 10_000, -10_000, `line:${line}`),
              final(day, "gift_moved", -10_000, 10_000, `${outbound}:from`),
            ]),
          );
          await expectExactEntries(gift);
          await expect(figures(A.tenant)).resolves.toEqual(
            expect.arrayContaining([
              { support_assignment_id: x, cents: "0", pending: 0 },
              { support_assignment_id: y, cents: "9000", pending: 0 },
            ]),
          );
        }),
    );

    it("requires the matched arrival, destination and successor before an uncounted line can support an account", () =>
      inTx(db, async () => {
        const { A, admin, post, x, y } = await setup();
        await start();
        const origin = await addFund(db, A, "Unassigned origin");
        const { gift } = await post(10_000, origin);
        const line = await firstLine(gift);

        await db.query(
          "ALTER TABLE private.field_account_occurrences ADD CONSTRAINT hold_move CHECK(kind<>'gift_moved') NOT VALID",
        );

        const move = await kit.correct(admin, gift, "fund_correction", {
          lineId: line,
          fundId: A.fund,
        });

        await flush();
        await db.query(
          "ALTER TABLE private.field_account_occurrences DROP CONSTRAINT hold_move",
        );
        const successor = readRowId(move);

        const { rows } = await db.query<{ id: string }>(
          "SELECT id FROM public.posted_gift_entries WHERE posted_gift_id=$1 AND source_key=$2",
          [gift, `${successor}:to`],
        );

        const arrival = covered(line, readRowId(rows[0]), "entry");
        const both = [arrival, covered(line, successor, "successor")];

        const credit = async (
          assignment: string,
          facts: typeof both,
          kind = "gift_moved",
        ) => {
          const account = readRowId(
            (
              await db.query(
                "SELECT id FROM private.field_accounts WHERE support_assignment_id=$1",
                [assignment],
              )
            ).rows[0],
          );

          return await atCommit(db, () =>
            append(db, A, {
              gift,
              kind,
              coverage: facts,
              entries: [
                onAccount(account, line, 10_000),
                onControl(line, -10_000),
              ],
            }),
          );
        };

        await expect(credit(x, both)).resolves.toBe(
          "field_account_line_uncounted",
        );
        await expect(credit(y, [arrival])).resolves.toBe(
          "field_account_line_uncounted",
        );
        await expect(credit(y, both, "gift")).resolves.toBe(
          "field_account_line_uncounted",
        );
        await expect(history(gift)).resolves.toEqual([]);
        await expect(retry(gift)).resolves.toEqual({
          result: { outcome: "no_link" },
        });
        await expect(history(gift)).resolves.toEqual([
          { kind: "gift_moved", cents: 10_000, facts: 2 },
        ]);
      }));

    it.each(["unlinked", "stopped"] as const)(
      "preserves an amount correction on an initially %s origin under the first link rule",
      (state) =>
        inTx(db, async () => {
          const { A, admin, post, link, x, y } = await setup();
          const origin = await addFund(db, A, "Earlier purpose");

          if (state === "stopped") {
            await link(x, source("fund", origin));
            await link(null, source("fund", origin, 1));
          }

          await start();
          const { gift, staged } = await post(10_000, origin);
          const line = await firstLine(gift);

          const corrected = readRowId(
            await kit.correct(admin, gift, "amount_correction", {
              amountCents: 9000,
            }),
          );

          await flush();
          await kit.correct(admin, gift, "fund_correction", {
            lineId: line,
            fundId: A.fund,
          });
          await flush();
          await kit.event(staged, "refund", "succeeded", 1000);
          await flush();

          const final = [
            { kind: "gift_moved", cents: 9000, facts: 2 },
            { kind: "gift_reversal", cents: -1000, facts: 1 },
          ];

          await expect(history(gift)).resolves.toEqual(final);
          await expect(retry(gift)).resolves.toEqual({
            result: state === "unlinked" ? { outcome: "no_link" } : null,
          });
          await link(x, source("fund", origin, state === "unlinked" ? 0 : 2));
          await expect(retry(gift)).resolves.toEqual({
            result: state === "unlinked" ? { outcome: "settled" } : null,
          });
          await expect(retry(gift)).resolves.toEqual({ result: null });
          await expect(work(gift)).resolves.toEqual([]);

          const recovered = [
            { kind: "gift", cents: 10_000, facts: 1 },
            { kind: "gift_correction", cents: -1000, facts: 2 },
            { kind: "gift_moved", cents: -9000, facts: 1 },
          ];

          await expect(history(gift)).resolves.toEqual(
            state === "unlinked" ? [...final, ...recovered] : final,
          );

          const correction = await db.query(
            `SELECT c.posted_gift_line_id AS line FROM private.field_account_coverage c
             JOIN private.field_account_occurrences o ON o.id=c.occurrence_id
            WHERE o.posted_gift_id=$1 AND o.kind='gift_correction'
              AND c.source_kind='successor' AND c.source_id=$2`,
            [gift, corrected],
          );

          expect(correction.rows).toEqual(
            state === "unlinked" ? [{ line }] : [],
          );
          await expect(figures(A.tenant)).resolves.toEqual(
            expect.arrayContaining([
              { support_assignment_id: x, cents: "0", pending: 0 },
              { support_assignment_id: y, cents: "8000", pending: 0 },
            ]),
          );
        }),
    );

    it("counts pending on both the holder and destination of a refused transfer", () =>
      inTx(db, async () => {
        const { A, admin, post, link, x, y } = await setup();
        const target = await addFund(db, A, "Another assignment");
        await link(x, source("fund", target));
        await start();
        await db.query(
          "ALTER TABLE private.field_account_occurrences ADD CONSTRAINT hold_move CHECK(kind<>'gift_moved') NOT VALID",
        );

        const { gift } = await post();
        await kit.correct(admin, gift, "fund_correction", {
          lineId: await firstLine(gift),
          fundId: target,
        });
        await flush();
        await expect(work(gift)).resolves.toEqual([
          { reason: "error", last_error_code: "23514" },
        ]);
        await expect(figures(A.tenant)).resolves.toEqual(
          expect.arrayContaining([
            { support_assignment_id: x, cents: "0", pending: 1 },
            { support_assignment_id: y, cents: "10000", pending: 1 },
          ]),
        );
        await db.query(
          "ALTER TABLE private.field_account_occurrences DROP CONSTRAINT hold_move",
        );
        await expect(retry(gift)).resolves.toEqual({
          result: { outcome: "settled" },
        });
        await expect(retry(gift)).resolves.toEqual({ result: null });
        await expectExactEntries(gift);
        await expect(figures(A.tenant)).resolves.toEqual(
          expect.arrayContaining([
            { support_assignment_id: x, cents: "10000", pending: 0 },
            { support_assignment_id: y, cents: "0", pending: 0 },
          ]),
        );
      }));

    it("retains each missing arrival across more moves and respects a prospective stop", () =>
      inTx(db, async () => {
        const { A, admin, link, x, y, post } = await setup();
        const first = await addFund(db, A, "First stop");
        const second = await addFund(db, A, "Second stop");
        const stopped = await addFund(db, A, "Stopped");
        await link(x, source("fund", stopped));
        await link(null, source("fund", stopped, 1));
        await start();
        const { gift } = await post();
        const lineId = await firstLine(gift);

        for (const fundId of [first, second, stopped, A.fund]) {
          await kit.correct(admin, gift, "fund_correction", { lineId, fundId });
          await flush();
        }

        await expect(retry(gift)).resolves.toEqual({
          result: { outcome: "no_link" },
        });
        await link(y, source("fund", stopped, 2));
        await expect(retry(gift)).resolves.toEqual({ result: null });
        await link(y, source("fund", second));
        await expect(retry(gift)).resolves.toEqual({
          result: { outcome: "no_link" },
        });
        await link(x, source("fund", first));
        await expect(retry(gift)).resolves.toEqual({
          result: { outcome: "settled" },
        });
        await expect(retry(gift)).resolves.toEqual({ result: null });
        await expect(work(gift)).resolves.toEqual([]);
        await expect(history(gift)).resolves.toEqual([
          { kind: "gift", cents: 10_000, facts: 1 },
          { kind: "gift_moved", cents: -10_000, facts: 1 },
          { kind: "gift_moved", cents: 10_000, facts: 2 },
          { kind: "gift_moved", cents: 10_000, facts: 2 },
          { kind: "gift_moved", cents: -10_000, facts: 1 },
          { kind: "gift_moved", cents: 10_000, facts: 2 },
          { kind: "gift_moved", cents: -10_000, facts: 1 },
        ]);
      }));

    it("uses the gift-time link, ignores anonymity and same-account moves and labels a later refund correctly", () =>
      inTx(db, async () => {
        const { A, admin, x, y, link, post } = await setup();
        const fund = await addFund(db, A, "Another project");

        await link(y, source("fund", fund));
        await start();
        const { gift, staged } = await post();

        await kit.correct(admin, gift, "anonymity_correction", {
          anonymous: true,
        });
        await flush();
        await kit.correct(admin, gift, "amount_correction", {
          amountCents: 9000,
        });
        await flush();
        await kit.correct(admin, gift, "fund_correction", {
          lineId: await firstLine(gift),
          fundId: fund,
        });
        await flush();
        await link(x, source("fund", fund, 1));
        await kit.event(staged, "refund", "succeeded", 1000);
        await flush();
        await expect(work(gift)).resolves.toEqual([]);
        await expect(kinds(gift)).resolves.toEqual([
          "gift",
          "gift_correction",
          "gift_reversal",
        ]);
        await expect(figures(A.tenant)).resolves.toContainEqual({
          support_assignment_id: y,
          cents: "8000",
          pending: 0,
        });
      }));
  },
);
