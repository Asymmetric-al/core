import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import {
  setDirectly,
  settingArguments,
  source,
} from "../issue-1144/support-sources-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  balances,
  brought,
  capture,
  change,
  closedRows,
  countChange,
  cycleOrg,
  cyclesFor,
  determinationRows,
  flush,
  frozen,
  give,
  giveLines,
  lineRows,
  link,
  monthStart,
  startEntity,
  supportAccount,
} from "./support-cycle-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1148 starts where the opening ended", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const from = "2026-01-01";

  const setup = async () => {
    const org = await cycleOrg(db);

    const ana = await supportAccount(db, org, "Ana", {
      openedOn: "2025-12-01",
    });

    const water = await supportAccount(db, org, "Clean water", {
      first: false,
      openedOn: "2025-12-01",
    });

    const cycles = cyclesFor(db, org);

    const held = async () => {
      const { state, holds, reviewedSha256 } = await cycles.review();
      expect(reviewedSha256).toBeNull();

      return [state, ...holds.map(({ code }) => code)];
    };

    return { org, ana, water, cycles, held };
  };

  const startedWith = async (minor: number) => {
    const world = await setup();
    const { org, ana, water } = world;
    const old = await brought(db, org, ana, minor, "2025-12-10");

    const start = async (positionOfAna: number) => {
      await startEntity(db, org, {
        from,
        basis: "reconciled_position",
        cursor: await capture(db, org),
        positions: { [ana.account]: positionOfAna, [water.account]: 0 },
      });
    };

    const takeOff = async (amount: number, on: string) => {
      await change(db, org, old, -amount, on);
      await flush(db);
      await countChange(db, org, ana, old, -amount, on);
    };

    return { ...world, start, takeOff };
  };

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("closes nothing before the start and never takes a missing opening for zero", () =>
    inTx(db, async () => {
      const { org, ana, cycles, held } = await setup();
      await expect(cycles.review()).resolves.toMatchObject({
        state: "not_started",
        review: null,
        holds: [],
        reviewedSha256: null,
      });

      const { rows } = await db.query(
        "SELECT pg_get_functiondef('private.field_account_opening(uuid, uuid, text)'::regprocedure) AS body",
      );

      await startEntity(db, org, { from });
      await db.query(readText(readRow(rows[0]).body));
      await give(db, org, ana.fund, 500, "2026-01-05");
      await expect(held()).resolves.toEqual([
        "blocked_by_integrity",
        "opening_missing",
      ]);

      const forced = await cycles.service.closeSupportCycle({
        ...cycles.scope,
        number: 1,
        reviewedSha256: "0".repeat(64),
        commandId: "9d0f3c1e-5d5b-4b0f-9b53-7c1f4a1d6a10",
      });

      expect(forced).toEqual({
        outcome: "blocked",
        state: "blocked_by_integrity",
      });
      await expect(frozen(db, org.tenant)).resolves.toEqual([]);
      await expect(balances(db, org.tenant)).resolves.toMatchObject({
        [ana.account]: "500",
      });
    }));

  it("starts a new organization from zero only when every account says so", () =>
    inTx(db, async () => {
      const { org, ana, water, cycles, held } = await setup();
      const newer = await supportAccount(db, org, "Newer", { first: false });
      const zeros = { [ana.account]: 0, [water.account]: 0 };

      for (const positions of [
        { [ana.account]: 0 },
        { ...zeros, [newer.account]: null },
      ]) {
        await startEntity(db, org, { from, positions });
        await expect(held()).resolves.toEqual([
          "blocked_by_integrity",
          "opening_incomplete",
        ]);
      }

      await startEntity(db, org, {
        from,
        positions: { [ana.account]: 0, [water.account]: 5 },
      });
      await expect(held()).resolves.toEqual([
        "blocked_by_integrity",
        "opening_differs",
      ]);
      await startEntity(db, org, {
        from,
        startedAt: "'2026-01-01 00:00:00+00'::timestamptz",
      });
      await expect(held()).resolves.toContain("opening_boundary");
      await startEntity(db, org, { from });
      await cycles.closeNext();
      await expect(closedRows(db, org.tenant)).resolves.toMatchObject([
        { number: 1, previous_cursor: 0, account_opening: "0" },
      ]);
    }));

  it("goes on from verified positions, once, and takes a correction into the open cycle", () =>
    inTx(db, async () => {
      const { org, ana, water, cycles, held } = await setup();
      const old = await brought(db, org, ana, 10_000, "2025-12-10");
      await brought(db, org, water, 700, "2025-12-31");
      const cursor = await capture(db, org);
      const positions = { [ana.account]: 10_000, [water.account]: 700 };
      const opening = { from, basis: "reconciled_position", cursor, positions };
      expect(cursor).toBe(2);

      await startEntity(db, org, { ...opening, basis: "no_prior_position" });
      await expect(held()).resolves.toContain("opening_differs");
      await startEntity(db, org, { ...opening, cursor: 1 });
      await expect(held()).resolves.toEqual([
        "blocked_by_integrity",
        "opening_differs",
        "opening_overlaps",
      ]);
      await startEntity(db, org, { ...opening, from: "2025-12-31" });
      await expect(held()).resolves.toEqual([
        "blocked_by_integrity",
        "opening_overlaps",
      ]);
      await startEntity(db, org, {
        ...opening,
        positions: { ...positions, [water.account]: 699 },
      });
      await expect(held()).resolves.toContain("opening_differs");
      await startEntity(db, org, opening);

      await change(db, org, old, -2500, "2026-01-12");
      await flush(db);
      await expect(held()).resolves.toEqual([
        "needs_finance_review",
        "gift_before_start",
      ]);

      await countChange(db, org, ana, old, -2500, "2026-01-12");
      await give(db, org, water.fund, 300, "2026-01-20");
      await cycles.closeNext();
      await expect(closedRows(db, org.tenant)).resolves.toEqual([
        {
          number: 1,
          cycle_start: from,
          cycle_end: "2026-02-01",
          previous_cursor: 2,
          captured_cursor: 4,
          account_opening: "10700",
          account_increase: "300",
          account_decrease: "-2500",
          account_closing: "8500",
          control_closing: "-8500",
        },
      ]);
      await expect(lineRows(db, org.tenant, 1)).resolves.toMatchObject([
        { account: ana.account, opening: "10000", closing: "7500", items: 1 },
        { account: water.account, opening: "700", closing: "1000", items: 1 },
      ]);
      await expect(balances(db, org.tenant)).resolves.toEqual({
        [ana.account]: "7500",
        [water.account]: "1000",
      });
    }));

  it("takes a correction that came after the start into the open cycle, also when its day is before the start", () =>
    inTx(db, async () => {
      const { org, ana, cycles, start, takeOff } = await startedWith(10_000);
      await start(10_000);
      await takeOff(2500, "2025-12-20");
      await expect(cycles.review()).resolves.toMatchObject({
        state: "ready_for_close",
        holds: [],
        review: {
          items: 1,
          lateItems: 1,
          accountSide: { opening: "10000", closing: "7500" },
        },
      });
      await cycles.closeNext();
      expect((await lineRows(db, org.tenant, 1))[0]).toMatchObject({
        account: ana.account,
        opening: "10000",
        decrease: "-2500",
        closing: "7500",
        late: 1,
        late_minor: "-2500",
      });
    }));

  it("does not start from a position below zero, and closes on a balance that a later correction took there", () =>
    inTx(db, async () => {
      const below = await startedWith(1000);
      await below.takeOff(1500, "2025-12-20");
      await below.start(-500);
      await expect(below.held()).resolves.toEqual([
        "blocked_by_integrity",
        "opening_negative",
      ]);

      const { org, ana, cycles, start, takeOff } = await startedWith(1000);
      await start(1000);
      await takeOff(1500, "2026-01-12");
      await cycles.closeNext();
      expect((await lineRows(db, org.tenant, 1)).at(-1)).toMatchObject({
        account: ana.account,
        opening: "1000",
        closing: "-500",
      });
    }));

  it("determines a month for every account that the opening or the close before states", () =>
    inTx(db, async () => {
      const org = await cycleOrg(db);
      const ana = await supportAccount(db, org, "Ana");
      const water = await supportAccount(db, org, "Water", { first: false });
      const newer = await supportAccount(db, org, "Newer", { first: false });
      const stated = [ana.account, water.account].toSorted();
      const cycles = cyclesFor(db, org);

      await startEntity(db, org, {
        from,
        positions: { [ana.account]: 0, [water.account]: 0 },
      });
      await give(db, org, ana.fund, 500, "2026-01-05");
      await cycles.closeNext();
      await cycles.closeNext();
      await give(db, org, newer.fund, 300, "2026-03-09");
      await cycles.closeNext();

      const determined = await determinationRows(db, org.tenant);

      expect(determined.map(({ month, account }) => [month, account])).toEqual([
        ...stated.map((account) => ["2026-01-01", account]),
        ...stated.map((account) => ["2026-02-01", account]),
        ...[...stated, newer.account]
          .toSorted()
          .map((account) => ["2026-03-01", account]),
      ]);
    }));

  type World = Awaited<ReturnType<typeof setup>>;

  it.each([
    {
      name: "to a linked fund",
      gave: async ({ org, ana }: World) => {
        await give(db, org, ana.fund, 900, "2025-12-15");
      },
    },
    {
      name: "to a linked missionary",
      gave: async ({ org, ana }: World) => {
        const missionary = await addMissionary(db, org, "Linked");
        await link(db, org, ana.assignment, "missionary", missionary);
        await give(db, org, null, 900, "2025-12-15", missionary);
      },
    },
  ])("does not start from nothing after an earlier gift $name", ({ gave }) =>
    inTx(db, async () => {
      const world = await setup();
      await gave(world);
      await startEntity(db, world.org, { from: monthStart(-2) });
      await expect(world.held()).resolves.toEqual([
        "collecting",
        "opening_history",
      ]);
    }),
  );

  it.each([
    {
      name: "that nobody linked",
      starts: monthStart(-2),
      gave: async ({ org }: World) => {
        const elsewhere = await addFund(db, org, "Elsewhere");
        await give(db, org, elsewhere, 900, "2025-12-15");
      },
    },
    {
      name: "whose link was stopped before the gift",
      starts: monthStart(-2),
      gave: async ({ org, ana }: World) => {
        await setDirectly(
          db,
          org.finance,
          settingArguments(org, null, [source("fund", ana.fund, 1)]),
        );
        await giveLines(
          db,
          org,
          "2025-12-15",
          [{ fund: ana.fund, amount: 900 }],
          `${monthStart(-1)}T12:00:00Z`,
        );
      },
    },
    {
      name: "that was first linked after the start",
      starts: from,
      gave: async ({ org, ana }: World) => {
        await giveLines(
          db,
          org,
          "2025-12-15",
          [{ fund: ana.fund, amount: 900 }],
          "2025-12-15T12:00:00Z",
        );
      },
    },
  ])(
    "starts from nothing after an earlier gift to a fund $name",
    ({ starts, gave }) =>
      inTx(db, async () => {
        const world = await setup();
        await gave(world);
        await startEntity(db, world.org, { from: starts });
        await expect(world.cycles.review()).resolves.toMatchObject({
          holds: [],
        });
      }),
  );

  it("stops the next close when the opening is no longer the one that was closed on", () =>
    inTx(db, async () => {
      const { org, ana, cycles, held } = await setup();
      await startEntity(db, org, { from });
      await give(db, org, ana.fund, 900, "2026-01-15");
      await cycles.closeNext();
      const locked = await frozen(db, org.tenant);

      for (const changed of [
        { sha256: "b".repeat(64) },
        { manifest: "22222222-2222-4222-8222-222222222222" },
        { positions: { [ana.account]: 0 } },
        { zone: "Europe/Berlin" },
      ]) {
        await startEntity(db, org, { from, ...changed });
        await expect(held()).resolves.toContain("opening_changed");
      }

      await startEntity(db, org, { from: "2026-01-02" });
      await expect(held()).resolves.toContain("opening_changed");
      await startEntity(db, org, { from });
      await cycles.closeNext();
      expect((await frozen(db, org.tenant)).length).toBeGreaterThan(
        locked.length,
      );
    }));
});
