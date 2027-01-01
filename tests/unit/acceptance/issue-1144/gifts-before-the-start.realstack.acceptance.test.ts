import { readFileSync } from "node:fs";
import path from "node:path";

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

import { addFund } from "../issue-1055/fund-mapping-harness";
import { catalogOf } from "../issue-1133/support-assignment-harness";
import { GIFTS_AT_THE_START_MIGRATION } from "../issue-1140/occurrences-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  feeFund,
} from "../issue-2681/wp8a-rest2a-harness";
import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";
import {
  HOLD,
  balanceOf,
  changesOf,
  firstLine,
  forgetStarts,
  ground,
  instant,
  kitOf,
  lateFactsOf,
  linesOf,
  linkFund,
  linkTo,
  openStart,
  organization,
  postGift,
  runWorker,
  startsByScope,
  stateOf,
  takeBack,
  withSessions,
  writeStart,
} from "./cutover-gifts-harness";
import type { Organization, Places } from "./cutover-gifts-harness";
import { committed, source } from "./support-sources-harness";

const inside = (name: string) =>
  readFileSync(
    path.resolve(import.meta.dirname, "../../../../supabase/migrations", name),
    "utf-8",
  )
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

const NOTHING = { cents: 0, pending: 0 };
const ONE_WAITS = { cents: 0, pending: 1 };
const WAITING = { waiting: ["needs_opening"], counted: [] };
const NO_WORK = { waiting: [], counted: [] };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1144 gifts from before the start", () => {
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

  const post = (...lines: Parameters<typeof postGift>[3]) =>
    postGift(db, org.A, org.admin, lines);

  const correct = (
    gift: string,
    action: string,
    proposal: Parameters<ReturnType<typeof kitOf>["correct"]>[3],
    client = db,
  ) =>
    committed(client, () =>
      kitOf(client).correct(org.admin, gift, action, proposal),
    );

  const start = (
    whileOpen: (giving: Client) => Promise<void> = async () => {},
  ) =>
    withSessions(async (giving, cutover) => {
      await openStart(cutover, org.A, await instant(db));
      await whileOpen(giving);
      await cutover.query("COMMIT");
    });

  const waitingChanges = (gift: string) => changesOf(db, org.A, gift);

  async function giftsWorkedThrough() {
    const { rows } = await db.query(
      `SELECT COALESCE(sum(f.calls), 0)::int AS gifts FROM pg_stat_xact_user_functions AS f
        WHERE f.schemaname = 'private' AND f.funcname = 'field_account_line_changes'`,
    );

    return readInteger(readRow(rows[0]).gifts);
  }

  async function readsOf(account: string) {
    await db.query("BEGIN");

    try {
      await db.query("SET LOCAL track_functions = 'pl'");
      const before = await giftsWorkedThrough();
      const { pending } = await balanceOf(db, account);
      const workedThrough = (await giftsWorkedThrough()) - before;

      const list = await db.query(
        `SELECT count(DISTINCT w.posted_gift_id)::int AS gifts FROM private.field_account_gift_work AS w
          CROSS JOIN LATERAL private.field_account_waiting_changes(w.tenant_id, w.posted_gift_id) AS c
           JOIN private.field_accounts AS a ON a.id = c.field_account_id
          WHERE a.support_assignment_id = $1`,
        [account],
      );

      return {
        pending,
        listed: readRow(list.rows[0]).gifts,
        workedThrough,
      };
    } finally {
      await db.query("ROLLBACK");
    }
  }

  it("counts what the list holds, and works through only the gifts that moved", async () => {
    const { x, y, worker, toFund, fromFund, unlinked } = await ground(db, org);

    const shared = await post(
      { amount: 1000, fund: toFund },
      { amount: 1000, fund: fromFund },
    );

    const toWorker = await post({ amount: 1000, missionary: worker });
    const toFrom = await post({ amount: 1000, fund: fromFund });
    const moved = await post({ amount: 1000, fund: fromFund });
    const nobodys = await post({ amount: 1000, fund: unlinked });
    const [ofX = "", ofY = ""] = await linesOf(db, shared.gift);
    const lineOfMoved = await firstLine(db, moved.gift);
    await takeBack(db, org.A, shared.gift, ofY, 100);
    await correct(moved.gift, "fund_correction", {
      lineId: lineOfMoved,
      fundId: toFund,
    });
    await start();
    await takeBack(db, org.A, shared.gift, ofX, 200);

    for (const { gift } of [toWorker, toFrom, moved, nobodys]) {
      await takeBack(db, org.A, gift, await firstLine(db, gift), 300);
    }

    await expect(readsOf(x)).resolves.toEqual({
      pending: 3,
      listed: 3,
      workedThrough: 1,
    });
    await expect(readsOf(y)).resolves.toEqual({
      pending: 1,
      listed: 1,
      workedThrough: 1,
    });
  });

  it("counts a late change of a whole gift on each account that shares it", async () => {
    const { x, y, toFund, fromFund } = await ground(db, org);

    const { gift } = await post(
      { amount: 3000, fund: toFund },
      { amount: 1000, fund: fromFund },
    );

    await db.query("BEGIN");

    try {
      await allowOlderEntriesWithoutLine(db);
      await writeStart(db, org.A, await instant(db));
      await takeBack(db, org.A, gift, null, 400);
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await expect(stateOf(db, gift)).resolves.toEqual(WAITING);
      const changes = await waitingChanges(gift);
      expect(changes).toHaveLength(2);
      expect(changes).toEqual(
        expect.arrayContaining([
          { account: x, kind: "gift_reversal", cents: -300 },
          { account: y, kind: "gift_reversal", cents: -100 },
        ]),
      );
      await expect(balanceOf(db, x)).resolves.toEqual(ONE_WAITS);
      await expect(balanceOf(db, y)).resolves.toEqual(ONE_WAITS);
    } finally {
      await db.query("ROLLBACK");
    }
  });

  it("shows a counted gift as pending only while a change of it is missing", async () => {
    const { y, fromFund } = await ground(db, org);
    await start();
    const { gift } = await post({ amount: 5000, fund: fromFund });
    const line = await firstLine(db, gift);
    await takeBack(db, org.A, gift, line, 1000);
    await expect(balanceOf(db, y)).resolves.toEqual({
      cents: 4000,
      pending: 0,
    });

    await withSessions(async (giving, cutover) => {
      await cutover.query("BEGIN");
      await cutover.query(HOLD, [org.A.tenant, org.A.entity]);
      await correct(gift, "anonymity_correction", { anonymous: true }, giving);
      await expect(stateOf(db, gift)).resolves.toMatchObject({
        waiting: ["start_busy"],
      });
      await expect(balanceOf(db, y)).resolves.toEqual({
        cents: 4000,
        pending: 0,
      });
      await takeBack(giving, org.A, gift, line, 500);
      await expect(balanceOf(db, y)).resolves.toEqual({
        cents: 4000,
        pending: 1,
      });
      await cutover.query("ROLLBACK");
    });

    await expect(runWorker(db, gift)).resolves.toEqual({ outcome: "settled" });
    await expect(balanceOf(db, y)).resolves.toEqual({
      cents: 3500,
      pending: 0,
    });
  });

  interface WholeLine {
    readonly gift: string;
    readonly line: string;
    readonly cents: number;
    readonly fund: string;
  }

  const LATE = [
    {
      change: "refund",
      changes: (x: string, y: string) => [
        { account: y, kind: "gift_reversal", cents: -6000 },
        { account: x, kind: "gift_reversal", cents: -4000 },
      ],
      make: (client: Client, { gift, line, cents }: WholeLine) =>
        takeBack(client, org.A, gift, line, cents),
    },
    {
      change: "move to a fund without an account",
      changes: (x: string, y: string) => [
        { account: y, kind: "gift_moved", cents: -6000 },
        { account: null, kind: "gift_moved", cents: 6000 },
        { account: x, kind: "gift_moved", cents: -4000 },
        { account: null, kind: "gift_moved", cents: 4000 },
      ],
      make: (client: Client, { gift, line, fund }: WholeLine) =>
        kitOf(client).correct(org.admin, gift, "fund_correction", {
          lineId: line,
          fundId: fund,
        }),
    },
  ];

  it.each(LATE)(
    "counts a late $change only on the account that it touches, even from a transaction that began before the boundary",
    async ({ changes, make }) => {
      const { x, y, toFund, fromFund, unlinked } = await ground(db, org);

      const { gift } = await post(
        { amount: 4000, fund: toFund },
        { amount: 6000, fund: fromFund },
      );

      const [ofX = "", ofY = ""] = await linesOf(db, gift);
      const late = { gift, fund: unlinked };

      await withSessions(async (giving, cutover) => {
        await giving.query("BEGIN");
        await openStart(cutover, org.A, await instant(db));
        await cutover.query("COMMIT");
        await expect(balanceOf(db, x)).resolves.toEqual(NOTHING);
        await expect(balanceOf(db, y)).resolves.toEqual(NOTHING);
        await committed(db, async () => {
          await make(db, { ...late, line: ofY, cents: 6000 });
        });
        await expect(balanceOf(db, x)).resolves.toEqual(NOTHING);
        await expect(balanceOf(db, y)).resolves.toEqual(ONE_WAITS);
        await make(giving, { ...late, line: ofX, cents: 4000 });
        await giving.query("COMMIT");
      });

      await expect(stateOf(db, gift)).resolves.toEqual(WAITING);
      await expect(balanceOf(db, x)).resolves.toEqual(ONE_WAITS);
      await expect(balanceOf(db, y)).resolves.toEqual(ONE_WAITS);
      await expect(waitingChanges(gift)).resolves.toEqual(changes(x, y));
    },
  );

  it("lists each change since the start by itself, and none that the opening holds", async () => {
    const { x, y, toFund, fromFund } = await ground(db, org);
    const { staged, gift } = await post({ amount: 10_000, fund: fromFund });
    const line = await firstLine(db, gift);

    const refund = (cents: number) =>
      committed(db, () =>
        kitOf(db).event(staged, "refund", "succeeded", cents),
      );

    await refund(1000);
    await start();
    await expect(stateOf(db, gift)).resolves.toEqual(NO_WORK);
    await refund(2500);
    await correct(gift, "fund_correction", { lineId: line, fundId: toFund });

    const changes = [
      { account: y, kind: "gift_reversal", cents: -2500 },
      { account: y, kind: "gift_moved", cents: -6500 },
      { account: x, kind: "gift_moved", cents: 6500 },
    ];

    await expect(waitingChanges(gift)).resolves.toEqual(changes);
    await expect(runWorker(db, gift)).resolves.toEqual({
      outcome: "needs_opening",
    });
    await expect(runWorker(db, gift)).resolves.toBeNull();
    await expect(stateOf(db, gift)).resolves.toEqual(WAITING);
    await expect(waitingChanges(gift)).resolves.toEqual(changes);
    await expect(balanceOf(db, x)).resolves.toEqual(ONE_WAITS);
    await expect(balanceOf(db, y)).resolves.toEqual(ONE_WAITS);
  });

  const sisterOf = async (assignment: string) => {
    const { rows } = await db.query(
      `INSERT INTO private.field_support_assignments (tenant_id, legal_entity_id, label,
         created_at, created_by, created_by_assignment_id, command_id)
       SELECT tenant_id, legal_entity_id, label || ' abroad', created_at, created_by,
              created_by_assignment_id, gen_random_uuid()
         FROM private.field_support_assignments WHERE id=$1 RETURNING id`,
      [assignment],
    );

    return readRowId(rows[0]);
  };

  const UNPLACED: {
    because: string;
    prepare: (places: Places) => Promise<() => Promise<string>>;
  }[] = [
    {
      because: "nobody has linked its fund",
      prepare: ({ y, unlinked }) =>
        Promise.resolve(async () => {
          await committed(db, () => linkFund(db, org, y, unlinked));

          return y;
        }),
    },
    {
      because: "the assignment of its fund has no account in the currency",
      prepare: async ({ y, unlinked }) => {
        const abroad = await sisterOf(y);
        await committed(db, () => linkFund(db, org, abroad, unlinked));

        return async () => {
          await db.query(
            `INSERT INTO private.field_accounts
               (tenant_id, legal_entity_id, support_assignment_id, currency, currency_version)
             SELECT tenant_id, legal_entity_id, $2, currency, currency_version
               FROM private.field_accounts WHERE support_assignment_id=$1`,
            [y, abroad],
          );

          return abroad;
        };
      },
    },
  ];

  it.each(UNPLACED)(
    "keeps a late change on the list, and on no account, while $because",
    async ({ prepare }) => {
      const places = await ground(db, org);
      const giveAccount = await prepare(places);
      const { gift } = await post({ amount: 3000, fund: places.unlinked });
      await start();
      await takeBack(db, org.A, gift, await firstLine(db, gift), 500);

      const change = (account: string | null) => [
        { account, kind: "gift_reversal", cents: -500 },
      ];

      await expect(runWorker(db, gift)).resolves.toEqual({
        outcome: "needs_opening",
      });
      await expect(stateOf(db, gift)).resolves.toEqual(WAITING);
      await expect(waitingChanges(gift)).resolves.toEqual(change(null));
      await expect(balanceOf(db, places.x)).resolves.toEqual(NOTHING);
      await expect(balanceOf(db, places.y)).resolves.toEqual(NOTHING);

      const account = await giveAccount();
      await expect(waitingChanges(gift)).resolves.toEqual(change(account));
      await expect(balanceOf(db, account)).resolves.toEqual(ONE_WAITS);
    },
  );

  it("keeps a late change open, and off the account, while the assignment of its fund has an account only in another currency", async () => {
    const { y, unlinked } = await ground(db, org);
    const { gift } = await post({ amount: 3000, fund: unlinked });
    await start();
    await db.query("BEGIN");

    try {
      const abroad = await sisterOf(y);
      await db.query(
        `WITH confirmed AS (
           INSERT INTO private.field_account_default_currencies
             (tenant_id, legal_entity_id, version, currency, effective_from,
              confirmed_by, confirmed_by_assignment_id, command_id)
           SELECT tenant_id, legal_entity_id, 2, 'eur', now(),
                  confirmed_by, confirmed_by_assignment_id, gen_random_uuid()
             FROM private.field_account_default_currencies WHERE legal_entity_id=$1)
         INSERT INTO private.field_accounts
           (tenant_id, legal_entity_id, support_assignment_id, currency, currency_version)
         SELECT tenant_id, legal_entity_id, id, 'eur', 2
           FROM private.field_support_assignments WHERE id=$2`,
        [org.A.entity, abroad],
      );
      await writeStart(db, org.A, await instant(db), "eur");
      await linkFund(db, org, abroad, unlinked);
      await takeBack(db, org.A, gift, await firstLine(db, gift), 500);
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await expect(stateOf(db, gift)).resolves.toEqual(WAITING);
      await expect(waitingChanges(gift)).resolves.toEqual([
        { account: null, kind: "gift_reversal", cents: -500 },
      ]);
      await expect(balanceOf(db, abroad)).resolves.toEqual(NOTHING);
    } finally {
      await db.query("ROLLBACK");
    }
  });

  it("takes the place of a late move from the links at the time of the move, not of the gift", async () => {
    const { y, fromFund, unlinked } = await ground(db, org);
    await committed(db, () => linkFund(db, org, y, unlinked));
    await committed(db, () => linkFund(db, org, null, unlinked, 1));
    const { gift } = await post({ amount: 3000, fund: fromFund });
    await start();
    const withoutAccount = await sisterOf(y);
    await committed(db, () => linkFund(db, org, withoutAccount, unlinked, 2));
    await correct(gift, "fund_correction", {
      lineId: await firstLine(db, gift),
      fundId: unlinked,
    });
    await expect(waitingChanges(gift)).resolves.toEqual([
      { account: y, kind: "gift_moved", cents: -3000 },
      { account: null, kind: "gift_moved", cents: 3000 },
    ]);
  });

  it("leaves no work for a late move between two funds of one account, and lists only what follows it", async () => {
    const { x, worker, toFund } = await ground(db, org);
    const during = await post({ amount: 10_000, missionary: worker });
    const later = await post({ amount: 10_000, missionary: worker });
    const line = await firstLine(db, later.gift);

    await start(async (giving) => {
      await correct(
        during.gift,
        "fund_correction",
        { lineId: await firstLine(db, during.gift), fundId: toFund },
        giving,
      );
      await expect(stateOf(db, during.gift)).resolves.toEqual({
        waiting: ["start_busy"],
        counted: [],
      });
    });

    await expect(balanceOf(db, x)).resolves.toEqual(NOTHING);
    await expect(runWorker(db, during.gift)).resolves.toEqual({
      outcome: "settled",
    });
    await expect(stateOf(db, during.gift)).resolves.toEqual(NO_WORK);

    await correct(later.gift, "fund_correction", {
      lineId: line,
      fundId: toFund,
    });
    await expect(stateOf(db, later.gift)).resolves.toEqual(NO_WORK);
    await takeBack(db, org.A, later.gift, line, 700);
    await expect(stateOf(db, later.gift)).resolves.toEqual(WAITING);
    await expect(waitingChanges(later.gift)).resolves.toEqual([
      { account: x, kind: "gift_reversal", cents: -700 },
    ]);
  });

  it("keeps a late move between two funds that nobody linked until both count for one account", async () => {
    const { x, unlinked } = await ground(db, org);

    const other = await committed(db, () =>
      addFund(db, org.A, "Clean water reserve"),
    );

    const { gift } = await post({ amount: 10_000, fund: unlinked });
    await start();
    await correct(gift, "fund_correction", {
      lineId: await firstLine(db, gift),
      fundId: other,
    });

    const into = { account: null, kind: "gift_moved", cents: 10_000 };
    const outOf = { kind: "gift_moved", cents: -10_000 };
    await expect(runWorker(db, gift)).resolves.toEqual({
      outcome: "needs_opening",
    });
    await expect(runWorker(db, gift)).resolves.toBeNull();
    await expect(waitingChanges(gift)).resolves.toEqual([
      { ...outOf, account: null },
      into,
    ]);

    await committed(db, () => linkFund(db, org, x, unlinked));
    await expect(runWorker(db, gift)).resolves.toEqual({
      outcome: "needs_opening",
    });
    await expect(waitingChanges(gift)).resolves.toEqual([
      { ...outOf, account: x },
      into,
    ]);
    await expect(balanceOf(db, x)).resolves.toEqual(ONE_WAITS);

    await committed(db, () => linkFund(db, org, x, other));
    await expect(balanceOf(db, x)).resolves.toEqual(NOTHING);
    await expect(runWorker(db, gift)).resolves.toEqual({ outcome: "settled" });
    await expect(stateOf(db, gift)).resolves.toEqual(NO_WORK);
  });

  it("leaves no work for a late change on a fund that counted for nobody when the gift came, and links it to nothing later", async () => {
    const { y, unlinked } = await ground(db, org);
    await committed(db, () => linkFund(db, org, y, unlinked));
    await committed(db, () => linkFund(db, org, null, unlinked, 1));
    const { gift } = await post({ amount: 3000, fund: unlinked });
    await start();
    await takeBack(db, org.A, gift, await firstLine(db, gift), 500);
    await expect(waitingChanges(gift)).resolves.toEqual([]);
    await expect(stateOf(db, gift)).resolves.toEqual(NO_WORK);
    await committed(db, () => linkFund(db, org, y, unlinked, 2));
    await expect(balanceOf(db, y)).resolves.toEqual(NOTHING);
  });

  it("decides nothing about a late move while a link of its funds is changing", async () => {
    const { x, y, worker, toFund, fromFund } = await ground(db, org);

    const { gift } = await post(
      { amount: 6000, missionary: worker },
      { amount: 4000, fund: fromFund },
    );

    const lineId = await firstLine(db, gift);
    await start();

    await withSessions(async (giving, finance) => {
      await finance.query("BEGIN");
      await linkFund(finance, org, y, toFund, 1);
      await correct(
        gift,
        "fund_correction",
        { lineId, fundId: toFund },
        giving,
      );
      await expect(stateOf(db, gift)).resolves.toEqual({
        waiting: ["link_busy"],
        counted: [],
      });
      await expect(balanceOf(db, y)).resolves.toEqual(NOTHING);
      await finance.query("COMMIT");
    });

    await expect(runWorker(db, gift)).resolves.toEqual({
      outcome: "needs_opening",
    });
    await expect(waitingChanges(gift)).resolves.toEqual([
      { account: x, kind: "gift_moved", cents: -6000 },
      { account: y, kind: "gift_moved", cents: 6000 },
    ]);
    await expect(balanceOf(db, x)).resolves.toEqual(ONE_WAITS);
    await expect(balanceOf(db, y)).resolves.toEqual(ONE_WAITS);
  });

  const stagedBefore = (line: Parameters<typeof post>[0]) =>
    committed(db, () =>
      kitOf(db, () => Math.floor(Date.now() / 1000) - 172_800).stage(
        org.A,
        org.admin,
        { lines: [line] },
      ),
    );

  const approve = async (staged: Awaited<ReturnType<typeof stagedBefore>>) =>
    (await committed(db, () => kitOf(db).approve(staged))).posted_gift_id;

  it("shows a gift that was paid before the start and posted after it", async () => {
    const { y, fromFund } = await ground(db, org);
    const staged = await stagedBefore({ amount: 8000, fund: fromFund });
    await start();
    const gift = await approve(staged);
    await expect(stateOf(db, gift)).resolves.toEqual(WAITING);
    await expect(waitingChanges(gift)).resolves.toEqual([
      { account: y, kind: "gift", cents: 8000 },
    ]);
    await expect(balanceOf(db, y)).resolves.toEqual(ONE_WAITS);
  });

  const TARGETS = [
    {
      target: "fund",
      line: ({ fromFund }: Places) => ({ amount: 8000, fund: fromFund }),
      link: ({ fromFund }: Places, version: number) =>
        source("fund", fromFund, version),
    },
    {
      target: "worker",
      line: ({ worker }: Places) => ({ amount: 8000, missionary: worker }),
      link: ({ worker }: Places, version: number) =>
        source("missionary", worker, version),
    },
  ];

  it.each(TARGETS)(
    "decides nothing about a gift that came late for a $target while the $target is being linked",
    async ({ line, link }) => {
      const places = await ground(db, org);
      const { y } = places;
      await committed(db, () => linkTo(db, org, null, link(places, 1)));
      const staged = await stagedBefore(line(places));
      await start();

      const gift = await withSessions(async (_giving, finance) => {
        await finance.query("BEGIN");
        await linkTo(finance, org, y, link(places, 2));
        const posted = await approve(staged);
        await expect(stateOf(db, posted)).resolves.toEqual({
          waiting: ["link_busy"],
          counted: [],
        });
        await expect(runWorker(db, posted)).resolves.toEqual({
          outcome: "link_busy",
        });
        await finance.query("COMMIT");

        return posted;
      });

      await expect(runWorker(db, gift)).resolves.toEqual({
        outcome: "needs_opening",
      });
      await expect(waitingChanges(gift)).resolves.toEqual([
        { account: y, kind: "gift", cents: 8000 },
      ]);
      await expect(balanceOf(db, y)).resolves.toEqual(ONE_WAITS);
    },
  );

  it("leaves a late move to the worker when its snapshot is older than the link of the fund that it goes to", async () => {
    const { y, toFund, unlinked } = await ground(db, org);
    await committed(db, () => linkFund(db, org, y, unlinked));
    await committed(db, () => linkFund(db, org, null, unlinked, 1));
    await committed(db, () => linkFund(db, org, null, toFund, 1));
    const { gift } = await post({ amount: 3000, fund: unlinked });
    const lineId = await firstLine(db, gift);
    await start();

    await withSessions(async (giving, finance) => {
      await finance.query("BEGIN");
      await linkFund(finance, org, y, toFund, 2);
      await giving.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await giving.query("SELECT count(*) FROM public.tenants");
      await finance.query("COMMIT");
      await kitOf(giving).correct(org.admin, gift, "fund_correction", {
        lineId,
        fundId: toFund,
      });
      await giving.query("COMMIT");
    });

    await expect(stateOf(db, gift)).resolves.toEqual({
      waiting: ["start_busy"],
      counted: [],
    });
    await expect(runWorker(db, gift)).resolves.toEqual({
      outcome: "needs_opening",
    });
    await expect(waitingChanges(gift)).resolves.toEqual([
      { account: y, kind: "gift_moved", cents: 3000 },
    ]);
  });

  const NAMES = [
    { action: "anonymity_correction", proposal: () => ({ anonymous: true }) },
    {
      action: "designation_correction",
      proposal: (lineId: string) => ({ lineId, designation: "Clean water" }),
    },
  ];

  it.each(NAMES)(
    "leaves no work for an $action, which moves no money",
    async ({ action, proposal }) => {
      const { y, fromFund } = await ground(db, org);
      const early = await post({ amount: 10_000, fund: fromFund });
      const later = await post({ amount: 10_000, fund: fromFund });
      const line = await firstLine(db, early.gift);

      await start(async (giving) => {
        await correct(early.gift, action, proposal(line), giving);
        await expect(stateOf(db, early.gift)).resolves.toEqual({
          waiting: ["start_busy"],
          counted: [],
        });
      });

      await expect(balanceOf(db, y)).resolves.toEqual(NOTHING);
      await expect(runWorker(db, early.gift)).resolves.toEqual({
        outcome: "settled",
      });
      await expect(stateOf(db, early.gift)).resolves.toEqual(NO_WORK);

      const own = await firstLine(db, later.gift);
      await correct(later.gift, action, proposal(own));
      await expect(stateOf(db, later.gift)).resolves.toEqual(NO_WORK);
      await takeBack(db, org.A, later.gift, own, 700);
      await expect(stateOf(db, later.gift)).resolves.toEqual(WAITING);
      await expect(runWorker(db, later.gift)).resolves.toEqual({
        outcome: "needs_opening",
      });
      await expect(balanceOf(db, y)).resolves.toEqual(ONE_WAITS);
    },
  );

  it("leaves no work when only the fee cover of an earlier gift goes back", async () => {
    const { y, fromFund } = await ground(db, org);
    const fees = await committed(db, () => feeFund(db, org.A));

    const { gift } = await post(
      { amount: 10_000, fund: fromFund },
      { amount: 300, fund: fees, fee: true },
    );

    const [, feeLine] = await linesOf(db, gift);
    await start();
    await takeBack(db, org.A, gift, feeLine ?? "", 300);
    await expect(stateOf(db, gift)).resolves.toEqual(NO_WORK);
    await expect(balanceOf(db, y)).resolves.toEqual(NOTHING);
  });

  it("keeps every waiting gift when its down file runs, and is the same again after it is reapplied", async () => {
    const { fromFund } = await ground(db, org);
    const old = await post({ amount: 1000, fund: fromFund });
    const changed = await post({ amount: 2000, fund: fromFund });
    const elsewhere = await postGift(db, org.B, org.adminB, [{ amount: 300 }]);

    await start(async (giving) => {
      await takeBack(
        giving,
        org.A,
        changed.gift,
        await firstLine(db, changed.gift),
        200,
      );
    });
    await takeBack(db, org.A, old.gift, await firstLine(db, old.gift), 100);
    await withSessions(async (giving, cutover) => {
      await openStart(cutover, org.B, await instant(db));
      await takeBack(
        giving,
        org.B,
        elsewhere.gift,
        await firstLine(db, elsewhere.gift),
        30,
      );
      await cutover.query("ROLLBACK");
    });

    const reasons = async () => {
      const { rows } = await db.query(
        `SELECT w.posted_gift_id AS gift, w.reason FROM private.field_account_gift_work AS w
          WHERE w.posted_gift_id = ANY ($1) ORDER BY w.reason`,
        [[old.gift, changed.gift, elsewhere.gift]],
      );

      return readRows(rows);
    };

    await expect(reasons()).resolves.toEqual([
      { gift: old.gift, reason: "needs_opening" },
      expect.objectContaining({ reason: "start_busy" }),
      expect.objectContaining({ reason: "start_busy" }),
    ]);
    await db.query("BEGIN");

    try {
      const catalog = await catalogOf(db);
      await db.query(inside(`rollback_${GIFTS_AT_THE_START_MIGRATION}`));
      await expect(reasons()).resolves.toEqual([
        { gift: changed.gift, reason: "link_busy" },
        { gift: old.gift, reason: "needs_opening" },
      ]);

      const { rows } = await db.query(
        `SELECT p.proname FROM pg_proc AS p
          WHERE p.proname ~ 'field_account.*(start_lock|test_payment|waiting_changes|are_held|since_start)|hold_field_account'
             OR (p.proname = 'process_field_account_gift' AND p.pronargs > 3)`,
      );

      expect(rows).toEqual([]);
      await db.query(inside(GIFTS_AT_THE_START_MIGRATION));
      await db.query(
        "ALTER TABLE private.field_account_gift_work VALIDATE CONSTRAINT field_account_gift_work_reason_check",
      );
      await expect(catalogOf(db)).resolves.toEqual(catalog);
    } finally {
      await db.query("ROLLBACK");
    }
  });

  const CLOSES = [
    {
      leaves: "gives the close its first version of the late facts back",
      prepare: "CREATE TABLE IF NOT EXISTS private.field_account_closes ()",
      late: ["gift"],
      none: [],
    },
    {
      leaves: "takes the late facts away where no close needs them",
      prepare:
        "ALTER TABLE IF EXISTS private.field_account_closes RENAME TO al1144_fixture_closes",
      late: null,
      none: null,
    },
  ];

  it.each(CLOSES)(
    "$leaves when its down file runs, and knows them again after it is reapplied",
    async ({ prepare, late, none }) => {
      const { fromFund } = await ground(db, org);
      const changed = await post({ amount: 1000, fund: fromFund });
      const before = await post({ amount: 1000, fund: fromFund });
      await takeBack(
        db,
        org.A,
        before.gift,
        await firstLine(db, before.gift),
        100,
      );

      await withSessions(async (giving, cutover) => {
        await giving.query("BEGIN");
        await openStart(cutover, org.A, await instant(db));
        await cutover.query("COMMIT");
        const line = await firstLine(db, changed.gift);
        await takeBack(giving, org.A, changed.gift, line, 200);
        await giving.query("COMMIT");
      });

      const factsOf = async (gift: string) => {
        const { rows } = await db.query(
          "SELECT to_regprocedure('private.field_account_late_sources(uuid,uuid)') IS NOT NULL AS there",
        );

        return readRow(rows[0]).there === true
          ? await lateFactsOf(db, org.A, gift)
          : null;
      };

      await expect(factsOf(changed.gift)).resolves.toEqual(["-200"]);
      await db.query("BEGIN");

      try {
        await db.query(prepare);
        await db.query(inside(`rollback_${GIFTS_AT_THE_START_MIGRATION}`));
        await expect(factsOf(changed.gift)).resolves.toEqual(late);
        await expect(factsOf(before.gift)).resolves.toEqual(none);

        await db.query(inside(GIFTS_AT_THE_START_MIGRATION));
        await expect(factsOf(changed.gift)).resolves.toEqual(["-200"]);
        await expect(factsOf(before.gift)).resolves.toEqual([]);
      } finally {
        await db.query("ROLLBACK");
      }
    },
  );

  it("opens none of its functions to anyone but the owner", async () => {
    const { rows } = await db.query(
      `SELECT p.oid::regprocedure::text AS fn, r.rolname AS who
         FROM pg_proc AS p
         CROSS JOIN pg_roles AS r
        WHERE p.oid = ANY (ARRAY[
                'private.field_account_start_lock(uuid,uuid,text)',
                'private.field_account_test_payment(uuid,uuid)',
                'private.field_account_late_sources(uuid,uuid)',
                'private.field_account_waiting_changes(uuid,uuid)',
                'private.hold_field_account_gift_links(uuid,uuid)',
                'private.field_account_gifts_are_held(uuid,uuid,text)',
                'private.hold_field_account_gifts(uuid,uuid,text)',
                'private.queue_field_account_gifts_since_start(uuid,uuid,text)',
                'private.process_field_account_gift(uuid,uuid,boolean)',
                'private.process_field_account_gift(uuid,uuid,boolean,uuid)',
                'private.field_account_live_balance(uuid,uuid)']::regprocedure[])
          AND r.rolname IN ('anon','authenticated','service_role','tenant_guard')
          AND has_function_privilege(r.oid, p.oid, 'EXECUTE')`,
    );

    expect(rows).toEqual([]);
  });
});
