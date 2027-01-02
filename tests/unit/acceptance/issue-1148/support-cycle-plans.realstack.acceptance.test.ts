import { Client } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { longOpenOrg } from "../issue-1212/claim-payment-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import { behindTheGuards } from "./support-cycle-gifts";
import {
  capture,
  cyclesFor,
  give,
  monthStart,
  readBy,
  startEntities,
  startEntity,
  startedOrg,
  supportAccount,
} from "./support-cycle-harness";
import type { Started } from "./support-cycle-harness";
import {
  CLOSED_ITEMS,
  PLACES,
  manyReimbursements,
  monthOfCardGifts,
  owedBy,
} from "./support-cycle-many-harness";

const other = monthOfCardGifts({
  accounts: 3,
  gifts: 12,
  refunds: 4,
  forNobody: 4,
  refundsForNobody: 2,
});

const SIZE = {
  accounts: 1000,
  gifts: 3000,
  refunds: 300,
  forNobody: 500,
  refundsForNobody: 100,
};

const { held, opened, readAgainByTheBase, items, posted } =
  monthOfCardGifts(SIZE);

const TABLES = { ...held, ...opened };

const from = monthStart(4);

const OWED = 3000;

const MEASURED = Object.keys({ ...TABLES, ...owedBy(OWED) });

const EACH_ONCE = {
  reviewed: {
    result: {
      state: "ready_for_close",
      review: {
        accounts: SIZE.accounts,
        items,
        settlement: { available: items },
        unlinked: { funds: { count: SIZE.forNobody } },
      },
    },
    readAgain: [],
  },
  closed: { result: { outcome: "applied" }, readAgain: [] },
  stated: { result: { outcome: "found" }, readAgain: [] },
  next: {
    result: { state: "ready_for_close", review: { number: 2, items: 0 } },
    readAgain: [],
  },
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1148 looks each item up by its key, whatever the planner was told before",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();

      for (const table of MEASURED) {
        await db.query(`ALTER TABLE ${table} SET (autovacuum_enabled = off)`);
      }

      const guarded = await db.query(`
        SELECT DISTINCT tgrelid::regclass::text AS name FROM pg_trigger
         WHERE tgenabled = 'A' AND NOT tgisinternal`);

      await db.query("BEGIN");
      await behindTheGuards(
        db,
        readRows(guarded.rows).map((table) => readText(table.name)),
        `TRUNCATE ${MEASURED.join(", ")} CASCADE`,
      );
      await db.query(
        "DELETE FROM pg_statistic WHERE starelid = ANY ($1::regclass[])",
        [MEASURED],
      );
      await db.query("COMMIT");
    }, 300_000);

    beforeEach(async () => {
      await db.query(`VACUUM ${MEASURED.join(", ")}`);
    }, 60_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const counted = async (tables = "") => {
      await role(db, null);
      await db.query(`ANALYZE ${tables}`);
    };

    const countedWithOneGiftEach = async (organizations: number) => {
      await behindTheGuards(
        db,
        ["public.posted_gift_lines"],
        `INSERT INTO public.posted_gift_lines
           (id, tenant_id, posted_gift_id, legal_entity_id, currency, line_number, amount, fund_id, is_fee_cover)
         SELECT gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'usd', 1, 100,
                gen_random_uuid(), false
           FROM generate_series(1, $1::integer)`,
        [String(organizations)],
      );
      await counted("public.posted_gift_lines");
    };

    const given = async ({ org, ana }: Started, gifts: number, day: string) => {
      for (let gift = 0; gift < gifts; gift += 1) {
        await give(db, org, ana.fund, 100, day);
      }
    };

    const inTime = async () => {
      await db.query("SET LOCAL statement_timeout = '30s'");
    };

    const month = async () => {
      const { org, cycles, count } = await posted(db);
      await count();

      return { org, cycles };
    };

    const once = <Result>(run: () => Promise<Result>) =>
      readBy(db, TABLES, 20, run, readAgainByTheBase);

    const reviewedAndClosed = async ({ cycles }: Pick<Started, "cycles">) => {
      await inTime();
      const reviewed = await once(cycles.review);
      const closed = await once(() => cycles.close(reviewed.result));

      const stated = await readBy(
        db,
        opened,
        20,
        () =>
          cycles.service.readSupportCycleStatements({
            ...cycles.scope,
            number: "1",
          }),
        readAgainByTheBase,
      );

      const next = await once(cycles.review);

      return { reviewed, closed, stated, next };
    };

    const owing = async (count: number) => {
      const org = await longOpenOrg(db);
      await supportAccount(db, org, "Ana and Bo", { first: false });
      await startEntity(db, org, { from: monthStart(0) });
      await manyReimbursements(db, org, count);

      return cyclesFor(db, org);
    };

    it("reviews and closes a large cycle after one of ten items on the same connection", () =>
      inTx(db, async () => {
        const large = await month();
        const small = await startedOrg(db, from);
        await startEntities(db, [
          [large.org, { from }],
          [small.org, { from }],
        ]);
        await given(small, 10, monthStart(4, 5));
        await small.cycles.closeNext();
        await counted(`${PLACES}, ${CLOSED_ITEMS}`);
        await given(small, 10, monthStart(3, 5));
        await small.cycles.closeNext();

        await expect(reviewedAndClosed(large)).resolves.toMatchObject(
          EACH_ONCE,
        );
      }));

    it("reviews and closes a large cycle after a first try that was taken back", () =>
      inTx(db, async () => {
        const large = await month();
        await db.query("SAVEPOINT untouched");
        await large.cycles.closeNext();
        await db.query("ROLLBACK TO SAVEPOINT untouched");
        await counted(`${PLACES}, ${CLOSED_ITEMS}`);

        await expect(reviewedAndClosed(large)).resolves.toMatchObject(
          EACH_ONCE,
        );
      }));

    it("reviews and closes an organization that the statistics do not know yet", () =>
      inTx(db, async () => {
        const known = await other.posted(db);
        await known.count();
        await known.cycles.closeNext();
        await counted();

        await expect(reviewedAndClosed(await month())).resolves.toMatchObject(
          EACH_ONCE,
        );
      }));

    it("reviews and closes an organization that the statistics know", () =>
      inTx(db, async () => {
        const large = await month();
        await counted();

        await expect(reviewedAndClosed(large)).resolves.toMatchObject(
          EACH_ONCE,
        );
      }));

    it("reviews and closes a large cycle when the statistics know one gift of each organization", () =>
      inTx(db, async () => {
        await countedWithOneGiftEach(200);

        await expect(reviewedAndClosed(await month())).resolves.toMatchObject(
          EACH_ONCE,
        );
      }));

    it("gives a large cycle its places before the close, after ten of another on the same connection", () =>
      inTx(db, async () => {
        const { org } = await month();
        const small = await startedOrg(db, monthStart(4));
        await given(small, 10, monthStart(4, 5));
        await capture(db, small.org);
        await counted(PLACES);
        await given(small, 10, monthStart(3, 5));
        await capture(db, small.org);
        await inTime();

        await expect(once(() => capture(db, org))).resolves.toEqual({
          result: items,
          readAgain: [],
        });
      }));

    it("lists each open reimbursement of an organization that the statistics do not know yet", () =>
      inTx(db, async () => {
        await owing(50);
        await counted();
        const cycles = await owing(OWED);
        await inTime();

        await expect(
          readBy(db, owedBy(OWED), 20, cycles.review),
        ).resolves.toMatchObject({
          result: {
            review: {
              openReimbursements: {
                count: OWED,
                amountMinor: String(OWED * 100),
              },
            },
          },
          readAgain: [],
        });
      }));
  },
);
