import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  launch,
  pidOf,
  role,
  said,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  HOLD,
  HOLD_SCOPE,
  balanceOf,
  changesOf,
  enterProduction,
  firstLine,
  forgetStarts,
  functionBody,
  ground,
  instant,
  kitOf,
  lateFactsOf,
  openStart,
  organization,
  postGift,
  runWorker,
  stageGift,
  startsByScope,
  stateOf,
  sweep,
  takeBack,
  withSessions,
  writeStart,
} from "./cutover-gifts-harness";
import type { Organization, Places } from "./cutover-gifts-harness";
import {
  committed,
  setDirectly,
  settingArguments,
  source,
} from "./support-sources-harness";

type Posted = Awaited<ReturnType<typeof postGift>>;

type Write = (giving: Client) => Promise<string>;

type Run = (
  giving: Client,
  cutover: Client,
  boundary: string,
  write: Write,
) => Promise<string>;

const NOTHING = { cents: 0, pending: 0 };

const WAITING = { waiting: ["needs_opening"], counted: [] };

const BEFORE = {
  started: `CREATE OR REPLACE FUNCTION private.field_accounts_have_started(p_tenant_id uuid, p_legal_entity_id uuid, p_currency text)
    RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
    SELECT (private.field_accounts_started_at(p_tenant_id, p_legal_entity_id, p_currency)).started_at IS NOT NULL $$`,
  startedFor: `CREATE OR REPLACE FUNCTION private.field_accounts_have_started_for(p_tenant_id uuid, p_gift_id uuid)
    RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
    SELECT EXISTS (SELECT 1 FROM public.posted_gifts AS g
      WHERE g.tenant_id=p_tenant_id AND g.id=p_gift_id
        AND private.field_accounts_have_started(g.tenant_id, g.legal_entity_id, g.currency)) $$`,
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1144 gifts at the start", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  let org: Organization;
  let restoreStarts: () => Promise<void>;

  beforeAll(async () => {
    await db.connect();
    restoreStarts = await startsByScope(db);
    org = await organization(db);
  });

  afterEach(async () => {
    await forgetStarts(db);
  });

  afterAll(async () => {
    await restoreStarts();
    await org.remove();
    await db.end();
  });

  const post = (fund: string, amount = 10_000) =>
    postGift(db, org.A, org.admin, [{ amount, fund }]);

  const refund =
    ({ staged, gift }: Posted, amount = 2500): Write =>
    async (giving) => {
      await kitOf(giving).event(staged, "refund", "succeeded", amount);

      return gift;
    };

  const POSTINGS: {
    posting: string;
    prepare: (places: Places, earlier: Posted) => Promise<Write>;
    ends: { gift: object; x: object; y: object };
  }[] = [
    {
      posting: "a new gift",
      prepare: async ({ fromFund }) => {
        const staged = await stageGift(db, org.A, org.admin, [
          { amount: 10_000, fund: fromFund },
        ]);

        return async (giving) =>
          (await kitOf(giving).approve(staged)).posted_gift_id;
      },
      ends: {
        gift: { waiting: [], counted: [{ kind: "gift", cents: 10_000 }] },
        x: NOTHING,
        y: { cents: 10_000, pending: 0 },
      },
    },
    {
      posting: "a refund of a gift since the boundary",
      prepare: async ({ fromFund }) => refund(await post(fromFund)),
      ends: {
        gift: {
          waiting: [],
          counted: [
            { kind: "gift", cents: 10_000 },
            { kind: "gift_reversal", cents: -2500 },
          ],
        },
        x: NOTHING,
        y: { cents: 7500, pending: 0 },
      },
    },
    {
      posting: "a refund of an earlier gift",
      prepare: (_places, earlier) => Promise.resolve(refund(earlier)),
      ends: { gift: WAITING, x: NOTHING, y: { cents: 0, pending: 1 } },
    },
    {
      posting: "a lost dispute of an earlier gift",
      prepare: (_places, { staged, gift }) =>
        Promise.resolve(async (giving) => {
          await kitOf(giving).event(staged, "dispute", "lost", 10_000);

          return gift;
        }),
      ends: { gift: WAITING, x: NOTHING, y: { cents: 0, pending: 1 } },
    },
    {
      posting: "a move of an earlier gift",
      prepare: async ({ toFund }, { gift }) => {
        const lineId = await firstLine(db, gift);

        return async (giving) => {
          await kitOf(giving).correct(org.admin, gift, "fund_correction", {
            lineId,
            fundId: toFund,
          });

          return gift;
        };
      },
      ends: {
        gift: WAITING,
        x: { cents: 0, pending: 1 },
        y: { cents: 0, pending: 1 },
      },
    },
  ];

  const written: Run = async (giving, cutover, boundary, write) => {
    await giving.query("BEGIN");
    const gift = await write(giving);
    await cutover.query("BEGIN");
    const pid = await pidOf(cutover);
    const held = launch(cutover, HOLD, [org.A.tenant, org.A.entity]);
    await expect(
      blockedBy(db, pid),
      "the start must wait for a posting that has written",
    ).resolves.toBe(true);
    await giving.query("COMMIT");
    expect(said(await held)).toBe("committed");
    await writeStart(cutover, org.A, boundary);
    await sweep(cutover, org.A);
    await cutover.query("COMMIT");

    return gift;
  };

  const during: Run = async (giving, cutover, boundary, write) => {
    await cutover.query("BEGIN");
    await cutover.query(HOLD, [org.A.tenant, org.A.entity]);
    await writeStart(cutover, org.A, boundary);
    await giving.query("BEGIN");
    await giving.query("SET LOCAL lock_timeout='5s'");
    const gift = await write(giving);
    await giving.query("COMMIT");
    await sweep(cutover, org.A);
    await cutover.query("COMMIT");

    return gift;
  };

  const after: Run = async (giving, cutover, boundary, write) => {
    await openStart(cutover, org.A, boundary);
    await giving.query("BEGIN");
    await giving.query("SET LOCAL lock_timeout='5s'");
    const gift = await write(giving);
    await cutover.query("COMMIT");
    await giving.query("COMMIT");

    return gift;
  };

  const ORDERS = [
    { order: "has written before the start begins", run: written },
    { order: "writes and commits during the start", run: during },
    { order: "writes during and commits after a start", run: after },
  ];

  describe.each(ORDERS)("when a posting $order", ({ run }) => {
    it.each(POSTINGS)("keeps $posting", async ({ prepare, ends }) => {
      const places = await ground(db, org);
      const earlier = await post(places.fromFund);
      const boundary = await instant(db);
      const write = await prepare(places, earlier);

      const gift = await withSessions((giving, cutover) =>
        run(giving, cutover, boundary, write),
      );

      await runWorker(db, gift);
      await expect(runWorker(db, gift)).resolves.toBeNull();
      await expect(stateOf(db, gift)).resolves.toEqual(ends.gift);
      await expect(balanceOf(db, places.x)).resolves.toEqual(ends.x);
      await expect(balanceOf(db, places.y)).resolves.toEqual(ends.y);
    });
  });

  it.each([
    "has written before the start begins",
    "writes and commits during the start",
    "writes during and commits after a start",
  ])(
    "loses a refund that %s when a row asks the way it did before (control)",
    async (order) => {
      const { fromFund, y } = await ground(db, org);
      const earlier = await post(fromFund);
      const boundary = await instant(db);
      const writesFirst = order.startsWith("has written");
      const own = "private.field_accounts_have_started(uuid,uuid,text)";
      const ownFor = "private.field_accounts_have_started_for(uuid,uuid)";
      const now = await functionBody(db, own);
      const nowFor = await functionBody(db, ownFor);
      await db.query(BEFORE.started);
      await db.query(BEFORE.startedFor);

      try {
        await withSessions(async (giving, cutover) => {
          await giving.query("BEGIN");

          if (writesFirst) {
            await refund(earlier)(giving);
          }

          await openStart(cutover, org.A, boundary);

          if (!writesFirst) {
            await refund(earlier)(giving);
          }

          if (order.startsWith("writes and commits")) {
            await giving.query("COMMIT");
          }

          await cutover.query("COMMIT");
          await giving.query("COMMIT");
        });

        await expect(stateOf(db, earlier.gift)).resolves.toEqual({
          waiting: [],
          counted: [],
        });
        await expect(balanceOf(db, y)).resolves.toEqual(NOTHING);
      } finally {
        await db.query(now);
        await db.query(nowFor);
      }
    },
  );

  it("lets others post after the sweep, and holds back only a change of a gift that it has just queued", async () => {
    const { fromFund, y } = await ground(db, org);
    const boundary = await instant(db);
    const queued = await post(fromFund);

    const other = await stageGift(db, org.A, org.admin, [
      { amount: 700, fund: fromFund },
    ]);

    await withSessions(async (giving, cutover) => {
      await expect(openStart(cutover, org.A, boundary)).resolves.toBe(1);

      const posted = await committed(giving, () =>
        kitOf(giving).approve(other),
      );

      await expect(stateOf(db, posted.posted_gift_id)).resolves.toEqual({
        waiting: ["start_busy"],
        counted: [],
      });
      await expect(runWorker(db, posted.posted_gift_id)).resolves.toEqual({
        outcome: "start_busy",
      });

      await giving.query("BEGIN");
      await refund(queued)(giving);
      const pid = await pidOf(giving);
      const commits = launch(giving, "COMMIT");
      await expect(blockedBy(db, pid)).resolves.toBe(true);
      await cutover.query("COMMIT");
      expect(said(await commits)).toBe("committed");
      await expect(runWorker(db, posted.posted_gift_id)).resolves.toEqual({
        outcome: "settled",
      });
    });

    await runWorker(db, queued.gift);
    await expect(balanceOf(db, y)).resolves.toEqual({
      cents: 8200,
      pending: 0,
    });
  });

  it("keeps an entry whose own statement began before the boundary and ends after the start", async () => {
    const { fromFund, y } = await ground(db, org);
    const { gift } = await post(fromFund);
    const line = await firstLine(db, gift);

    await withSessions(async (giving, cutover) => {
      await db.query("BEGIN");
      await db.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,2681))",
        [gift],
      );
      await giving.query("BEGIN");
      const pid = await pidOf(giving);
      const writes = takeBack(giving, org.A, gift, line, 2500);
      await expect(blockedBy(db, pid)).resolves.toBe(true);
      const boundary = await instant(db);
      await expect(openStart(cutover, org.A, boundary)).resolves.toBe(0);
      await cutover.query("COMMIT");
      await db.query("COMMIT");
      const recorded = await writes;
      await giving.query("COMMIT");
      expect(Date.parse(recorded)).toBeLessThan(Date.parse(boundary));
    });

    await expect(stateOf(db, gift)).resolves.toEqual(WAITING);
    await expect(balanceOf(db, y)).resolves.toEqual({ cents: 0, pending: 1 });
    await expect(runWorker(db, gift)).resolves.toEqual({
      outcome: "needs_opening",
    });
    await expect(runWorker(db, gift)).resolves.toBeNull();
    await expect(balanceOf(db, y)).resolves.toEqual({ cents: 0, pending: 1 });
  });

  it.each(["REPEATABLE READ", "SERIALIZABLE"])(
    "queues a posting that can't see the start because it is %s",
    async (level) => {
      const { fromFund, y } = await ground(db, org);
      const { gift } = await post(fromFund);
      const line = await firstLine(db, gift);
      const boundary = await instant(db);

      await withSessions(async (giving, cutover) => {
        await giving.query(`BEGIN ISOLATION LEVEL ${level}`);
        await giving.query("SELECT count(*) FROM public.tenants");
        await openStart(cutover, org.A, boundary);
        await cutover.query("COMMIT");
        await takeBack(giving, org.A, gift, line, 2500);
        await giving.query("COMMIT");
      });

      await expect(stateOf(db, gift)).resolves.toEqual({
        waiting: ["start_busy"],
        counted: [],
      });
      await expect(balanceOf(db, y)).resolves.toEqual({ cents: 0, pending: 1 });
      await expect(runWorker(db, gift)).resolves.toEqual({
        outcome: "needs_opening",
      });
      await expect(stateOf(db, gift)).resolves.toEqual(WAITING);
    },
  );

  it("leaves nothing behind when the start rolls back, and can start again", async () => {
    const { fromFund, y } = await ground(db, org);
    const boundary = await instant(db);
    const swept = await post(fromFund);

    const meanwhile = await stageGift(db, org.A, org.admin, [
      { amount: 500, fund: fromFund },
    ]);

    await withSessions(async (giving, cutover) => {
      await expect(openStart(cutover, org.A, boundary)).resolves.toBe(1);

      const { posted_gift_id: gift } = await committed(giving, () =>
        kitOf(giving).approve(meanwhile),
      );

      await cutover.query("ROLLBACK");
      await expect(runWorker(db, gift)).resolves.toEqual({
        outcome: "not_started",
      });

      for (const each of [gift, swept.gift]) {
        await expect(stateOf(db, each)).resolves.toEqual({
          waiting: [],
          counted: [],
        });
      }

      await expect(openStart(cutover, org.A, boundary)).resolves.toBe(2);
      await cutover.query("COMMIT");

      for (const each of [gift, swept.gift]) {
        await expect(runWorker(db, each)).resolves.toEqual({
          outcome: "settled",
        });
      }
    });

    await expect(balanceOf(db, y)).resolves.toEqual({
      cents: 10_500,
      pending: 0,
    });
  });

  const LEFTOVERS: {
    leftover: string;
    leave: (
      giving: Client,
      cutover: Client,
      places: Places,
      earlier: Posted,
    ) => Promise<string>;
  }[] = [
    {
      leftover: "a new gift from a start that rolled back",
      leave: async (giving, cutover, { fromFund }) => {
        const staged = await stageGift(db, org.A, org.admin, [
          { amount: 10_000, fund: fromFund },
        ]);

        await openStart(cutover, org.A, await instant(db));

        const { posted_gift_id: gift } = await committed(giving, () =>
          kitOf(giving).approve(staged),
        );

        await cutover.query("ROLLBACK");

        return gift;
      },
    },
    {
      leftover: "a refund from a start that rolled back",
      leave: async (giving, cutover, _places, earlier) => {
        await openStart(cutover, org.A, await instant(db));
        await committed(giving, () => refund(earlier)(giving));
        await cutover.query("ROLLBACK");

        return earlier.gift;
      },
    },
    {
      leftover: "a refund with an older snapshot from before any start",
      leave: async (giving, _cutover, _places, { gift }) => {
        const line = await firstLine(db, gift);
        await giving.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
        await takeBack(giving, org.A, gift, line, 2500);
        await giving.query("COMMIT");

        return gift;
      },
    },
  ];

  it.each(LEFTOVERS)(
    "leaves $leftover to the opening of the next start, also when no worker ran in between",
    async ({ leave }) => {
      const places = await ground(db, org);
      const earlier = await post(places.fromFund);

      const gift = await withSessions(async (giving, cutover) => {
        const left = await leave(giving, cutover, places, earlier);
        await expect(stateOf(db, left)).resolves.toEqual({
          waiting: ["start_busy"],
          counted: [],
        });
        await expect(
          openStart(cutover, org.A, await instant(db)),
        ).resolves.toBe(0);
        await cutover.query("COMMIT");

        return left;
      });

      await runWorker(db, gift);
      await expect(changesOf(db, org.A, gift)).resolves.toEqual([]);
      await expect(balanceOf(db, places.y)).resolves.toEqual(NOTHING);
      await expect(stateOf(db, gift)).resolves.toEqual({
        waiting: [],
        counted: [],
      });
    },
  );

  it("keeps only the refund that came during the next start, not the one that a failed start left waiting", async () => {
    const { fromFund, y } = await ground(db, org);
    const { gift } = await post(fromFund);
    const line = await firstLine(db, gift);

    await withSessions(async (giving, cutover) => {
      await openStart(cutover, org.A, await instant(db));
      await takeBack(giving, org.A, gift, line, 1000);
      await cutover.query("ROLLBACK");
      await giving.query("BEGIN");
      await openStart(cutover, org.A, await instant(db));
      await takeBack(giving, org.A, gift, line, 1500);
      const pid = await pidOf(giving);
      const commits = launch(giving, "COMMIT");
      expect
        .soft(
          await blockedBy(db, pid),
          "a change of a gift that the start has just cleared must wait for its end",
        )
        .toBe(true);
      await cutover.query("COMMIT");
      expect(said(await commits)).toBe("committed");
    });

    await expect(runWorker(db, gift)).resolves.toEqual({
      outcome: "needs_opening",
    });
    await expect(changesOf(db, org.A, gift)).resolves.toEqual([
      { account: y, kind: "gift_reversal", cents: -1500 },
    ]);
    await expect(balanceOf(db, y)).resolves.toEqual({ cents: 0, pending: 1 });
  });

  it("keeps what came between two holds of one start", async () => {
    const { fromFund, y } = await ground(db, org);
    const { gift } = await post(fromFund);
    const line = await firstLine(db, gift);
    const scope = [org.A.tenant, org.A.entity];

    await withSessions(async (giving, cutover) => {
      await giving.query("BEGIN");
      const boundary = await instant(db);
      await cutover.query("BEGIN");
      await cutover.query(HOLD, scope);
      await takeBack(giving, org.A, gift, line, 2500);
      await giving.query("COMMIT");
      await cutover.query(HOLD, scope);
      await writeStart(cutover, org.A, boundary);
      await sweep(cutover, org.A);
      await cutover.query("COMMIT");
    });

    await runWorker(db, gift);
    await expect(changesOf(db, org.A, gift)).resolves.toEqual([
      { account: y, kind: "gift_reversal", cents: -2500 },
    ]);
  });

  it("forgets only what a failed start left in the scope that it holds, and nothing once that scope has started", async () => {
    const { A, B } = org;
    const { fromFund } = await ground(db, org);
    const { gift } = await post(fromFund);
    const line = await firstLine(db, gift);

    const hold = (scope: string[]) =>
      committed(db, () => db.query(HOLD_SCOPE, scope));

    await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    await takeBack(db, A, gift, line, 2500);
    await db.query("COMMIT");
    await expect(lateFactsOf(db, A, gift)).resolves.toEqual([]);

    for (const other of [
      [B.tenant, B.entity, "usd"],
      [A.tenant, A.otherEntity, "usd"],
      [A.tenant, A.entity, "eur"],
    ]) {
      await hold(other);
      await expect(stateOf(db, gift)).resolves.toEqual({
        waiting: ["start_busy"],
        counted: [],
      });
    }

    await hold([A.tenant, A.entity, "usd"]);
    await expect(stateOf(db, gift)).resolves.toEqual({
      waiting: [],
      counted: [],
    });

    await openStart(db, A, await instant(db));
    await db.query("COMMIT");
    await takeBack(db, A, gift, line, 1500);
    await hold([A.tenant, A.entity, "usd"]);
    await expect(stateOf(db, gift)).resolves.toEqual(WAITING);
  });

  const WRONG_SCOPES: { scope: string; of: () => (string | null)[] }[] = [
    { scope: "no Tenant", of: () => [null, org.A.entity, "usd"] },
    { scope: "no Legal Entity", of: () => [org.A.tenant, null, "usd"] },
    { scope: "no currency", of: () => [org.A.tenant, org.A.entity, null] },
    { scope: "USD", of: () => [org.A.tenant, org.A.entity, "USD"] },
    { scope: "us", of: () => [org.A.tenant, org.A.entity, "us"] },
  ];

  it.each(WRONG_SCOPES)(
    "refuses to hold a scope with $scope, which would lock nothing",
    async ({ of }) => {
      await expect(launch(db, HOLD_SCOPE, of())).resolves.toMatchObject({
        ok: false,
        code: "22023",
        message: "field_account_scope_invalid",
      });
    },
  );

  const NO_HOLDS: {
    instead: string;
    run: (cutover: Client, other: Client, gift: string) => Promise<void>;
  }[] = [
    {
      instead: "while another session holds the scope",
      run: async (_cutover, other) => {
        await other.query("BEGIN");
        await other.query(HOLD, [org.A.tenant, org.A.entity]);
      },
    },
    {
      instead: "with a hold of another currency",
      run: async (cutover) => {
        await cutover.query(HOLD_SCOPE, [org.A.tenant, org.A.entity, "eur"]);
      },
    },
    {
      instead: "with a hold that was rolled back to a savepoint",
      run: async (cutover) => {
        await cutover.query("SAVEPOINT before_the_hold");
        await cutover.query(HOLD, [org.A.tenant, org.A.entity]);
        await cutover.query("ROLLBACK TO SAVEPOINT before_the_hold");
      },
    },
    {
      instead: "with only the lock of a posting",
      run: async (cutover, _other, gift) => {
        await takeBack(cutover, org.A, gift, await firstLine(db, gift), 100);
      },
    },
  ];

  it.each(NO_HOLDS)("refuses to sweep $instead", async ({ run }) => {
    const { fromFund } = await ground(db, org);
    const { gift } = await post(fromFund);

    await withSessions(async (other, cutover) => {
      await cutover.query("BEGIN");
      await run(cutover, other, gift);
      await writeStart(cutover, org.A, await instant(db));
      await expect(sweep(cutover, org.A)).rejects.toMatchObject({
        code: "55000",
        message: "field_account_gifts_not_held",
      });
    });
  });

  it("gives up at its own limit without a trace, and refuses an older snapshot, a missing hold or a missing start", async () => {
    const { fromFund, y } = await ground(db, org);
    const boundary = await instant(db);

    const staged = await stageGift(db, org.A, org.admin, [
      { amount: 900, fund: fromFund },
    ]);

    await withSessions(async (giving, cutover) => {
      await giving.query("BEGIN");
      const { posted_gift_id: gift } = await kitOf(giving).approve(staged);
      await cutover.query("BEGIN");
      await cutover.query("SET LOCAL lock_timeout='200ms'");
      const scope = [org.A.tenant, org.A.entity];
      await expect(launch(cutover, HOLD, scope)).resolves.toMatchObject({
        ok: false,
        code: "55P03",
      });
      await cutover.query("ROLLBACK");
      await giving.query("COMMIT");
      await expect(stateOf(db, gift)).resolves.toEqual({
        waiting: [],
        counted: [],
      });

      await cutover.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await expect(launch(cutover, HOLD, scope)).resolves.toMatchObject({
        ok: false,
        code: "25001",
        message: "read_committed_required",
      });
      await cutover.query("ROLLBACK");
      await cutover.query("BEGIN");
      await cutover.query(HOLD, scope);
      await expect(sweep(cutover, org.A)).rejects.toMatchObject({
        code: "55000",
        message: "field_accounts_not_started",
      });
      await cutover.query("ROLLBACK");
      await cutover.query("BEGIN");
      await writeStart(cutover, org.A, boundary);
      await expect(sweep(cutover, org.A)).rejects.toMatchObject({
        code: "55000",
        message: "field_account_gifts_not_held",
      });
      await cutover.query("ROLLBACK");

      await openStart(cutover, org.A, boundary);
      await cutover.query("COMMIT");
      await runWorker(db, gift);
    });

    await expect(balanceOf(db, y)).resolves.toEqual({ cents: 900, pending: 0 });
  });

  it("holds one Tenant, Legal Entity and currency, and nobody else", async () => {
    const { A, B, adminB } = org;
    const boundary = await instant(db);
    const openGift = await stageGift(db, B, adminB, [{ amount: 100 }]);

    await withSessions(async (giving, cutover) => {
      await giving.query("BEGIN");
      await kitOf(giving).approve(openGift);
      await cutover.query("BEGIN");
      await cutover.query("SET LOCAL lock_timeout='200ms'");
      await cutover.query(HOLD, [A.tenant, A.entity]);
      await writeStart(cutover, A, boundary);
      await giving.query("COMMIT");
      const theirs = await postGift(db, B, adminB, [{ amount: 200 }]);
      await expect(stateOf(db, theirs.gift)).resolves.toEqual({
        waiting: [],
        counted: [],
      });

      const { rows } = await committed(db, () =>
        db.query(
          `SELECT private.field_accounts_have_started($1,$2,'usd') AS held,
                  private.field_accounts_have_started($1,$2,'eur') AS currency,
                  private.field_accounts_have_started($1,$3,'usd') AS entity,
                  private.field_accounts_have_started($4,$5,'usd') AS tenant`,
          [A.tenant, A.entity, A.otherEntity, B.tenant, B.entity],
        ),
      );

      expect(rows).toEqual([
        { held: true, currency: false, entity: false, tenant: false },
      ]);
      await cutover.query("ROLLBACK");
    });
  });

  const OTHER_SCOPES = [
    {
      scope: "Legal Entity",
      side: () => ({ ...org.A, entity: org.A.otherEntity }),
      currency: "usd",
    },
    { scope: "currency", side: () => org.A, currency: "eur" },
  ];

  it.each(OTHER_SCOPES)(
    "leaves a gift alone when another $scope starts",
    async ({ side, currency }) => {
      const { fromFund } = await ground(db, org);
      const boundary = await instant(db);
      const { gift } = await post(fromFund);

      await withSessions(async (_giving, cutover) => {
        await expect(
          openStart(cutover, side(), boundary, currency),
        ).resolves.toBe(0);
        await cutover.query("COMMIT");
      });

      await expect(stateOf(db, gift)).resolves.toEqual({
        waiting: [],
        counted: [],
      });
    },
  );

  it("keeps the links as they are until the start has ended, then places the gift that waited", async () => {
    const { y, unlinked } = await ground(db, org);
    const boundary = await instant(db);
    const { gift } = await post(unlinked, 4200);

    await withSessions(async (finance, cutover) => {
      await expect(openStart(cutover, org.A, boundary)).resolves.toBe(1);
      await finance.query("BEGIN");
      const pid = await pidOf(finance);

      const links = setDirectly(
        finance,
        org.admin,
        settingArguments(org.A, y, [source("fund", unlinked)]),
      );

      await expect(blockedBy(db, pid)).resolves.toBe(true);
      await cutover.query("COMMIT");
      expect((await links).data).toMatchObject({ outcome: "applied" });
      await finance.query("COMMIT");
    });

    await expect(runWorker(db, gift)).resolves.toEqual({ outcome: "settled" });
    await expect(balanceOf(db, y)).resolves.toEqual({
      cents: 4200,
      pending: 0,
    });
  });

  it("finishes with two refunds of one gift and a start that all wait for each other's turn", async () => {
    const { fromFund, y } = await ground(db, org);
    const earlier = await post(fromFund);
    const line = await firstLine(db, earlier.gift);
    const boundary = await instant(db);
    const second = new Client({ connectionString: ADMIN_URL });
    await second.connect();

    try {
      await withSessions(async (giving, cutover) => {
        await giving.query("BEGIN");
        await takeBack(giving, org.A, earlier.gift, line, 1000);
        await cutover.query("BEGIN");
        await second.query("BEGIN");
        const pids = [await pidOf(cutover), await pidOf(second)];
        const held = launch(cutover, HOLD, [org.A.tenant, org.A.entity]);
        const writes = takeBack(second, org.A, earlier.gift, line, 1500);

        for (const pid of pids) {
          await expect(blockedBy(db, pid)).resolves.toBe(true);
        }

        await giving.query("COMMIT");
        expect(said(await held)).toBe("committed");
        await writes;
        await writeStart(cutover, org.A, boundary);
        await expect(sweep(cutover, org.A)).resolves.toBe(1);
        const commits = launch(second, "COMMIT");
        await expect(blockedBy(db, pids[1] ?? 0)).resolves.toBe(true);
        await cutover.query("COMMIT");
        expect(said(await commits)).toBe("committed");
      });
    } finally {
      await second.end();
    }

    await runWorker(db, earlier.gift);
    await expect(stateOf(db, earlier.gift)).resolves.toEqual(WAITING);
    await expect(changesOf(db, org.A, earlier.gift)).resolves.toEqual([
      { account: y, kind: "gift_reversal", cents: -1000 },
      { account: y, kind: "gift_reversal", cents: -1500 },
    ]);
    await expect(balanceOf(db, y)).resolves.toEqual({ cents: 0, pending: 1 });
  });

  it("queues each gift once, counts nothing itself and settles it once with two workers", async () => {
    const { fromFund, y } = await ground(db, org);

    const staged = await stageGift(db, org.A, org.admin, [
      { amount: 10_000, fund: fromFund },
    ]);

    await withSessions(async (first, second) => {
      await first.query("BEGIN");
      const boundary = await instant(db);
      const { posted_gift_id: gift } = await kitOf(first).approve(staged);
      await first.query("COMMIT");
      await expect(openStart(first, org.A, boundary)).resolves.toBe(1);
      await expect(sweep(first, org.A)).resolves.toBe(0);
      await first.query("COMMIT");
      await expect(stateOf(db, gift)).resolves.toEqual({
        waiting: ["start_busy"],
        counted: [],
      });
      await expect(balanceOf(db, y)).resolves.toEqual({ cents: 0, pending: 1 });

      await first.query("BEGIN");
      await role(first, "service_role");

      const { rows } = await first.query(
        "SELECT public.settle_due_field_account_gift($1) AS result",
        [gift],
      );

      expect(rows).toEqual([{ result: { outcome: "settled" } }]);
      await expect(runWorker(second, gift)).resolves.toBeNull();
      await first.query("COMMIT");
      await expect(runWorker(second, gift)).resolves.toBeNull();
      await expect(stateOf(db, gift)).resolves.toEqual({
        waiting: [],
        counted: [{ kind: "gift", cents: 10_000 }],
      });
    });
  });

  it("leaves test payments out of a production start, whichever way they arrive", async () => {
    const { fromFund } = await ground(db, org);
    const earlier = await post(fromFund);
    const line = await firstLine(db, earlier.gift);
    const boundary = await instant(db);
    const since = await post(fromFund);

    await withSessions(async (giving, cutover) => {
      await cutover.query("BEGIN");
      await cutover.query(HOLD, [org.A.tenant, org.A.entity]);
      await writeStart(cutover, org.A, boundary);

      for (const level of ["READ COMMITTED", "REPEATABLE READ"]) {
        await giving.query(`BEGIN ISOLATION LEVEL ${level}`);
        await enterProduction(giving);
        await takeBack(giving, org.A, earlier.gift, line, 1000);
        await giving.query("SET CONSTRAINTS ALL IMMEDIATE");
        await expect(
          stateOf(giving, earlier.gift),
          `${level} test payment`,
        ).resolves.toEqual({ waiting: [], counted: [] });
        await giving.query("ROLLBACK");
      }

      await enterProduction(cutover);
      await expect(sweep(cutover, org.A)).resolves.toBe(0);
      await enterProduction(cutover, org.A);
      await expect(sweep(cutover, org.A)).resolves.toBe(1);
      await expect(stateOf(cutover, since.gift)).resolves.toEqual({
        waiting: ["start_busy"],
        counted: [],
      });
      await cutover.query("ROLLBACK");
    });
  });
});
