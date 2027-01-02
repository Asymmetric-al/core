import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import { effectsKit } from "../issue-1041/accounting-effects-harness";
import {
  setDirectly,
  settingArguments,
  source,
} from "../issue-1144/support-sources-harness";
import {
  behindTheGuards,
  correctedAt,
  movedTo,
  giftOn,
  refunded,
} from "../issue-1148/support-cycle-gifts";
import {
  balances,
  changedReview,
  change,
  cyclesFor,
  flush,
  give,
  giveLines,
  lineRows,
  link,
  startEntities,
  startEntity,
  startedOrg,
  supportAccount,
} from "../issue-1148/support-cycle-harness";
import { postingKit } from "../issue-2681/donor-giving-posting-harness";
import { readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  caseIds,
  casesOf,
  check,
  checkAndRepair,
  checkpointOf,
  containment,
  damage,
  dayLater,
  forget,
  missedGift,
  occurrenceOf,
  occurrencesOf,
  repairDue,
  setCheckpoint,
  writtenBefore,
} from "./integrity-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

const ENTRIES = "private.field_account_entries";

const LINES = "private.field_account_close_lines";

const DETERMINATIONS = "private.field_account_assessment_determinations";

const AT_ONCE = [
  {
    name: "an entry of a closed gift with another amount, on both sides",
    sql: `UPDATE ${ENTRIES} SET amount_minor = amount_minor * 2 WHERE posted_gift_id = :closed`,
    cause: "occurrence_differs",
    codes: "1:lines,1:totals,coverage_amount",
  },
  {
    name: "an entry of a closed gift with another amount, on one side",
    sql: `UPDATE ${ENTRIES} SET amount_minor = amount_minor + 1 WHERE posted_gift_id = :closed AND side = 'account'`,
    cause: "occurrence_differs",
    codes: "1:lines,occurrence_unbalanced",
  },
  {
    name: "a gift whose coverage is gone, which then looks uncounted too",
    sql: "DELETE FROM private.field_account_coverage WHERE posted_gift_id = :closed",
    cause: "occurrence_differs",
    codes: "gift_missing,occurrence_uncovered",
  },
  {
    name: "a gift that is not closed yet, with another amount",
    sql: `UPDATE ${ENTRIES} SET amount_minor = amount_minor * 2 WHERE posted_gift_id = :open`,
    cause: "occurrence_differs",
    codes: "coverage_amount",
  },
  {
    name: "a gift that is not closed yet, on the account of someone else",
    sql: `UPDATE ${ENTRIES} SET field_account_id = :water WHERE posted_gift_id = :open AND side = 'account'`,
    cause: "entries_changed",
    codes: "entries_changed",
  },
  {
    name: "a closed gift on the account of someone else",
    sql: `UPDATE ${ENTRIES} SET field_account_id = :water WHERE posted_gift_id = :closed AND side = 'account'`,
    cause: "entries_changed",
    codes: "1:lines,entries_changed",
  },
] as const;

const LINE_THAT_SAYS_MORE = `UPDATE ${LINES} SET increase_minor = increase_minor + 100, closing_minor = closing_minor + 100
           WHERE tenant_id = :tenant AND number = 1 AND field_account_id = :ana`;

const REVIEWS = [
  { name: "a review that works every close out again", sees: "NULL" },
  {
    name: "a review that only sees another balance",
    sees: `r.holds := (
             SELECT jsonb_agg(CASE h ->> 'code' WHEN 'earlier_close_differs'
                      THEN h || '{"code":"balance_differs"}' ELSE h END)
               FROM jsonb_array_elements(r.holds) AS h)`,
  },
] as const;

const WITHIN_A_DAY = [
  {
    name: "a line of a close that says more than its gifts",
    sql: LINE_THAT_SAYS_MORE,
    cause: "close_differs",
    subject: "1",
    day: "2026-01-01",
    codes: "1:lines,1:manifest,1:totals,2:continuity",
  },
  {
    name: "a month without its determination",
    sql: `DELETE FROM ${DETERMINATIONS} WHERE tenant_id = :tenant AND number = 2`,
    cause: "close_differs",
    subject: "2",
    day: "2026-02-01",
    codes: "2:assessment",
  },
  {
    name: "a policy that is gone",
    sql: "DELETE FROM private.field_account_assessment_policies WHERE tenant_id = :tenant",
    cause: "policy_missing",
    subject: "",
    day: null,
    codes: "policy_missing",
  },
] as const;

describe.skipIf(!ADMIN_URL)(
  "AL-1150 opens one case for one fault in the books",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const from = "2026-01-01";

    const right = {
      outcome: "checked",
      opened: [],
      cleared: 0,
      rebuilt: false,
      repairable: [],
    };

    const closedTwice = async () => {
      const started = await startedOrg(db, from);
      const { org, ana, water, cycles } = started;
      const closed = await give(db, org, ana.fund, 5000, "2026-01-05");
      await give(db, org, water.fund, 900, "2026-01-06");
      await cycles.closeNext();
      await give(db, org, ana.fund, 300, "2026-01-07");
      await give(db, org, ana.fund, 450, "2026-02-03");
      await cycles.closeNext();
      const open = await give(db, org, ana.fund, 60, "2026-03-04");
      await writtenBefore(db, org.tenant);
      await expect(check(db, org)).resolves.toMatchObject(right);

      return { ...started, closed, open };
    };

    const undone = async (run: () => Promise<void>) => {
      await flush(db);
      await db.query("SAVEPOINT undone");
      await run();
      await db.query("ROLLBACK TO SAVEPOINT undone; RELEASE SAVEPOINT undone");
    };

    const broken = async (
      {
        org,
        ana,
        water,
        closed,
        open,
      }: Awaited<ReturnType<typeof closedTwice>>,
      sql: string,
    ) => {
      const ids = new Map([
        [":closed", closed.gift],
        [":open", open.gift],
        [":tenant", org.tenant],
        [":ana", ana.account],
        [":water", water.account],
      ]);

      await damage(
        db,
        sql.replaceAll(/:[a-z]+/g, (name) => {
          const id = ids.get(name);

          return id ? `'${id}'` : name;
        }),
      );
    };

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("finds a changed gift at the next check, as one case that names what else shows it", () =>
      inTx(db, async () => {
        const world = await closedTwice();
        const { org, ana, water, closed, open } = world;

        for (const { name, sql, cause, codes } of AT_ONCE) {
          await undone(async () => {
            const gift = sql.includes(":open") ? open.gift : closed.gift;
            const occurrence = await occurrenceOf(db, gift);
            await broken(world, sql);

            const first = await check(db, org);
            const again = await check(db, org);
            const single = cause === "occurrence_differs";

            expect({
              name,
              first,
              again,
              cases: await casesOf(db, org.tenant),
            }).toMatchObject({
              name,
              first: { ...right, opened: [cause], complete: true },
              again: { ...right, complete: true },
              cases: [
                {
                  cause,
                  subject: single ? occurrence : "",
                  accounts: single
                    ? [ana.account]
                    : [ana.account, water.account].toSorted(),
                  events: [`opened ${codes}`],
                },
              ],
            });
          });
        }

        await expect(check(db, org)).resolves.toMatchObject({
          ...right,
          complete: false,
        });
        await expect(casesOf(db, org.tenant)).resolves.toEqual([]);
      }));

    it("finds an entry on the account of someone else when only one line of a gift is wrong, and when Giving moved the gift before", () =>
      inTx(db, async () => {
        const org = await effectsKit(db).books({
          ready: false,
          confirmed: false,
        });

        const openedOn = from;
        const ana = await supportAccount(db, org, "Ana and Bo", { openedOn });

        const water = await supportAccount(db, org, "Clean water", {
          first: false,
          openedOn,
        });

        const north = await supportAccount(db, org, "North", {
          first: false,
          openedOn,
        });

        await startEntity(db, org, { from });

        const split = await giveLines(db, org, "2026-01-05", [
          { fund: ana.fund, amount: 1000 },
          { fund: water.fund, amount: 500 },
        ]);

        const moved = await giftOn(db, org, "2026-01-06", [
          { fund: ana.fund, amount: 300 },
        ]);

        const kit = postingKit(db);
        await kit.directCorrections(org.admin);
        await kit.correct(org.admin, moved.gift, "fund_correction", {
          fundId: water.fund,
        });
        await writtenBefore(db, org.tenant);
        await expect(check(db, org)).resolves.toMatchObject(right);

        const changes = [
          { name: "one of two lines", gift: split.gift, minor: 1000 },
          { name: "the way out of a move", gift: moved.gift, minor: -300 },
        ];

        for (const { name, gift, minor } of changes) {
          await undone(async () => {
            await damage(
              db,
              `UPDATE ${ENTRIES} SET field_account_id = $2
                WHERE posted_gift_id = $1 AND side = 'account' AND amount_minor = $3`,
              [gift, north.account, minor],
            );

            const answer = await check(db, org);

            expect({
              name,
              answer,
              cases: await casesOf(db, org.tenant),
            }).toMatchObject({
              name,
              answer: { ...right, opened: ["entries_changed"], complete: true },
              cases: [
                {
                  cause: "entries_changed",
                  accounts: [ana.account, north.account].toSorted(),
                },
              ],
            });
          });
        }
      }));

    it("takes a moved gift and a balance below zero at the end of a cycle for no fault, and still finds a fault beside them", () =>
      inTx(db, async () => {
        const org = await effectsKit(db).books({
          ready: false,
          confirmed: false,
        });

        const openedOn = from;
        const ana = await supportAccount(db, org, "Ana and Bo", { openedOn });

        const water = await supportAccount(db, org, "Clean water", {
          first: false,
          openedOn,
        });

        const north = await supportAccount(db, org, "North", {
          first: false,
          openedOn,
        });

        await startEntity(db, org, { from });
        const cycles = cyclesFor(db, org);

        const moved = await giftOn(db, org, "2026-01-05", [
          { fund: ana.fund, amount: 10_000 },
        ]);

        const other = await giftOn(db, org, "2026-01-06", [
          { fund: north.fund, amount: 500 },
        ]);

        await cycles.closeNext();
        const kit = postingKit(db);
        await kit.directCorrections(org.admin);
        await kit.correct(org.admin, moved.gift, "fund_correction", {
          fundId: water.fund,
        });
        await refunded(db, org, moved, 3000, "2026-02-10");
        await cycles.closeNext();

        await expect(lineRows(db, org.tenant, 2)).resolves.toMatchObject([
          { account: ana.account, closing: "10000" },
          { account: north.account, closing: "500" },
          { account: water.account, closing: "-3000" },
        ]);
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [ana.account]: "0",
          [water.account]: "7000",
          [north.account]: "500",
        });

        await writtenBefore(db, org.tenant);
        await expect(check(db, org)).resolves.toEqual({
          ...right,
          complete: true,
        });
        await expect(casesOf(db, org.tenant)).resolves.toEqual([]);

        await setCheckpoint(
          db,
          org.tenant,
          `sums = sums || '{"${water.account}": "-3000"}'`,
        );
        await expect(check(db, org)).resolves.toMatchObject({
          opened: ["figures_differ"],
          rebuilt: true,
        });
        await expect(
          containment(db, org.tenant, water.account),
        ).resolves.toEqual([]);
        await expect(check(db, org)).resolves.toEqual({
          ...right,
          cleared: 1,
          complete: true,
        });

        await damage(
          db,
          `UPDATE ${ENTRIES} SET field_account_id = $2
            WHERE posted_gift_id = $1 AND side = 'account'`,
          [other.gift, water.account],
        );
        await expect(check(db, org)).resolves.toMatchObject({
          opened: ["entries_changed"],
        });

        for (const { account, causes } of [
          { ...ana, causes: [] },
          { ...north, causes: ["entries_changed"] },
          { ...water, causes: ["entries_changed"] },
        ]) {
          await expect(containment(db, org.tenant, account)).resolves.toEqual(
            causes,
          );
        }
      }));

    it("finds a changed close or a lost policy within a day, as one case for the whole scope", () =>
      inTx(db, async () => {
        const world = await closedTwice();
        const { org } = world;

        for (const { name, sql, cause, subject, day, codes } of WITHIN_A_DAY) {
          await undone(async () => {
            await broken(world, sql);

            const light = await check(db, org);
            await dayLater(db, org.tenant);
            const complete = await check(db, org);
            const again = await check(db, org);

            expect({
              name,
              light,
              complete,
              again,
              cases: await casesOf(db, org.tenant),
            }).toMatchObject({
              name,
              light: { ...right, complete: false },
              complete: { ...right, opened: [cause], complete: true },
              again: { ...right, complete: true },
              cases: [
                {
                  cause,
                  subject,
                  day,
                  accounts: null,
                  events: [`opened ${codes}`],
                },
              ],
            });
          });
        }
      }));

    it("proves every close itself, also an older one that the review no longer works out", () =>
      inTx(db, async () => {
        const world = await closedTwice();
        const { org, closed } = world;
        const later = await give(db, org, world.water.fund, 80, "2026-03-05");

        await undone(async () => {
          await broken(world, LINE_THAT_SAYS_MORE);
          await changedReview(db, "r.holds := '[]'");
          await dayLater(db, org.tenant);
          await expect(check(db, org)).resolves.toMatchObject({
            ...right,
            opened: ["close_differs"],
            complete: true,
          });
          await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
            {
              cause: "close_differs",
              subject: "1",
              events: ["opened 1:lines,1:manifest,1:totals,2:continuity"],
            },
          ]);
        });

        for (const { name, sees } of REVIEWS) {
          await undone(async () => {
            await forget(db, closed.gift);
            await changedReview(db, sees);
            await dayLater(db, org.tenant);

            const answer = await check(db, org);

            expect({
              name,
              answer,
              cases: await casesOf(db, org.tenant),
              held: await containment(db, org.tenant, world.water.account),
            }).toMatchObject({
              name,
              answer: { opened: ["close_differs", "gift_not_counted"] },
              cases: [
                {
                  cause: "close_differs",
                  subject: "1",
                  events: [
                    "opened 1:items,1:lines,1:manifest,1:order,1:totals",
                  ],
                },
                { cause: "gift_not_counted", subject: closed.gift },
              ],
              held: ["close_differs"],
            });
          });
        }

        await expect(occurrencesOf(db, later.gift)).resolves.toEqual([
          `gift 2026-03-05 ${world.water.account} 80`,
        ]);
      }));

    it("opens a case for a gift that every close left out, though each close by itself is right", () =>
      inTx(db, async () => {
        const { org, ana, cycles } = await startedOrg(db, from);
        await give(db, org, ana.fund, 5000, "2026-01-05");
        await cycles.closeNext();
        await give(db, org, ana.fund, 450, "2026-02-03");
        await give(db, org, ana.fund, 60, "2026-03-04");
        await cycles.closeNext();
        const late = await give(db, org, ana.fund, 70, "2026-02-10");
        const elsewhere = await addEntity(db, org.tenant);
        await expect(check(db, org)).resolves.toMatchObject(right);

        await damage(
          db,
          `INSERT INTO private.field_account_ingestion
                  (tenant_id, legal_entity_id, currency, position, occurrence_id, captured_after)
           SELECT o.tenant_id, $2, o.currency, 3, o.id, 2
             FROM private.field_account_occurrences AS o WHERE o.posted_gift_id = $1`,
          [late.gift, elsewhere],
        );
        await dayLater(db, org.tenant);
        await expect(check(db, org)).resolves.toMatchObject({
          ...right,
          opened: ["close_differs"],
          complete: true,
        });
        await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
          { cause: "close_differs", subject: "2", events: ["opened 2:items"] },
        ]);
      }));

    it("opens two cases for two faults, and clears each one with its own proof", () =>
      inTx(db, async () => {
        const world = await closedTwice();
        const { org, closed } = world;

        await broken(
          world,
          `CREATE TEMP TABLE al1150_kept ON COMMIT DROP AS
             SELECT * FROM ${DETERMINATIONS} WHERE tenant_id = :tenant AND number = 2;
           DELETE FROM ${DETERMINATIONS} WHERE tenant_id = :tenant AND number = 2;
           UPDATE ${ENTRIES} SET amount_minor = amount_minor * 2 WHERE posted_gift_id = :closed`,
        );
        await expect(check(db, org)).resolves.toMatchObject({
          opened: ["close_differs", "occurrence_differs"],
        });
        await broken(
          world,
          `INSERT INTO ${DETERMINATIONS} SELECT * FROM al1150_kept`,
        );
        await expect(check(db, org)).resolves.toMatchObject({
          ...right,
          cleared: 1,
        });
        await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
          {
            cause: "close_differs",
            subject: "2",
            events: [
              "opened 1:lines,1:totals,2:assessment",
              "cleared 1:lines,1:totals,2:assessment",
            ],
          },
          {
            cause: "occurrence_differs",
            subject: await occurrenceOf(db, closed.gift),
            events: ["opened 1:lines,1:totals,coverage_amount"],
          },
        ]);
        await broken(
          world,
          `UPDATE ${ENTRIES} SET amount_minor = amount_minor / 2 WHERE posted_gift_id = :closed`,
        );
        await expect(check(db, org)).resolves.toMatchObject({
          ...right,
          cleared: 1,
        });
        await expect(check(db, org)).resolves.toMatchObject(right);
      }));

    it("keeps a kind it does not know and a balance it cannot explain apart from other scopes", () =>
      inTx(db, async () => {
        const { org, ana } = await startedOrg(db, from);
        const other = { ...org, entity: await addEntity(db, org.tenant) };
        await grantAllEntities(db, org.finance);

        const north = await supportAccount(db, other, "North", {
          openedOn: from,
        });

        await startEntities(db, [
          [org, { from }],
          [other, { from }],
        ]);
        const given = await give(db, org, ana.fund, 600, "2026-01-05");
        await give(db, other, north.fund, 40, "2026-01-06");
        await writtenBefore(db, org.tenant);
        await expect(check(db, org)).resolves.toMatchObject(right);
        await expect(check(db, other)).resolves.toMatchObject(right);

        await undone(async () => {
          await db.query(
            "ALTER TABLE private.field_account_occurrences DROP CONSTRAINT field_account_occurrences_kind_check",
          );
          await damage(
            db,
            "UPDATE private.field_account_occurrences SET kind = 'expense' WHERE posted_gift_id = $1",
            [given.gift],
          );
          await dayLater(db, org.tenant);
          await expect(check(db, org)).resolves.toMatchObject({
            opened: ["occurrence_kind_unknown"],
          });
          await expect(check(db, other)).resolves.toMatchObject(right);
        });
        await undone(async () => {
          await damage(
            db,
            `UPDATE ${ENTRIES} AS e
                SET legal_entity_id = a.legal_entity_id, field_account_id = CASE WHEN e.side = 'account' THEN a.id END
               FROM private.field_accounts AS a
              WHERE e.tenant_id = $1 AND abs(e.amount_minor) = 40 AND a.id = $2`,
            [org.tenant, ana.account],
          );
          await dayLater(db, org.tenant);
          await expect(check(db, org)).resolves.toMatchObject({
            opened: ["balance_differs"],
          });
          await expect(check(db, other)).resolves.toMatchObject({
            opened: ["entries_changed"],
          });
        });
      }));

    it("refuses a USD case when the worker was sent for EUR", () =>
      inTx(db, async () => {
        const started = await startedOrg(db, from);
        const { org } = started;
        await missedGift(db, started);
        await check(db, org);
        const [id] = await caseIds(db, org.tenant);
        await expect(
          db.query(
            "SELECT tenant_guard.repair_due_field_account_integrity_case($1,$2,'eur',$3) AS answer",
            [org.tenant, org.entity, id],
          ),
        ).resolves.toMatchObject({
          rows: [{ answer: { outcome: "not_found" } }],
        });
      }));

    it.each([
      { to: "fund", refund: false },
      { to: "fund", refund: true },
      { to: "worker", refund: true },
    ])(
      "uses the link of the $to on the gift day after a December transfer, with a refund: $refund",
      ({ to, refund }) =>
        inTx(db, async () => {
          const { org, ana, water, cycles } = await startedOrg(
            db,
            "2026-11-01",
          );

          const kind = to === "fund" ? "fund" : "missionary";

          const target =
            to === "fund" ? ana.fund : await addMissionary(db, org, "Ana");

          if (to === "worker") {
            await link(db, org, ana.assignment, kind, target);
          }

          const { gift, lines } = await giveLines(
            db,
            org,
            "2026-11-05",
            [
              to === "fund"
                ? { fund: target, amount: 10_000 }
                : { fund: null, missionary: target, amount: 10_000 },
            ],
            "2026-11-05T12:00:00Z",
          );

          await flush(db);
          await setDirectly(
            db,
            org.finance,
            settingArguments(org, water.assignment, [source(kind, target, 1)]),
          );
          const sources = "private.field_support_sources";
          await behindTheGuards(
            db,
            [sources],
            `UPDATE ${sources} SET effective_from='2026-12-01T05:00:00Z',recorded_at='2026-12-01T05:00:00Z' WHERE ${kind}_id=$1 AND version=2`,
            [target],
          );
          await expect(
            db.query(
              `SELECT support_assignment_id FROM ${sources} WHERE ${kind}_id=$1 AND version=2`,
              [target],
            ),
          ).resolves.toMatchObject({
            rows: [{ support_assignment_id: water.assignment }],
          });

          if (refund) {
            await change(
              db,
              org,
              { gift, line: readText(lines[0]) },
              -2500,
              "2026-11-20",
            );
            await flush(db);
          }

          await expect(check(db, org)).resolves.toMatchObject({ opened: [] });
          await cycles.closeNext();
          await expect(lineRows(db, org.tenant, 1)).resolves.toMatchObject([
            { account: ana.account, closing: refund ? "7500" : "10000" },
            { account: water.account, closing: "0" },
          ]);
        }),
    );

    it.each(["first", "light", "restored"])(
      "checks a misplaced December gift outside November on the %s check",
      (mode) =>
        inTx(db, async () => {
          const { org, ana, water } = await startedOrg(db, "2026-11-01");
          await give(db, org, ana.fund, 10_000, "2026-11-05");

          if (mode === "light") {
            await check(db, org);
          }

          const { gift } = await give(db, org, ana.fund, 7000, "2026-12-05");

          if (mode === "restored") {
            await writtenBefore(db, org.tenant);
            await check(db, org);
          }

          const place = async (account: string) =>
            await damage(
              db,
              `UPDATE ${ENTRIES} SET field_account_id=$2 WHERE posted_gift_id=$1 AND side='account'`,
              [gift, account],
            );

          await place(water.account);
          await expect(check(db, org)).resolves.toMatchObject({
            opened: ["entries_changed"],
          });

          if (mode === "restored") {
            await setCheckpoint(
              db,
              org.tenant,
              "through='9000000000000000000'",
            );
          }

          await expect(check(db, org)).resolves.toMatchObject({ cleared: 0 });
          await expect(checkpointOf(db, org.tenant)).resolves.toMatchObject([
            { proved: false },
          ]);

          for (const account of [ana.account, water.account]) {
            await expect(
              containment(db, org.tenant, account),
            ).resolves.toContain("entries_changed");
          }

          await place(ana.account);
          await expect(check(db, org)).resolves.toMatchObject({ cleared: 1 });
          await expect(
            containment(db, org.tenant, ana.account),
          ).resolves.toEqual([]);
        }),
    );

    it.each(["2026-11-10", "2026-12-10"])(
      "names an unreadable waiting refund of %s without losing the review",
      (day) =>
        inTx(db, async () => {
          const org = await effectsKit(db).books({
            ready: false,
            confirmed: false,
          });

          const ana = await supportAccount(db, org, "Ana", {
            openedOn: "2026-11-01",
          });

          await startEntity(db, org, { from: "2026-11-01" });

          const gift = await giftOn(db, org, "2026-11-05", [
            { amount: 10_000, fund: ana.fund },
          ]);

          await flush(db);
          await flush(db);
          await db.query(
            "ALTER TABLE private.field_account_occurrences ADD CONSTRAINT refuse_new CHECK (kind='gift') NOT VALID",
          );
          await refunded(db, org, gift, 2000, day);
          await flush(db);
          await db.query(`ALTER FUNCTION private.field_account_line_changes(uuid,uuid) RENAME TO saved_changes;
        CREATE FUNCTION private.field_account_line_changes(p_tenant_id uuid,p_gift_id uuid)
        RETURNS TABLE (ordinal BIGINT, kind TEXT, happened TIMESTAMPTZ, line_id UUID, account_id UUID, minor BIGINT, coverage JSONB, provider_kind TEXT, provider_source TEXT)
        LANGUAGE plpgsql STABLE SET search_path='' AS $$ BEGIN RAISE EXCEPTION 'unreadable' USING ERRCODE='22003'; END $$`);
          await expect(cyclesFor(db, org).review()).resolves.toMatchObject({
            state: "needs_finance_review",
            holds: [{ code: "gift_error", gifts: [{ giftId: gift.gift }] }],
          });
          await expect(check(db, org)).resolves.toMatchObject({
            opened: ["gift_not_counted"],
          });
          await expect(checkpointOf(db, org.tenant)).resolves.toMatchObject([
            { checked: true, proved: false },
          ]);
        }),
    );

    it.each([
      { mode: "light", given: "2026-10-05", back: "2026-11-10" },
      { mode: "light", given: "2026-11-05", back: "2026-12-10" },
      { mode: "light", given: "2026-10-05", back: "2026-10-10" },
      { mode: "daily", given: "2026-11-05", back: "2026-12-10" },
      { mode: "first", given: "2026-11-05", back: "2026-12-10" },
      { mode: "first", given: "2026-10-05", back: "2026-10-10" },
    ])(
      "finds a gift of $given and its refund of $back on the same wrong account at the $mode check",
      ({ mode, given, back }) =>
        inTx(db, async () => {
          const { org, ana, water, cycles } = await startedOrg(
            db,
            "2026-10-01",
          );

          await give(db, org, ana.fund, 5000, "2026-10-03");

          if (mode !== "first") {
            await check(db, org);
          }

          const gift = await give(db, org, ana.fund, 10_000, given);
          await flush(db);
          await change(db, org, gift, -10_000, back);
          await flush(db);
          const before = await cycles.review();

          const place = async (account: string) =>
            await damage(
              db,
              `UPDATE ${ENTRIES} SET field_account_id=$2 WHERE posted_gift_id=$1 AND side='account'`,
              [gift.gift, account],
            );

          await place(water.account);

          if (mode === "daily") {
            await dayLater(db, org.tenant);
          }

          await expect(check(db, org)).resolves.toMatchObject({
            opened: ["entries_changed"],
          });
          await expect(check(db, org)).resolves.toMatchObject({ cleared: 0 });
          await expect(checkpointOf(db, org.tenant)).resolves.toMatchObject([
            { proved: false },
          ]);

          const closed = await cycles.close(before);
          expect(closed.outcome === "applied").toBe(given > "2026-10-31");

          await expect(cycles.review()).resolves.toMatchObject({
            state: "blocked_by_integrity",
            holds: [{ code: "gift_on_wrong_account", count: 1 }],
          });

          await place(ana.account);
          await expect(check(db, org)).resolves.toMatchObject({ cleared: 1 });
          await expect(checkpointOf(db, org.tenant)).resolves.toMatchObject([
            { proved: true },
          ]);
          await cycles.closeNext();
        }),
    );

    it("holds the next month for a late gift and its late refund on the same wrong account", () =>
      inTx(db, async () => {
        const { org, ana, water, cycles } = await startedOrg(db, "2026-10-01");
        await give(db, org, ana.fund, 5000, "2026-10-03");
        await flush(db);
        await cycles.closeNext();
        const gift = await give(db, org, ana.fund, 10_000, "2026-10-20");
        await flush(db);
        await change(db, org, gift, -10_000, "2026-10-25");
        await flush(db);
        await expect(cycles.review()).resolves.toMatchObject({ holds: [] });

        const place = async (account: string) =>
          await damage(
            db,
            `UPDATE ${ENTRIES} SET field_account_id=$2 WHERE posted_gift_id=$1 AND side='account'`,
            [gift.gift, account],
          );

        await place(water.account);
        await expect(cycles.review()).resolves.toMatchObject({
          holds: [{ code: "gift_on_wrong_account", count: 1 }],
        });
        await place(ana.account);
        await cycles.closeNext();
        await expect(lineRows(db, org.tenant, 2)).resolves.toMatchObject([
          { account: ana.account, closing: "5000" },
          { account: water.account, closing: "0" },
        ]);
      }));

    it.each([
      { equal: "gifts", mode: "light" },
      { equal: "gifts", mode: "daily" },
      { equal: "refunded gifts", mode: "light" },
      { equal: "refunded gifts", mode: "daily" },
      { equal: "shares of one gift", mode: "light" },
      { equal: "shares of one gift", mode: "daily" },
    ])(
      "finds two equal $equal of a closed cycle that changed places at the $mode check, though every total is the same",
      ({ equal, mode }) =>
        inTx(db, async () => {
          const { org, ana, water, cycles } = await startedOrg(
            db,
            "2026-10-01",
          );

          if (equal === "shares of one gift") {
            await giveLines(db, org, "2026-10-05", [
              { amount: 7000, fund: ana.fund },
              { amount: 7000, fund: water.fund },
            ]);
          } else {
            for (const { fund } of [ana, water]) {
              const gift = await give(db, org, fund, 7000, "2026-10-05");

              if (equal === "refunded gifts") {
                await flush(db);
                await change(db, org, gift, -7000, "2026-10-10");
              }
            }
          }

          await writtenBefore(db, org.tenant);
          await cycles.closeNext();
          await expect(check(db, org)).resolves.toEqual({
            ...right,
            complete: true,
          });
          const proved = await checkpointOf(db, org.tenant);

          const changePlaces = async () =>
            await damage(
              db,
              `UPDATE ${ENTRIES} SET field_account_id = CASE field_account_id WHEN $2 THEN $3::uuid ELSE $2 END
                WHERE tenant_id = $1 AND side = 'account'`,
              [org.tenant, ana.account, water.account],
            );

          const totals = await balances(db, org.tenant);
          await changePlaces();
          await expect(balances(db, org.tenant)).resolves.toEqual(totals);

          if (mode === "daily") {
            await dayLater(db, org.tenant);
          }

          await expect(check(db, org)).resolves.toMatchObject({
            complete: true,
            opened: ["entries_changed"],
          });
          await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
            {
              cause: "entries_changed",
              accounts: [ana.account, water.account].toSorted(),
            },
          ]);
          await expect(check(db, org)).resolves.toMatchObject({ cleared: 0 });

          await changePlaces();
          await expect(check(db, org)).resolves.toMatchObject({ cleared: 1 });
          await expect(checkpointOf(db, org.tenant)).resolves.toEqual(proved);
        }),
    );

    it("keeps the case of two wrong entries that cancel while the review stops before its gifts", () =>
      inTx(db, async () => {
        const { org, ana, water } = await startedOrg(db, "2026-10-01");
        const gift = await give(db, org, ana.fund, 10_000, "2026-10-05");
        await flush(db);
        await change(db, org, gift, -10_000, "2026-11-10");
        await flush(db);
        await damage(
          db,
          `UPDATE ${ENTRIES} SET field_account_id=$2 WHERE posted_gift_id=$1 AND side='account'`,
          [gift.gift, water.account],
        );
        await expect(check(db, org)).resolves.toMatchObject({
          opened: ["entries_changed"],
        });
        await db.query(`ALTER FUNCTION private.field_account_opening_faults(uuid,uuid,text,boolean) RENAME TO saved_faults;
          CREATE FUNCTION private.field_account_opening_faults(uuid,uuid,text,boolean)
          RETURNS text[] LANGUAGE sql STABLE SET search_path='' AS $$ SELECT ARRAY['opening_missing'] $$`);
        await expect(check(db, org)).resolves.toMatchObject({
          opened: ["opening_differs"],
          cleared: 0,
        });
      }));

    it("keeps the case of a wrong account while the changes of another gift can't be read", () =>
      inTx(db, async () => {
        const { org, ana, water } = await startedOrg(db, "2026-10-01");
        const wrong = await give(db, org, ana.fund, 7000, "2026-10-05");
        const other = await give(db, org, ana.fund, 10_000, "2026-10-06");

        const place = async (account: string) =>
          await damage(
            db,
            `UPDATE ${ENTRIES} SET field_account_id=$2 WHERE posted_gift_id=$1 AND side='account'`,
            [wrong.gift, account],
          );

        await place(water.account);
        await expect(check(db, org)).resolves.toMatchObject({
          opened: ["entries_changed"],
        });

        await db.query(
          "ALTER TABLE private.field_account_occurrences ADD CONSTRAINT refuse_new CHECK (kind='gift') NOT VALID",
        );
        await change(db, org, other, -2000, "2026-10-10");
        await flush(db);
        await db.query(`ALTER FUNCTION private.field_account_line_changes(uuid,uuid) RENAME TO saved_changes;
          CREATE FUNCTION private.field_account_line_changes(p_tenant_id uuid,p_gift_id uuid)
          RETURNS TABLE (ordinal BIGINT, kind TEXT, happened TIMESTAMPTZ, line_id UUID, account_id UUID, minor BIGINT, coverage JSONB, provider_kind TEXT, provider_source TEXT)
          LANGUAGE plpgsql STABLE SET search_path='' AS $$ BEGIN RAISE EXCEPTION 'unreadable' USING ERRCODE='22003'; END $$`);
        await place(ana.account);
        await expect(check(db, org)).resolves.toMatchObject({
          opened: ["gift_not_counted"],
          cleared: 0,
        });

        await db.query(`DROP FUNCTION private.field_account_line_changes(uuid,uuid);
          ALTER FUNCTION private.saved_changes(uuid,uuid) RENAME TO field_account_line_changes`);
        await expect(check(db, org)).resolves.toMatchObject({ cleared: 1 });
      }));

    it.each(["refund", "move"])(
      "holds a misplaced November gift even when a December %s cancels it",
      (kind) =>
        inTx(db, async () => {
          const org = await effectsKit(db).books({
            ready: false,
            confirmed: false,
          });

          const ana = await supportAccount(db, org, "Ana", {
            openedOn: "2026-11-01",
          });

          const water = await supportAccount(db, org, "Water", {
            first: false,
            openedOn: "2026-11-01",
          });

          await startEntity(db, org, { from: "2026-11-01" });

          const gift = await giftOn(db, org, "2026-11-05", [
            { amount: 10_000, fund: ana.fund },
          ]);

          await flush(db);

          if (kind === "move") {
            const move = await movedTo(db, org, gift.gift, water.fund);
            await correctedAt(db, move, "2026-12-10T12:00:00Z");
          } else {
            await refunded(db, org, gift, 10_000, "2026-12-10");
          }

          await flush(db);
          const cycles = cyclesFor(db, org);
          const before = await cycles.review();
          expect(before.holds).toEqual([]);
          await damage(
            db,
            `UPDATE ${ENTRIES} SET field_account_id=$2 WHERE posted_gift_id=$1 AND side='account'`,
            [gift.gift, water.account],
          );
          await expect(cycles.review()).resolves.toMatchObject({
            holds: [{ code: "gift_on_wrong_account" }],
          });
          await expect(cycles.close(before)).resolves.not.toMatchObject({
            outcome: "applied",
          });
        }),
    );

    it("keeps an open placement case when a second mistake restores the earlier sums", () =>
      inTx(db, async () => {
        const { org, ana, water } = await startedOrg(db, "2026-11-01");
        const first = await give(db, org, ana.fund, 7000, "2026-12-05");
        const second = await give(db, org, water.fund, 7000, "2026-12-06");
        await writtenBefore(db, org.tenant);
        await check(db, org);

        const place = async (gift: string, account: string) =>
          await damage(
            db,
            `UPDATE ${ENTRIES} SET field_account_id=$2 WHERE posted_gift_id=$1 AND side='account'`,
            [gift, account],
          );

        await place(first.gift, water.account);
        await expect(check(db, org)).resolves.toMatchObject({
          opened: ["entries_changed"],
        });
        await place(second.gift, ana.account);
        await expect(check(db, org)).resolves.toMatchObject({ cleared: 0 });
        await expect(checkpointOf(db, org.tenant)).resolves.toMatchObject([
          { proved: false },
        ]);
        await place(first.gift, ana.account);
        await place(second.gift, water.account);
        await expect(check(db, org)).resolves.toMatchObject({ cleared: 1 });
      }));

    it("distinguishes a missing second share from a misplaced first share", () =>
      inTx(db, async () => {
        const { org, ana, water, cycles } = await startedOrg(db, "2026-11-01");
        const loose = await addFund(db, org, "Where most needed");

        const given = await giveLines(db, org, "2026-11-05", [
          { amount: 10_000, fund: ana.fund },
          { amount: 5000, fund: loose },
        ]);

        await flush(db);
        await flush(db);
        await link(db, org, water.assignment, "fund", loose);
        await flush(db);
        await db.query(
          "DELETE FROM private.field_account_gift_work WHERE posted_gift_id=$1",
          [given.gift],
        );
        await expect(cycles.review()).resolves.toMatchObject({
          holds: [{ code: "gift_missing" }],
        });
      }));

    it("projects every missing named correction once and holds only its own month", () =>
      inTx(db, async () => {
        const { org, ana, water, cycles } = await startedOrg(db, "2026-11-01");
        const given = await give(db, org, ana.fund, 10_000, "2026-11-05");
        await flush(db);
        await flush(db);
        await db.query(
          "ALTER TABLE private.field_account_occurrences ADD CONSTRAINT refuse_new CHECK (kind='gift') NOT VALID",
        );
        await change(db, org, given, -2000, "2026-12-10");
        await change(db, org, given, -3500, "2026-12-11");
        await flush(db);
        await db.query(
          "DELETE FROM private.field_account_gift_work WHERE posted_gift_id=$1",
          [given.gift],
        );
        await expect(
          db.query(
            "SELECT jsonb_array_length(direct) AS changes FROM private.field_account_uncounted_gifts($1,$2,'usd','2026-11-01T04:00:00Z','America/New_York') WHERE gift_id=$3",
            [org.tenant, org.entity, given.gift],
          ),
        ).resolves.toMatchObject({ rows: [{ changes: 2 }] });
        await expect(cycles.review()).resolves.toMatchObject({
          state: "ready_for_close",
          holds: [],
        });
        await damage(
          db,
          `UPDATE ${ENTRIES} SET field_account_id=$2 WHERE posted_gift_id=$1 AND side='account'`,
          [given.gift, water.account],
        );
        await expect(cycles.review()).resolves.toMatchObject({
          holds: [{ code: "gift_on_wrong_account" }],
        });
      }));

    it("detects a different control amount alone in the placement comparison", () =>
      inTx(db, async () => {
        const { org, ana } = await startedOrg(db, "2026-11-01");
        const { gift } = await give(db, org, ana.fund, 10_000, "2026-11-05");
        await damage(
          db,
          `UPDATE ${ENTRIES} SET amount_minor=amount_minor+1 WHERE posted_gift_id=$1 AND side='control'`,
          [gift],
        );
        await expect(
          db.query(
            "SELECT private.field_account_misplaced_gifts($1,ARRAY[$2::uuid],'{}') AS gift",
            [org.tenant, gift],
          ),
        ).resolves.toMatchObject({ rows: [{ gift }] });
      }));

    it("keeps the wrong account visible while a correction in the same cycle waits", () =>
      inTx(db, async () => {
        const { org, ana, water, cycles } = await startedOrg(db, "2026-11-01");
        const given = await give(db, org, ana.fund, 10_000, "2026-11-05");
        await damage(
          db,
          `UPDATE ${ENTRIES} SET field_account_id=$2 WHERE posted_gift_id=$1 AND side='account'`,
          [given.gift, water.account],
        );
        await db.query(
          "ALTER TABLE private.field_account_occurrences ADD CONSTRAINT refuse_new CHECK (kind='gift') NOT VALID",
        );
        await change(db, org, given, -2000, "2026-11-10");
        await flush(db);
        const held = await cycles.review();
        expect(held.holds.map((hold) => hold.code)).toEqual([
          "gift_error",
          "gift_on_wrong_account",
        ]);
        await expect(check(db, org)).resolves.toMatchObject({
          opened: ["entries_changed", "gift_not_counted"],
        });
      }));

    it.each([false, true])(
      "holds a misplaced gift until Ana has the hundred dollars again, December correction waiting: %s",
      (waiting) =>
        inTx(db, async () => {
          const { org, ana, water, cycles } = await startedOrg(
            db,
            "2026-11-01",
          );

          const given = await give(db, org, ana.fund, 10_000, "2026-11-05");
          const { gift } = given;
          const before = await cycles.review();

          const move = async (account: string) =>
            await damage(
              db,
              `UPDATE ${ENTRIES} SET field_account_id=$2 WHERE posted_gift_id=$1 AND side='account'`,
              [gift, account],
            );

          await move(water.account);

          if (waiting) {
            await db.query(
              "ALTER TABLE private.field_account_occurrences ADD CONSTRAINT refuse_new CHECK (kind='gift') NOT VALID",
            );
            await change(db, org, given, -2000, "2026-12-10");
            await flush(db);
          }

          const held = await cycles.review();

          expect(held).toMatchObject({
            state: "blocked_by_integrity",
            holds: [{ code: "gift_on_wrong_account", count: 1 }],
          });
          expect(held.holds[0]?.accounts).toEqual(
            expect.arrayContaining(["Ana and Bo", "Clean water"]),
          );
          await expect(cycles.close(before)).resolves.not.toMatchObject({
            outcome: "applied",
          });
          const result = await check(db, org);

          expect(result?.opened).toContain("entries_changed");
          await expect(checkpointOf(db, org.tenant)).resolves.toMatchObject([
            { proved: false },
          ]);
          await move(ana.account);
          await expect(check(db, org)).resolves.toMatchObject({ cleared: 1 });
          await expect(cycles.review()).resolves.toMatchObject({
            state: "ready_for_close",
            review: { accountSide: { closing: "10000" } },
          });
          await cycles.closeNext();

          await expect(cycles.review()).resolves.toMatchObject({
            holds: waiting ? [{ code: "gift_error" }] : [],
          });
        }),
    );

    it("adds no gift while the opening is in doubt, and adds it when the opening is right again", () =>
      inTx(db, async () => {
        const started = await startedOrg(db, from);
        const { org, ana, water } = started;
        await give(db, org, ana.fund, 1000, "2026-01-05");
        await expect(check(db, org)).resolves.toMatchObject(right);
        const { gift } = await missedGift(db, started);

        await startEntity(db, org, {
          from,
          basis: "reconciled_position",
          positions: { [ana.account]: 500, [water.account]: 0 },
        });
        await expect(check(db, org)).resolves.toMatchObject({
          opened: ["gift_not_counted", "opening_differs"],
          repairable: [],
        });

        const [id] = await caseIds(db, org.tenant);

        await expect(repairDue(db, org, readText(id))).resolves.toEqual({
          outcome: "blocked",
          reason: "opening_differs",
        });
        await expect(occurrencesOf(db, gift)).resolves.toEqual([]);
        await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
          { subject: gift, events: ["opened gift_missing"] },
          {
            cause: "opening_differs",
            subject: "",
            accounts: null,
            events: ["opened opening_differs"],
          },
        ]);
        await startEntity(db, org, { from });
        await expect(checkAndRepair(db, org)).resolves.toMatchObject({
          opened: [],
          cleared: 1,
          repairs: ["applied"],
        });
        await expect(check(db, org)).resolves.toMatchObject({
          ...right,
          cleared: 1,
        });
        await expect(occurrencesOf(db, gift)).resolves.toEqual([
          `gift 2026-01-07 ${ana.account} 700`,
        ]);
      }));

    it("opens one case for an opening that changed after a close, and none for the closes on it", () =>
      inTx(db, async () => {
        const { org } = await closedTwice();

        await startEntity(db, org, { from, sha256: "b".repeat(64) });
        await dayLater(db, org.tenant);
        await expect(check(db, org)).resolves.toMatchObject({
          opened: ["opening_differs"],
        });
        await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
          {
            cause: "opening_differs",
            events: ["opened opening_changed"],
          },
        ]);
      }));

    it("keeps the case of a close open while the opening is in doubt, for nothing proves the close then", () =>
      inTx(db, async () => {
        const world = await closedTwice();
        const { org } = world;
        const opened = "opened 1:lines,1:manifest,1:totals,2:continuity";
        await broken(world, LINE_THAT_SAYS_MORE);
        await dayLater(db, org.tenant);
        await expect(check(db, org)).resolves.toMatchObject({
          opened: ["close_differs"],
        });

        await startEntity(db, org, { from, sha256: "b".repeat(64) });
        await expect(check(db, org)).resolves.toMatchObject({
          ...right,
          opened: ["opening_differs"],
          complete: true,
        });
        await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
          { cause: "close_differs", subject: "1", events: [opened] },
          { cause: "opening_differs", events: ["opened opening_changed"] },
        ]);
      }));

    it.each(["new_reason", "gift_unknown"])(
      "fails and proves nothing for an unknown review hold %s",
      (code) =>
        inTx(db, async () => {
          const { org, ana } = await startedOrg(db, from);
          await give(db, org, ana.fund, 1000, "2026-01-05");
          await flush(db);
          await changedReview(
            db,
            `r.holds := '[{"code":"${code}","state":"blocked_by_integrity","count":1,"gifts":[]}]'`,
          );
          await expect(check(db, org)).resolves.toEqual({
            outcome: "failed",
            code: "0A000",
          });
          await expect(casesOf(db, org.tenant)).resolves.toEqual([]);
        }),
    );
  },
);
