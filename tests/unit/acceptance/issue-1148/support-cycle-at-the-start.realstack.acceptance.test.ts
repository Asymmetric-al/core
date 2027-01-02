import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  committed,
  setDirectly,
  settingArguments,
  source,
} from "../issue-1144/support-sources-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  change,
  cycleOrg,
  cyclesFor,
  giveLines,
  seamsOf,
  startEntity,
  supportAccount,
  uncovered,
} from "./support-cycle-harness";
import type { Account, CycleOrg, Given } from "./support-cycle-harness";

const FROM = "2026-01-01";

const JUST_BEFORE = "2025-12-31T23:59:59-05:00";

const HOLD = "SELECT private.hold_field_account_gifts($1, $2, 'usd')";

const QUEUE =
  "SELECT private.queue_field_account_gifts_since_start($1, $2, 'usd')";

interface World {
  readonly org: CycleOrg;
  readonly ana: Account;
  readonly older: Given;
}

interface Sessions extends World {
  readonly giving: Client;
  readonly start: Client;
}

const POSTINGS = [
  {
    what: "a gift",
    givenOn: "2025-12-31",
    write: async (db: Client, { org, ana }: World) =>
      (
        await giveLines(
          db,
          org,
          "2025-12-31",
          [{ fund: ana.fund, amount: 700 }],
          JUST_BEFORE,
        )
      ).gift,
  },
  {
    what: "a change of an older gift",
    givenOn: "2025-12-20",
    write: async (db: Client, { org, older }: World) => {
      await change(
        db,
        org,
        older,
        -50,
        "2025-12-31",
        "correction_delta",
        JUST_BEFORE,
      );

      return older.gift;
    },
  },
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1148 with AL-1144: a posting that crosses the start",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const together = async (run: (sessions: Sessions) => Promise<void>) => {
      const giving = new Client({ connectionString: ADMIN_URL });
      const start = new Client({ connectionString: ADMIN_URL });
      await Promise.all([giving.connect(), start.connect()]);
      const seams = await seamsOf(db);

      const world = await committed(db, async () => {
        const org = await cycleOrg(db);

        const ana = await supportAccount(db, org, "Ana and Bo", {
          openedOn: FROM,
        });

        const { gift, lines } = await giveLines(
          db,
          org,
          "2025-12-20",
          [{ fund: ana.fund, amount: 900 }],
          "2025-12-20T12:00:00Z",
        );

        return { org, ana, older: { gift, line: readText(lines[0]) } };
      });

      const gone = {
        tenants: [world.org.tenant],
        users: [world.org.finance.user],
      };

      try {
        await run({ ...world, giving, start });
      } finally {
        await Promise.all([giving.end(), start.end()]);

        for (const body of seams) {
          await db.query(body);
        }

        await removeTenantsAndLogins(db, gone);
      }

      await expect(leftovers(db, gone)).resolves.toEqual({});
    };

    const startNow = async (session: Client, org: CycleOrg) => {
      await startEntity(session, org, { from: FROM });
      await session.query(QUEUE, [org.tenant, org.entity]);
    };

    const openStart = async (session: Client, org: CycleOrg) => {
      await session.query("BEGIN");
      await session.query(HOLD, [org.tenant, org.entity]);
      await startNow(session, org);
    };

    const open = async ({ org }: World) => {
      const { state, holds, reviewedSha256, review } = await committed(db, () =>
        cyclesFor(db, org).review(),
      );

      return { state, holds, canClose: reviewedSha256 !== null, review };
    };

    const waitsFor = async (gift: string) => {
      await role(db, null);

      const { rows } = await db.query(
        "SELECT reason FROM private.field_account_gift_work WHERE posted_gift_id = $1",
        [gift],
      );

      return readText(readRow(rows[0]).reason);
    };

    const retry = async ({ org }: World, gift: string) => {
      const { rows } = await committed(db, () =>
        db.query(
          "SELECT private.process_field_account_gift($1, $2, true) AS outcome",
          [org.tenant, gift],
        ),
      );

      return readText(readRow(rows[0]).outcome);
    };

    const beforeAndAfterTheRetry = async (world: World, gift: string) => [
      { row: await waitsFor(gift), ...(await open(world)) },
      { row: await retry(world, gift), ...(await open(world)) },
    ];

    const asked = (giftId: string, givenOn: string, number: number) =>
      ["start_busy", "needs_opening"].map((row) => ({
        row,
        state: "needs_finance_review",
        canClose: false,
        review: { number },
        holds: [
          {
            code: "gift_before_start",
            state: "needs_finance_review",
            count: 1,
            gifts: [{ giftId, contributionId: null, givenOn }],
          },
        ],
      }));

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it.each(POSTINGS)(
      "holds the cycle for $what that began before the boundary and ended while the accounts started",
      ({ write, givenOn }) =>
        together(async ({ giving, start, ...world }) => {
          await openStart(start, world.org);
          const gift = await committed(giving, () => write(giving, world));
          await start.query("COMMIT");
          await expect(
            beforeAndAfterTheRetry(world, gift),
          ).resolves.toMatchObject(asked(gift, givenOn, 1));
        }),
    );

    it.each(POSTINGS)(
      "holds the cycle for $what that began before the boundary and ended after the accounts started",
      ({ write, givenOn }) =>
        together(async ({ giving, start, ...world }) => {
          await openStart(start, world.org);
          await giving.query("BEGIN");
          const gift = await write(giving, world);
          await giving.query("SET CONSTRAINTS ALL IMMEDIATE");
          await start.query("COMMIT");
          await expect(open(world)).resolves.toMatchObject({
            state: "ready_for_close",
            holds: [],
          });
          await giving.query("COMMIT");
          await expect(
            beforeAndAfterTheRetry(world, gift),
          ).resolves.toMatchObject(asked(gift, givenOn, 1));
        }),
    );

    it.each(POSTINGS)(
      "holds the next cycle for $what that ended only after the first close",
      ({ write, givenOn }) =>
        together(async ({ giving, start, ...world }) => {
          await openStart(start, world.org);
          await giving.query("BEGIN");
          const gift = await write(giving, world);
          await giving.query("SET CONSTRAINTS ALL IMMEDIATE");
          await start.query("COMMIT");
          await expect(
            committed(db, () => cyclesFor(db, world.org).closeNext()),
          ).resolves.toMatchObject({ number: 1 });
          await giving.query("COMMIT");
          await expect(
            beforeAndAfterTheRetry(world, gift),
          ).resolves.toMatchObject(asked(gift, givenOn, 2));
        }),
    );

    it("holds the cycle for a change of an older gift that came while its link was being stopped", () =>
      together(async ({ giving, start, ...world }) => {
        const { org, ana, older } = world;
        await openStart(start, org);
        await start.query("COMMIT");
        await giving.query("BEGIN");
        await expect(
          setDirectly(
            giving,
            org.finance,
            settingArguments(org, null, [source("fund", ana.fund, 1)]),
          ),
        ).resolves.toMatchObject({ data: { outcome: "applied" } });
        await committed(db, () => change(db, org, older, -50, "2026-01-10"));

        const held = {
          state: "needs_finance_review",
          canClose: false,
          holds: [{ code: "gift_before_start", count: 1 }],
        };

        await expect(waitsFor(older.gift)).resolves.toBe("link_busy");
        await expect(open(world)).resolves.toMatchObject(held);
        await giving.query("COMMIT");
        await expect(open(world)).resolves.toMatchObject(held);
        await expect(retry(world, older.gift)).resolves.toBe("needs_opening");
        await expect(open(world)).resolves.toMatchObject(held);
      }));

    it("waits for a gift that was being written when the accounts started, and then covers it once", () =>
      together(async ({ giving, start, ...world }) => {
        const { org, ana } = world;
        await giving.query("BEGIN");

        const { gift } = await giveLines(
          giving,
          org,
          "2026-01-05",
          [{ fund: ana.fund, amount: 5000 }],
          "2026-01-05T12:00:00Z",
        );

        const pid = await pidOf(start);
        await start.query("BEGIN");

        const held = start.query(HOLD, [org.tenant, org.entity]);

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await giving.query("COMMIT");
        await held;
        await startNow(start, org);
        await start.query("COMMIT");
        await expect(waitsFor(gift)).resolves.toBe("start_busy");
        await expect(open(world)).resolves.toMatchObject({
          state: "waiting_for_evidence",
          canClose: false,
          holds: [{ code: "gift_waiting", count: 1 }],
        });
        await expect(retry(world, gift)).resolves.toBe("settled");
        await expect(open(world)).resolves.toMatchObject({
          state: "ready_for_close",
          holds: [],
          canClose: true,
          review: { items: 1, accountSide: { closing: "5000" } },
        });
        await committed(db, () => cyclesFor(db, org).closeNext());
        await expect(uncovered(db, org.tenant)).resolves.toEqual([]);
      }));
  },
);
