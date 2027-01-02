import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { grantAllEntities } from "../issue-1041/accounting-doorway-harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import {
  openingObjections,
  sealedStarts,
  startWith,
} from "../issue-1148/sealed-start-harness";
import { setZone } from "../issue-1184/expense-program-harness";
import {
  FIRST_DAY,
  look,
  posted,
  preparation,
  prepared,
} from "../issue-1218/opening-harness";
import { moved } from "../issue-1219/opening-shadow-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  pidOf,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  HOLD,
  balanceOf,
  changesOf,
  ground,
  importGifts,
  instant,
  kitOf,
  lateFactsOf,
  organization,
  postGift,
  runWorker,
  stateOf,
  withSessions,
} from "./cutover-gifts-harness";
import { committed } from "./support-sources-harness";

type World = Awaited<ReturnType<typeof makeWorld>>;

type Older = Awaited<ReturnType<typeof posted>>;

const EARLIER = "2026-02-15T12:00:00Z";

const BLOCKED = {
  outcome: "blocked",
  causes: [{ code: "earlier_support", facts: 1 }],
};

const GIFT = {
  what: "an older gift in support",
  write: async (db: Client, { scope, toFund }: World) =>
    (await posted(db, scope, [{ fund: toFund, amount: 5000 }], { at: EARLIER }))
      .gift,
};

const IMPORT = {
  what: "an import of an older day",
  write: async (db: Client, { A, admin, fromFund, worker }: World) =>
    readText(
      (
        await importGifts(db, A, admin, { fund: fromFund, worker }, [
          "2025-12-21",
        ])
      )[0],
    ),
};

const MOVE = {
  what: "a move of an older gift into support",
  write: async (
    db: Client,
    { scope, toFund }: World,
    old: Older,
    at = EARLIER,
  ) => {
    await moved(db, scope, old, 10_000, { fund: toFund, at });

    return old.gift;
  },
};

async function makeWorld(db: Client) {
  const org = await organization(db);
  const places = await ground(db, org);

  const finance = await committed(db, async () => {
    const person = await staff(db, org.A, "finance");
    await grantAllEntities(db, person);
    await setZone(db, org.A.entity, "UTC");

    return person;
  });

  return {
    ...org,
    ...places,
    scope: { tenant: org.A.tenant, entity: org.A.entity, finance },
  };
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1144 with AL-1218: gifts that cross a start from a sealed opening",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let restoreStarts: () => Promise<void>;
    let world: World;

    beforeAll(async () => {
      await db.connect();
      restoreStarts = await sealedStarts(db);
    });

    beforeEach(async () => {
      world = await makeWorld(db);
    });

    afterEach(async () => {
      await world.remove();
    });

    afterAll(async () => {
      await restoreStarts();
      await db.end();
    });

    const older = (session: Client) =>
      committed(session, () =>
        posted(
          session,
          world.scope,
          [{ fund: world.unlinked, amount: 10_000 }],
          { at: EARLIER },
        ),
      );

    const review = () => committed(db, () => look(db, world.scope));

    const seal = () => committed(db, () => prepared(db, world.scope));

    const hold = async (cutover: Client) => {
      await cutover.query("BEGIN");
      await cutover.query(HOLD, [world.scope.tenant, world.scope.entity]);
    };

    const start = async (
      cutover: Client,
      { manifestId }: Awaited<ReturnType<typeof seal>>,
    ) => {
      const queued = await startWith(cutover, world.scope, manifestId);
      await cutover.query("COMMIT");

      return queued;
    };

    it.each([
      { ...GIFT, code: "earlier_support", next: BLOCKED },
      { ...IMPORT, code: "earlier_support", next: BLOCKED },
      { ...MOVE, code: "earlier_support", next: BLOCKED },
      {
        what: "an older gift that nobody linked",
        write: async (session: Client, { scope, unlinked }: World) =>
          (
            await posted(session, scope, [{ fund: unlinked, amount: 5000 }], {
              at: EARLIER,
            })
          ).gift,
        code: "manifest_differs",
        next: { outcome: "reviewed" },
      },
    ])(
      "refuses the opening when $what ends between the hold and the check",
      async ({ write, code, next }) => {
        const old = await older(db);
        const sealed = await seal();

        await withSessions(async (giving, cutover) => {
          await hold(cutover);
          await committed(giving, () => write(giving, world, old));
          await expect(
            openingObjections(cutover, world.scope, sealed),
          ).resolves.toEqual([code]);
          await cutover.query("ROLLBACK");
        });

        await expect(review()).resolves.toMatchObject(next);
      },
    );

    it("waits for an older gift that was being written before the hold, and then refuses", async () => {
      const sealed = await seal();

      await withSessions(async (giving, cutover) => {
        const pid = await pidOf(cutover);
        await giving.query("BEGIN");
        await GIFT.write(giving, world);
        const holding = hold(cutover);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await giving.query("COMMIT");
        await holding;
        await expect(
          openingObjections(cutover, world.scope, sealed),
        ).resolves.toEqual(["earlier_support"]);
        await cutover.query("ROLLBACK");
      });
    });

    it("starts from the next opening after a refusal, and counts only what came since the first day", async () => {
      const sealed = await seal();

      const old = await withSessions(async (giving, cutover) => {
        await hold(cutover);
        const { gift } = await older(giving);
        await expect(
          openingObjections(cutover, world.scope, sealed),
        ).resolves.toEqual(["manifest_differs"]);
        await cutover.query("ROLLBACK");

        return gift;
      });

      await expect(stateOf(db, old)).resolves.toEqual({
        waiting: ["start_busy"],
        counted: [],
      });

      const next = await seal();

      const { gift } = await postGift(db, world.A, world.admin, [
        { amount: 5000, fund: world.toFund },
      ]);

      await withSessions(async (_giving, cutover) => {
        await hold(cutover);
        await expect(
          openingObjections(cutover, world.scope, sealed),
        ).resolves.toEqual(["manifest_not_current"]);
        await expect(
          openingObjections(cutover, world.scope, next),
        ).resolves.toEqual([]);
        await expect(start(cutover, next)).resolves.toBe(1);
      });

      await expect(runWorker(db, gift)).resolves.toEqual({
        outcome: "settled",
      });
      await expect(stateOf(db, gift)).resolves.toEqual({
        waiting: [],
        counted: [{ kind: "gift", cents: 5000 }],
      });
      await expect(stateOf(db, old)).resolves.toEqual({
        waiting: [],
        counted: [],
      });
      await expect(lateFactsOf(db, world.A, old)).resolves.toEqual([]);
      await expect(balanceOf(db, world.x)).resolves.toEqual({
        cents: 5000,
        pending: 0,
      });
    });

    it.each([
      {
        ...GIFT,
        facts: ["5000"],
        changes: [{ to: "x", kind: "gift", cents: 5000 }],
      },
      {
        ...IMPORT,
        facts: ["2500"],
        changes: [{ to: "y", kind: "gift", cents: 2500 }],
      },
      {
        ...MOVE,
        facts: ["-10000", "10000"],
        changes: [
          { to: "nobody", kind: "gift_moved", cents: -10_000 },
          { to: "x", kind: "gift_moved", cents: 10_000 },
        ],
      },
    ])(
      "asks for a decision about $what that ends after the check, because the opening could not see it",
      async ({ write, facts, changes }) => {
        const old = await older(db);
        const sealed = await seal();

        const gift = await withSessions(async (giving, cutover) => {
          await hold(cutover);
          await expect(
            openingObjections(cutover, world.scope, sealed),
          ).resolves.toEqual([]);
          const late = await committed(giving, () => write(giving, world, old));
          await start(cutover, sealed);

          return late;
        });

        const accounts = new Map([
          ["x", world.x],
          ["y", world.y],
        ]);

        await expect(runWorker(db, gift)).resolves.toEqual({
          outcome: "needs_opening",
        });
        await expect(lateFactsOf(db, world.A, gift)).resolves.toEqual(facts);
        await expect(changesOf(db, world.A, gift)).resolves.toEqual(
          changes.map(({ to, ...change }) => ({
            account: accounts.get(to) ?? null,
            ...change,
          })),
        );

        for (const [place, account] of accounts) {
          await expect(balanceOf(db, account), place).resolves.toEqual({
            cents: 0,
            pending: changes.some(({ to }) => to === place) ? 1 : 0,
          });
        }
      },
    );

    it.each([IMPORT, MOVE])(
      "opens nothing from zero after $what since the first day",
      async ({ write }) => {
        const old = await older(db);
        await expect(review()).resolves.toMatchObject({ outcome: "reviewed" });
        const now = await instant(db);
        await committed(db, () => write(db, world, old, now));
        await expect(review()).resolves.toMatchObject(BLOCKED);
      },
    );

    it("keeps Finance from replacing the opening until the start has ended, and then says that it started", async () => {
      const { scope } = world;
      const sealed = await seal();
      const command = await committed(db, () => preparation(db, scope));

      await withSessions(async (finance, cutover) => {
        await hold(cutover);
        await expect(
          openingObjections(cutover, scope, sealed),
        ).resolves.toEqual([]);
        const pid = await pidOf(finance);

        const saving = committed(finance, () =>
          fieldAccountsFor(finance, scope.finance).service.prepareOpening(
            command,
          ),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await start(cutover, sealed);
        await expect(saving).resolves.toMatchObject({
          outcome: "blocked",
          causes: [{ code: "already_started" }],
        });
      });
    });

    it.each([
      { zone: "UTC", first: "2026-03-01T00:00:00.000Z" },
      { zone: "America/Chicago", first: "2026-03-01T06:00:00.000Z" },
      { zone: "Pacific/Auckland", first: "2026-02-28T11:00:00.000Z" },
    ])(
      "asks for a decision about exactly the gifts that an opening calls earlier, in $zone",
      async ({ zone, first }) => {
        const { A, admin, scope, toFund } = world;
        await setZone(db, scope.entity, zone);
        const sealed = await seal();

        await withSessions(async (_giving, cutover) => {
          await hold(cutover);
          await expect(
            openingObjections(cutover, scope, sealed),
          ).resolves.toEqual([]);
          await start(cutover, sealed);
        });

        const near = (milliseconds: number) =>
          new Date(Date.parse(first) + milliseconds);

        const gifts: { gift: string; earlier: boolean }[] = [];

        for (const [at, postedEarlier] of [
          [EARLIER, true],
          [near(-1).toISOString(), true],
          [first, false],
          [near(1).toISOString(), false],
          [await instant(db), false],
        ] as const) {
          for (const [on, givenEarlier] of [
            ["2025-12-31", true],
            ["2026-02-28", true],
            [FIRST_DAY, false],
            ["2026-03-02", false],
          ] as const) {
            const { gift } = await committed(db, () =>
              posted(db, scope, [{ fund: toFund, amount: 1000 }], { at, on }),
            );

            gifts.push({ gift, earlier: postedEarlier || givenEarlier });
          }
        }

        for (const [paid, earlier] of [
          [near(-1000), true],
          [near(0), false],
          [near(1000), false],
        ] as const) {
          const kit = kitOf(db, () => paid.getTime() / 1000);

          const staged = await committed(db, () =>
            kit.stage(A, admin, { lines: [{ amount: 1000, fund: toFund }] }),
          );

          const approved = await committed(db, () => kit.approve(staged));
          gifts.push({ gift: approved.posted_gift_id, earlier });
        }

        const asked: string[] = [];

        for (const { gift } of gifts) {
          await runWorker(db, gift);
          const { waiting } = await stateOf(db, gift);

          if (waiting.includes("needs_opening")) {
            asked.push(gift);
          }
        }

        const { rows } = await db.query(
          `SELECT DISTINCT l.posted_gift_id AS gift
             FROM private.field_account_earlier_facts($1, $2, 'usd', $3, $4) AS f
             JOIN public.posted_gift_lines AS l ON l.id = f.fact_id
            WHERE f.family = 'gift_lines' AND f.reason = 'earlier_support'`,
          [scope.tenant, scope.entity, FIRST_DAY, zone],
        );

        const expected = gifts
          .flatMap(({ gift, earlier }) => (earlier ? [gift] : []))
          .toSorted();

        expect(asked.toSorted()).toEqual(expected);
        expect(
          readRows(rows)
            .map(({ gift }) => readText(gift))
            .toSorted(),
        ).toEqual(expected);
      },
    );
  },
);
