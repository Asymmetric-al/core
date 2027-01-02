import type { JsonObject } from "@asym/database/types";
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
import { z } from "zod";

import { addFund } from "../issue-1055/fund-mapping-harness";
import {
  append,
  onAccount,
  onControl,
} from "../issue-1140/occurrences-harness";
import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  feeFund,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  HOLD,
  balanceOf,
  changesOf,
  firstLine,
  forgetStarts,
  ground,
  importGifts,
  instant,
  kitOf,
  lateFactsOf,
  linesOf,
  linkFund,
  openStart,
  organization,
  postGift,
  runWorker,
  startsByScope,
  stateOf,
  sweep,
  takeBack,
  withSessions,
  writeStart,
} from "./cutover-gifts-harness";
import type { Organization, Places } from "./cutover-gifts-harness";
import { committed } from "./support-sources-harness";

const NOTHING = { cents: 0, pending: 0 };
const ONE_WAITS = { cents: 0, pending: 1 };
const NO_WORK = { waiting: [], counted: [] };

const listed = z.array(
  z.object({
    account: z.string().nullable(),
    kind: z.string(),
    cents: z.number(),
    coverage: z.array(
      z.object({
        source_kind: z.string(),
        source_id: z.string(),
        posted_gift_line_id: z.string(),
      }),
    ),
  }),
);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1144 changes that an opening lacks", () => {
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

  const listOf = async (gift: string) => {
    const { rows } = await db.query(
      `SELECT c.field_account_id AS account, c.kind, c.amount_minor::int AS cents, c.coverage
         FROM private.field_account_waiting_changes($1,$2) WITH ORDINALITY AS c ORDER BY c.ordinality`,
      [org.A.tenant, gift],
    );

    return listed.parse(rows);
  };

  const timeOf = async (query: string, gift: string) => {
    const { rows } = await db.query(query, [gift]);

    return readText(readRow(rows[0]).at);
  };

  const recordedSince = async (gift: string, boundary: string) => {
    const { rows } = await db.query(
      "SELECT recorded_at >= $3 AS since FROM private.field_account_waiting_changes($1,$2)",
      [org.A.tenant, gift, boundary],
    );

    return readRows(rows).map(({ since }) => since);
  };

  const correct = (
    client: Client,
    gift: string,
    action: string,
    proposal: JsonObject,
  ) => kitOf(client).correct(org.admin, gift, action, proposal);

  const start = async (cutover: Client, boundary?: string) => {
    const at = boundary ?? (await instant(db));
    const queued = await openStart(cutover, org.A, at);
    await cutover.query("COMMIT");

    return queued;
  };

  interface Refunds {
    readonly giving: Client;
    readonly cutover: Client;
    readonly opening: (client: Client) => Promise<string>;
    readonly late: (client: Client) => Promise<string>;
  }

  const SEQUENCES: {
    refund: string;
    run: (refunds: Refunds) => Promise<void>;
  }[] = [
    {
      refund: "began before the opening's last one and ends before the sweep",
      run: async ({ giving, cutover, opening, late }) => {
        await giving.query("BEGIN");
        await opening(db);
        const boundary = await instant(db);
        await cutover.query("BEGIN");
        await cutover.query(HOLD, [org.A.tenant, org.A.entity]);
        await late(giving);
        await giving.query("COMMIT");
        await writeStart(cutover, org.A, boundary);
        await sweep(cutover, org.A);
        await cutover.query("COMMIT");
      },
    },
    {
      refund: "began before the opening's last one and ends after the sweep",
      run: async ({ giving, cutover, opening, late }) => {
        await giving.query("BEGIN");
        await opening(db);
        await openStart(cutover, org.A, await instant(db));
        await late(giving);
        await giving.query("COMMIT");
        await cutover.query("COMMIT");
      },
    },
    {
      refund: "began before the opening's last one and ends after the start",
      run: async ({ giving, cutover, opening, late }) => {
        await giving.query("BEGIN");
        await opening(db);
        await start(cutover);
        await late(giving);
        await giving.query("COMMIT");
      },
    },
    {
      refund: "came after the opening's last one and after the boundary",
      run: async ({ cutover, opening, late }) => {
        await opening(db);
        const boundary = await instant(db);
        await late(db);
        await start(cutover, boundary);
      },
    },
  ];

  it.each(SEQUENCES)("lists only the refund that $refund", async ({ run }) => {
    const { x, y, toFund, fromFund } = await ground(db, org);

    const { gift } = await post(
      { amount: 6000, fund: toFund },
      { amount: 4000, fund: fromFund },
    );

    const [ofX = "", ofY = ""] = await linesOf(db, gift);
    const onX = { account: x, kind: "gift_reversal", cents: -1500 };
    const onY = { account: y, kind: "gift_reversal", cents: -500 };

    await withSessions((giving, cutover) =>
      run({
        giving,
        cutover,
        opening: (client) => takeBack(client, org.A, gift, ofY, 1000),
        late: (client) => takeBack(client, org.A, gift, ofX, 1500),
      }),
    );

    await runWorker(db, gift);
    await expect(changesOf(db, org.A, gift)).resolves.toEqual([onX]);
    await expect(balanceOf(db, x)).resolves.toEqual(ONE_WAITS);
    await expect(balanceOf(db, y)).resolves.toEqual(NOTHING);

    await takeBack(db, org.A, gift, ofY, 500);
    await expect(changesOf(db, org.A, gift)).resolves.toEqual([onX, onY]);
    await expect(balanceOf(db, y)).resolves.toEqual(ONE_WAITS);
    await expect(lateFactsOf(db, org.A, gift)).resolves.toEqual([
      "-1500",
      "-500",
    ]);
  });

  interface SplitGift {
    readonly gift: string;
    readonly toFund: string;
    readonly ofX: string;
    readonly ofY: string;
    readonly ofFees: string;
  }

  const LATE_FIRST: {
    first: string;
    make: (split: SplitGift) => Promise<void>;
    changes: (places: Places) => object[];
  }[] = [
    {
      first: "a move of its line",
      make: async ({ gift, toFund, ofY }) => {
        await committed(db, () =>
          correct(db, gift, "fund_correction", { lineId: ofY, fundId: toFund }),
        );
      },
      changes: ({ x, y }) => [
        { account: y, kind: "gift_moved", cents: -4000 },
        { account: x, kind: "gift_moved", cents: 4000 },
        { account: x, kind: "gift_reversal", cents: -500 },
      ],
    },
    {
      first: "a refund of another line",
      make: async ({ gift, ofX }) => {
        await takeBack(db, org.A, gift, ofX, 1500);
      },
      changes: ({ x, y }) => [
        { account: x, kind: "gift_reversal", cents: -1500 },
        { account: y, kind: "gift_reversal", cents: -500 },
      ],
    },
    {
      first: "a refund of the fee cover",
      make: async ({ gift, ofFees }) => {
        await takeBack(db, org.A, gift, ofFees, 300);
      },
      changes: ({ y }) => [{ account: y, kind: "gift_reversal", cents: -500 }],
    },
  ];

  it.each(LATE_FIRST)(
    "takes a refund that Giving wrote after $first as late too, although it carries a time from before the boundary",
    async ({ make, changes }) => {
      const places = await ground(db, org);
      const { toFund, fromFund } = places;
      const fees = await committed(db, () => feeFund(db, org.A));

      const { gift } = await post(
        { amount: 6000, fund: toFund },
        { amount: 4000, fund: fromFund },
        { amount: 300, fund: fees, fee: true },
      );

      const [ofX = "", ofY = "", ofFees = ""] = await linesOf(db, gift);

      await withSessions(async (giving, cutover) => {
        await giving.query("BEGIN");
        const boundary = await instant(db);
        await make({ gift, toFund, ofX, ofY, ofFees });
        await takeBack(giving, org.A, gift, ofY, 500);
        await giving.query("COMMIT");
        await start(cutover, boundary);
      });

      await runWorker(db, gift);
      await expect(changesOf(db, org.A, gift)).resolves.toEqual(
        changes(places),
      );
    },
  );

  const NO_SUPPORT = [
    {
      change: "a changed anonymity",
      make: (client: Client, gift: string) =>
        correct(client, gift, "anonymity_correction", { anonymous: true }),
    },
    {
      change: "a changed designation",
      make: (client: Client, gift: string, lineId: string) =>
        correct(client, gift, "designation_correction", {
          lineId,
          designation: "Clean water",
        }),
    },
    {
      change: "a refund of the fee cover",
      make: (client: Client, gift: string, _line: string, feeLine: string) =>
        takeBack(client, org.A, gift, feeLine, 300),
    },
  ];

  it.each(NO_SUPPORT)(
    "leaves no work for $change from a transaction that is older than the gift",
    async ({ make }) => {
      const { y, fromFund } = await ground(db, org);
      const fees = await committed(db, () => feeFund(db, org.A));

      const gift = await withSessions(async (giving, cutover) => {
        await giving.query("BEGIN");

        const posted = await post(
          { amount: 10_000, fund: fromFund },
          { amount: 300, fund: fees, fee: true },
        );

        const [line = "", feeLine = ""] = await linesOf(db, posted.gift);
        await takeBack(db, org.A, posted.gift, line, 1000);
        await start(cutover);
        await make(giving, posted.gift, line, feeLine);
        await giving.query("COMMIT");

        return posted.gift;
      });

      await expect(changesOf(db, org.A, gift)).resolves.toEqual([]);
      await expect(balanceOf(db, y)).resolves.toEqual(NOTHING);
      await expect(stateOf(db, gift)).resolves.toEqual(NO_WORK);
      await expect(lateFactsOf(db, org.A, gift)).resolves.toEqual([]);
    },
  );

  it("finds a late refund of a gift that a changed name had already put on the work list", async () => {
    const { y, fromFund } = await ground(db, org);
    const { gift } = await post({ amount: 10_000, fund: fromFund });
    const line = await firstLine(db, gift);

    await withSessions(async (giving, cutover) => {
      await giving.query("BEGIN");
      await openStart(cutover, org.A, await instant(db));
      await committed(db, () =>
        correct(db, gift, "anonymity_correction", { anonymous: true }),
      );
      await cutover.query("COMMIT");
      await expect(stateOf(db, gift)).resolves.toEqual({
        waiting: ["start_busy"],
        counted: [],
      });
      await takeBack(giving, org.A, gift, line, 700);
      await giving.query("COMMIT");
    });

    await expect(changesOf(db, org.A, gift)).resolves.toEqual([
      { account: y, kind: "gift_reversal", cents: -700 },
    ]);
    await expect(balanceOf(db, y)).resolves.toEqual(ONE_WAITS);
  });

  const CORRECTIONS: {
    change: string;
    prepare: (places: Places) => Promise<{
      gift: string;
      action: string;
      proposal: JsonObject;
    }>;
    changes: (places: Places) => { account: string | null }[];
  }[] = [
    {
      change: "move",
      prepare: async ({ unlinked, toFund }) => {
        const { gift } = await post({ amount: 10_000, fund: unlinked });
        const lineId = await firstLine(db, gift);

        return {
          gift,
          action: "fund_correction",
          proposal: { lineId, fundId: toFund },
        };
      },
      changes: ({ x }) => [
        { account: null, kind: "gift_moved", cents: -10_000 },
        { account: x, kind: "gift_moved", cents: 10_000 },
      ],
    },
    {
      change: "corrected amount",
      prepare: async ({ fromFund }) => ({
        gift: (await post({ amount: 10_000, fund: fromFund })).gift,
        action: "amount_correction",
        proposal: { amountCents: 8500 },
      }),
      changes: ({ y }) => [
        { account: y, kind: "gift_correction", cents: -1500 },
      ],
    },
    {
      change: "void of an imported gift",
      prepare: async ({ fromFund, worker }) => {
        const [gift = ""] = await committed(db, () =>
          importGifts(db, org.A, org.admin, { fund: fromFund, worker }, [
            "2025-12-20",
          ]),
        );

        return { gift, action: "imported_void", proposal: {} };
      },
      changes: ({ y }) => [{ account: y, kind: "gift_reversal", cents: -2500 }],
    },
  ];

  it.each(CORRECTIONS)(
    "finds a $change that was made after the boundary in a transaction from before it",
    async ({ prepare, changes }) => {
      const places = await ground(db, org);
      const { gift, action, proposal } = await prepare(places);
      const missing = changes(places);

      await withSessions(async (giving, cutover) => {
        await giving.query("BEGIN");
        const boundary = await instant(db);
        await correct(giving, gift, action, proposal);
        await giving.query("COMMIT");
        await expect(start(cutover, boundary)).resolves.toBe(1);
        await expect(recordedSince(gift, boundary)).resolves.toEqual(
          missing.map(() => true),
        );
      });

      await expect(runWorker(db, gift)).resolves.toEqual({
        outcome: "needs_opening",
      });
      await expect(changesOf(db, org.A, gift)).resolves.toEqual(missing);

      for (const account of missing.flatMap((one) => one.account ?? [])) {
        await expect(balanceOf(db, account)).resolves.toEqual(ONE_WAITS);
      }
    },
  );

  interface DatedGift {
    readonly giving: Client;
    readonly cutover: Client;
    readonly boundary: string;
    readonly record: (client: Client) => Promise<string>;
  }

  const WHOLE_GIFTS: {
    gift: string;
    run: (dated: DatedGift) => Promise<string>;
  }[] = [
    {
      gift: "an import that began before the boundary and ended after the start",
      run: async ({ giving, cutover, boundary, record }) => {
        await start(cutover, boundary);
        const gift = await record(giving);
        await giving.query("COMMIT");
        await takeBack(db, org.A, gift, await firstLine(db, gift), 700);

        return gift;
      },
    },
    {
      gift: "an import after the boundary whose refund carries an older time",
      run: async ({ giving, cutover, boundary, record }) => {
        const gift = await committed(db, () => record(db));
        await takeBack(giving, org.A, gift, await firstLine(db, gift), 700);
        await giving.query("COMMIT");
        await start(cutover, boundary);
        await expect(recordedSince(gift, boundary)).resolves.toEqual([
          true,
          true,
        ]);

        return gift;
      },
    },
  ];

  it.each(WHOLE_GIFTS)(
    "takes $gift as late with all its entries",
    async ({ run }) => {
      const { y, worker, fromFund } = await ground(db, org);
      const targets = { fund: fromFund, worker };

      const gift = await withSessions(async (giving, cutover) => {
        await giving.query("BEGIN");

        return await run({
          giving,
          cutover,
          boundary: await instant(db),
          record: async (client) => {
            const [imported = ""] = await importGifts(
              client,
              org.A,
              org.admin,
              targets,
              ["2025-12-21"],
            );

            return imported;
          },
        });
      });

      await runWorker(db, gift);
      await expect(changesOf(db, org.A, gift)).resolves.toEqual([
        { account: y, kind: "gift", cents: 2500 },
        { account: y, kind: "gift_reversal", cents: -700 },
      ]);
      await expect(balanceOf(db, y)).resolves.toEqual(ONE_WAITS);
      await expect(lateFactsOf(db, org.A, gift)).resolves.toEqual([
        "2500",
        "-700",
      ]);
    },
  );

  const AT_THE_BOUNDARY: {
    fact: string;
    make: (places: Places) => Promise<{ gift: string; at: string }>;
    changes: (places: Places) => object[];
  }[] = [
    {
      fact: "a gift",
      make: async ({ fromFund, worker }) => {
        const [gift = ""] = await committed(db, () =>
          importGifts(db, org.A, org.admin, { fund: fromFund, worker }, [
            "2025-12-22",
          ]),
        );

        return {
          gift,
          at: await timeOf(
            "SELECT posted_at::text AS at FROM public.posted_gifts WHERE id=$1",
            gift,
          ),
        };
      },
      changes: ({ y }) => [{ account: y, kind: "gift", cents: 2500 }],
    },
    {
      fact: "a refund",
      make: async ({ fromFund }) => {
        const { gift } = await post({ amount: 10_000, fund: fromFund });
        const line = await firstLine(db, gift);

        return { gift, at: await takeBack(db, org.A, gift, line, 700) };
      },
      changes: ({ y }) => [{ account: y, kind: "gift_reversal", cents: -700 }],
    },
    {
      fact: "a correction",
      make: async ({ fromFund }) => {
        const { gift } = await post({ amount: 10_000, fund: fromFund });
        await committed(db, () =>
          correct(db, gift, "amount_correction", { amountCents: 8500 }),
        );

        return {
          gift,
          at: await timeOf(
            "SELECT created_at::text AS at FROM public.posted_gift_successors WHERE posted_gift_id=$1",
            gift,
          ),
        };
      },
      changes: ({ y }) => [
        { account: y, kind: "gift_correction", cents: -1500 },
      ],
    },
  ];

  it.each(AT_THE_BOUNDARY)(
    "takes $fact as late that Giving recorded at the very instant of the boundary",
    async ({ make, changes }) => {
      const places = await ground(db, org);
      const { gift, at } = await make(places);
      await withSessions(async (_giving, cutover) => {
        await expect(start(cutover, at)).resolves.toBe(1);
      });
      await expect(changesOf(db, org.A, gift)).resolves.toEqual(
        changes(places),
      );
    },
  );

  const lateSplitGift = async () => {
    const places = await ground(db, org);
    const { toFund, fromFund } = places;
    const fees = await committed(db, () => feeFund(db, org.A));
    const twoDaysAgo = () => Math.floor(Date.now() / 1000) - 172_800;

    const staged = await committed(db, () =>
      kitOf(db, twoDaysAgo).stage(org.A, org.admin, {
        lines: [
          { amount: 6000, fund: toFund },
          { amount: 4000, fund: fromFund },
          { amount: 300, fund: fees, fee: true },
        ],
      }),
    );

    await withSessions((_giving, cutover) => start(cutover));

    const { posted_gift_id: gift } = await committed(db, () =>
      kitOf(db).approve(staged),
    );

    return { ...places, gift };
  };

  it("names each line of a late gift, but not its fee cover, by the IDs that an occurrence covers", async () => {
    const { gift } = await lateSplitGift();

    const { rows } = await db.query(
      "SELECT private.field_account_late_sources($1,$2) AS id",
      [org.A.tenant, gift],
    );

    const covered = (await listOf(gift)).flatMap(({ coverage }) =>
      coverage.map(({ source_id }) => source_id),
    );

    expect(rows.map(readRowId).toSorted()).toEqual(covered.toSorted());
    await expect(lateFactsOf(db, org.A, gift)).resolves.toEqual([
      "6000",
      "4000",
    ]);
  });

  const countWhatIsListed = async (gift: string) => {
    for (const { account, kind, cents, coverage } of await listOf(gift)) {
      const line = coverage[0]?.posted_gift_line_id ?? "";

      await append(db, org.A, {
        gift,
        kind,
        entries: [
          onAccount(account ?? "", line, cents),
          onControl(line, -cents),
        ],
        coverage,
      });
    }

    await db.query("SET CONSTRAINTS ALL IMMEDIATE");
  };

  const lookAgain = async (gift: string) => {
    const { rows } = await db.query(
      "SELECT private.process_field_account_gift($1,$2,true) AS outcome",
      [org.A.tenant, gift],
    );

    return readRow(rows[0]).outcome;
  };

  it("finishes a late gift line by line, when an occurrence counts one and the shared function leaves out the one that the opening holds", async () => {
    const { x, y, gift } = await lateSplitGift();
    const [ofX = ""] = await linesOf(db, gift);
    await db.query("BEGIN");

    try {
      await db.query(
        `ALTER FUNCTION private.field_account_late_sources(uuid,uuid) RENAME TO al1144_fixture_late_sources;
         CREATE FUNCTION private.field_account_late_sources(p_tenant_id uuid, p_gift_id uuid)
         RETURNS SETOF uuid LANGUAGE sql STABLE SET search_path='' AS $$
         SELECT s.id FROM private.al1144_fixture_late_sources(p_tenant_id, p_gift_id) AS s(id)
          WHERE s.id <> '${ofX}' $$`,
      );
      await expect(lookAgain(gift)).resolves.toBe("needs_opening");
      await expect(changesOf(db, org.A, gift)).resolves.toEqual([
        { account: y, kind: "gift", cents: 4000 },
      ]);
      await expect(balanceOf(db, x)).resolves.toEqual(NOTHING);
      await expect(balanceOf(db, y)).resolves.toEqual(ONE_WAITS);

      await countWhatIsListed(gift);
      await expect(lookAgain(gift)).resolves.toBe("settled");
      await expect(balanceOf(db, x)).resolves.toEqual(NOTHING);
      await expect(balanceOf(db, y)).resolves.toEqual({
        cents: 4000,
        pending: 0,
      });
      await expect(stateOf(db, gift)).resolves.toEqual({
        waiting: [],
        counted: [{ kind: "gift", cents: 4000 }],
      });
    } finally {
      await db.query("ROLLBACK");
    }
  });

  it("saves a late refund although its list fails, and waits with it once the list works again", async () => {
    const { x, toFund } = await ground(db, org);
    const { gift } = await post({ amount: 10_000, fund: toFund });
    const line = await firstLine(db, gift);
    await withSessions((_giving, cutover) => start(cutover));

    const workOf = async () => {
      const { rows } = await db.query(
        `SELECT reason, last_error_code AS code, cardinality(late_sources) AS marks,
                next_attempt < clock_timestamp() + interval '2 days' AS soon
           FROM private.field_account_gift_work WHERE posted_gift_id=$1`,
        [gift],
      );

      return readRow(rows[0]);
    };

    const failed = { reason: "error", code: "42883", marks: 1, soon: true };
    await db.query("BEGIN");

    try {
      await db.query(
        "ALTER FUNCTION private.field_account_line_changes(uuid,uuid) RENAME TO al1144_fixture_line_changes",
      );
      await takeBack(db, org.A, gift, line, 700);
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await expect(workOf()).resolves.toEqual(failed);
      await expect(lookAgain(gift)).resolves.toBe("error");
      await expect(workOf()).resolves.toEqual(failed);

      await db.query(
        "ALTER FUNCTION private.al1144_fixture_line_changes(uuid,uuid) RENAME TO field_account_line_changes",
      );
      await expect(lookAgain(gift)).resolves.toBe("needs_opening");
      await expect(workOf()).resolves.toMatchObject({
        reason: "needs_opening",
        code: null,
        marks: 1,
      });
      await expect(changesOf(db, org.A, gift)).resolves.toEqual([
        { account: x, kind: "gift_reversal", cents: -700 },
      ]);
    } finally {
      await db.query("ROLLBACK");
    }
  });

  const SECOND_FUNDS = [
    {
      fund: "another account",
      to: ({ y }: Places) => y,
      moves: true,
    },
    {
      fund: "the same account",
      to: ({ x }: Places) => x,
      moves: false,
    },
  ];

  it.each(SECOND_FUNDS)(
    "keeps the place and the facts of each late change until its funds are linked, the second one to $fund",
    async ({ to, moves }) => {
      const places = await ground(db, org);
      const { x, y, unlinked } = places;

      const other = await committed(db, () =>
        addFund(db, org.A, "Clean water reserve"),
      );

      const { gift } = await post({ amount: 10_000, fund: unlinked });
      const lineId = await firstLine(db, gift);

      const move = (fundId: string) =>
        committed(db, () =>
          correct(db, gift, "fund_correction", { lineId, fundId }),
        );

      const facts = async () =>
        (await listOf(gift)).map(({ kind, coverage }) => ({ kind, coverage }));

      await withSessions((_giving, cutover) => start(cutover));
      await takeBack(db, org.A, gift, lineId, 1000);
      await move(other);
      await takeBack(db, org.A, gift, lineId, 500);
      await move(unlinked);
      await takeBack(db, org.A, gift, lineId, 200);

      const history = (first: string | null, second: string | null) => [
        { account: first, kind: "gift_reversal", cents: -1000 },
        { account: first, kind: "gift_moved", cents: -9000 },
        { account: second, kind: "gift_moved", cents: 9000 },
        { account: second, kind: "gift_reversal", cents: -500 },
        { account: second, kind: "gift_moved", cents: -8500 },
        { account: first, kind: "gift_moved", cents: 8500 },
        { account: first, kind: "gift_reversal", cents: -200 },
      ];

      await expect(changesOf(db, org.A, gift)).resolves.toEqual(
        history(null, null),
      );
      const unplaced = await facts();
      await expect(balanceOf(db, x)).resolves.toEqual(NOTHING);
      await expect(balanceOf(db, y)).resolves.toEqual(NOTHING);

      await committed(db, () => linkFund(db, org, x, unlinked));
      await expect(changesOf(db, org.A, gift)).resolves.toEqual(
        history(x, null),
      );
      await expect(balanceOf(db, x)).resolves.toEqual(ONE_WAITS);

      const second = to(places);
      await committed(db, () => linkFund(db, org, second, other));

      const counts = ({ kind }: { kind: string }) =>
        moves || kind !== "gift_moved";

      await expect(changesOf(db, org.A, gift)).resolves.toEqual(
        history(x, second).filter(counts),
      );
      await expect(facts()).resolves.toEqual(unplaced.filter(counts));
    },
  );

  it("names the facts of each change in the order in which Giving wrote them, so that the gift leaves the list once an occurrence holds each one", async () => {
    const { x, y, toFund, unlinked } = await ground(db, org);
    await committed(db, () => linkFund(db, org, y, unlinked));
    await committed(db, () => linkFund(db, org, null, unlinked, 1));
    const { gift } = await post({ amount: 10_000, fund: unlinked });
    const line = await firstLine(db, gift);

    await withSessions(async (giving, cutover) => {
      await start(cutover);
      await giving.query("BEGIN");
      await committed(db, () =>
        correct(db, gift, "fund_correction", { lineId: line, fundId: toFund }),
      );
      await takeBack(giving, org.A, gift, line, 500);
      await giving.query("COMMIT");
    });

    await expect(changesOf(db, org.A, gift)).resolves.toEqual([
      { account: x, kind: "gift_moved", cents: 10_000 },
      { account: x, kind: "gift_reversal", cents: -500 },
    ]);
    await db.query("BEGIN");

    try {
      await countWhatIsListed(gift);
      await expect(changesOf(db, org.A, gift)).resolves.toEqual([]);
      await expect(lookAgain(gift)).resolves.toBe("settled");
      await expect(stateOf(db, gift)).resolves.toEqual({
        waiting: [],
        counted: [
          { kind: "gift_moved", cents: 10_000 },
          { kind: "gift_reversal", cents: -500 },
        ],
      });
      await expect(balanceOf(db, x)).resolves.toEqual({
        cents: 9500,
        pending: 0,
      });
    } finally {
      await db.query("ROLLBACK");
    }
  });
});
