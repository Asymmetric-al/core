import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest1-harness";
import { rowsOf } from "../issue-2685/al813-skip-harness";
import { donorStops } from "../issue-2685/monthly-requests-harness";
import {
  connected,
  newGift,
  newSides,
  openJournalBench,
  setStatus,
  stateOf,
  stop,
} from "./outside-journal-bench";
import type { Command, JournalBench } from "./outside-journal-bench";

const LONG = 240_000;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2683: one database writes the outside journal, in order",
  { timeout: LONG },
  () => {
    let bench: JournalBench;

    async function expectRun(
      command: Command,
      status: number | "refused",
      ...lines: string[]
    ) {
      const run = await bench.run(command);
      expect(run.status, run.output).toBe(status);

      for (const line of lines) {
        expect(run.output).toContain(line);
      }
    }

    beforeAll(async () => {
      bench = await openJournalBench();
    }, LONG);

    afterAll(() => bench?.close(), LONG);

    const recordKey = (position: number) =>
      `records/00000000000${position}.json`;

    const recordKeys = () =>
      [...bench.store.held.keys()]
        .filter((key) => key.startsWith("records/"))
        .sort();

    it("carries stops into a pre-start copy without certifying its missing interval", async () => {
      const sides = await newSides(bench.db);
      const early = await newGift(bench.db, { sides });
      const gift = await newGift(bench.db, { sides });
      const unfinished = await newGift(bench.db, { sides, status: "pending" });
      const later = await newGift(bench.db, { sides });
      const backup = await bench.copy();
      const { db, url, store, head } = bench;

      await db.query("BEGIN");
      await donorStops(db, early);
      const started = bench.run([url, "start"]);
      const watcher = await connected(url);

      await expect
        .poll(() =>
          rowsOf(
            watcher,
            `SELECT wait_event_type FROM pg_stat_activity
              WHERE application_name = 'outside-journal' AND datname = current_database()`,
          ),
        )
        .toEqual([{ wait_event_type: "Lock" }]);

      const { rows } = await watcher.query<{ now: Date }>(
        "SELECT clock_timestamp() AS now",
      );

      await watcher.end();
      await db.query("COMMIT");
      await expect(started).resolves.toMatchObject({ status: 0 });
      expect(new Date(head().startedAt).getTime()).toBeGreaterThanOrEqual(
        rows[0]?.now.getTime() ?? Infinity,
      );
      await expectRun(
        [url, "start"],
        "refused",
        "A journal starts in an empty bucket. This one is not.",
      );

      await stop(db, gift);
      await setStatus(db, unfinished, "active");
      await stop(db, unfinished);
      await expectRun([url, "write"], 0, "Written: 2");
      const kept = new Map(store.held);
      await expectRun([url, "expect-restore"], 0);
      await expectRun(
        [backup, "replay", "--apply"],
        "refused",
        `If it is a backup from before ${head().startedAt}`,
      );
      await expectRun(
        [backup, "replay", "--apply", "--older-backup"],
        1,
        "Applied again: 1\n",
        "Can't be applied yet: 1\n",
        "This backup is older than the journal",
      );
      const old = await connected(backup);
      await expect(stateOf(old, early)).resolves.toMatchObject({
        gift: "active",
      });
      await stop(old, later);
      await setStatus(old, unfinished, "active");
      await old.end();
      await expectRun(
        [backup, "replay", "--apply"],
        1,
        "This backup is older than the journal",
        "Not complete.",
      );
      await expectRun(
        [backup, "write", "--take-over"],
        "refused",
        "has not applied generation 2",
      );
      expect(store.held.has(recordKey(3))).toBe(false);

      const isolated = await connected(backup);

      try {
        for (const stopped of [gift, unfinished, later]) {
          await expect(stateOf(isolated, stopped)).resolves.toMatchObject({
            gift: "stop_pending",
          });
        }
      } finally {
        await isolated.end();
      }

      store.held.clear();

      for (const [key, text] of kept) {
        store.held.set(key, text);
      }

      await expectRun([url, "write"], 0, "Written: 0");
    });

    it("writes each decision once and in order, also after it broke off", async () => {
      const { db, url, store, head } = bench;
      const sides = await newSides(db);
      const first = await newGift(db, { sides });
      const second = await newGift(db, { sides });
      await stop(db, first);
      store.refuseOnce("PUT head.json");
      await expectRun([url, "write"], "refused");
      expect(head()).toMatchObject({ first: 1, last: 2 });
      await stop(db, second);
      await expectRun([url, "write"], 0, "Written: 2");
      const { completeTo } = head();
      expect(head()).toMatchObject({ first: 1, last: 4 });

      const kept = await rowsOf(
        db,
        `SELECT to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
           FROM private.outside_journal_records WHERE organization_id = $1 ORDER BY recorded_at`,
        [sides.A.tenant],
      );

      expect(
        [3, 4].map((position) => store.held.get(recordKey(position))),
      ).toEqual(
        [first, second].map((gift, index) =>
          JSON.stringify({
            version: 1,
            position: index + 3,
            kind: "monthly_gift_stopped",
            organization: sides.A.tenant,
            subject: gift.group,
            recordedAt: kept[index]?.at,
          }),
        ),
      );

      await expectRun([url, "write"], 0, "Written: 0");
      expect(new Date(head().completeTo).getTime()).toBeGreaterThan(
        new Date(completeTo).getTime(),
      );
    });

    it("says it is complete to a time before any decision it left for the next run", async () => {
      const { db, url, store, head } = bench;
      const sides = await newSides(db);
      const gift = await newGift(db, { sides });
      const meanwhile = await newGift(db, { sides });
      await stop(db, gift);
      store.onceBefore(`PUT ${recordKey(5)}`, async () => {
        await stop(db, meanwhile);
      });
      await expectRun([url, "write"], 0, "Written: 1");

      const left = await rowsOf(
        db,
        `SELECT subject_id, recorded_at > $1 AS later
           FROM private.outside_journal_records WHERE "position" IS NULL`,
        [head().completeTo],
      );

      expect(left).toEqual([{ subject_id: meanwhile.group, later: true }]);
      await expectRun([url, "write"], 0, "Written: 1");
      expect(store.held.get(recordKey(6))).toContain(meanwhile.group);
    });

    it("runs one at a time, and leaves the head alone when the store changed under it", async () => {
      const { url, store, head } = bench;
      const kept = store.held.get("head.json") ?? "";
      const others = kept.replace(/"writer":"[^"]+"/, '"writer":"another"');

      store.onceBefore("PUT head.json", () =>
        expectRun(
          [url, "write"],
          "refused",
          "Another run of the journal is under way.",
        ),
      );
      await expectRun([url, "write"], 0);

      store.onceBefore(`GET ${recordKey(7)}`, () => {
        store.held.set("head.json", others);
      });
      await expectRun(
        [url, "write"],
        "refused",
        "The store changed during this run.",
      );
      expect(head().writer).toBe("another");
      store.held.set("head.json", kept);

      store.onceBefore(`GET ${recordKey(7)}`, () =>
        expectRun([url, "expect-restore"], 0),
      );
      await expectRun(
        [url, "write"],
        "refused",
        "The store changed during this run.",
      );
      await expectRun([url, "replay", "--apply"], 0, "Applied again: 0");
      await expectRun([url, "write"], 0);
    });

    it("completes no replay while the old database still writes", async () => {
      const { db, url, store } = bench;
      const file = store.held.get(recordKey(1)) ?? "";
      const late = file.replace('"position":1', '"position":7');
      const head = store.held.get("head.json") ?? "";
      await expectRun([url, "expect-restore"], 0);
      const generation = store.held.get("generation.json") ?? "";

      const changes = [
        () => store.held.set(recordKey(7), late),
        () =>
          store.held.set(
            recordKey(8),
            late.replace('"position":7', '"position":8'),
          ),
        () =>
          store.held.set(
            "head.json",
            head.replace(/"writer":"[^"]+"/, '"writer":"another"'),
          ),
        () =>
          store.held.set(
            "generation.json",
            generation.replace(/:(\d+)}$/, ":99}"),
          ),
      ];

      for (const change of changes) {
        store.onceBefore(`GET ${recordKey(7)}`, () => {
          store.onceBefore("GET head.json", () => {
            change();
          });
        });
        await expectRun(
          [url, "replay", "--apply"],
          "refused",
          "The store changed during this run.",
        );
        store.held.delete(recordKey(7));
        store.held.delete(recordKey(8));
        store.held.set("head.json", head);
        store.held.set("generation.json", generation);
        await expectRun([url, "write"], "refused", "has not applied");
        await expect(
          rowsOf(
            db,
            `SELECT max("position") AS last FROM private.outside_journal_records`,
          ),
        ).resolves.toEqual([{ last: "6" }]);
      }

      await expectRun([url, "replay", "--apply"], 0, "Applied again: 0");
      await expectRun([url, "write"], 0);
    });

    it("lets no copy of the database write, and sends neither to a replay", async () => {
      const gift = await newGift(bench.db);
      const twin = await bench.copy();
      const { db, url, store } = bench;
      const before = new Map(store.held);
      const copy = await connected(twin);
      await stop(copy, gift);
      await copy.end();

      await expectRun(
        [twin, "write"],
        "refused",
        "Find out which of the two is the live one",
      );
      await expectRun(
        [twin, "replay", "--apply"],
        "refused",
        "After a restore, run expect-restore first.",
      );
      expect(new Map(store.held)).toEqual(before);
      await expect(stateOf(db, gift)).resolves.toMatchObject({
        gift: "active",
      });
      await expectRun([url, "write"], 0, "Written: 0");
    });

    it("numbers nothing when the store holds a decision that the database lacks", async () => {
      const { db, url, store, head } = bench;
      const sides = await newSides(db);

      for (const gift of [
        await newGift(db, { sides }),
        await newGift(db, { sides }),
      ]) {
        await stop(db, gift);
      }

      const foreign = store.held.get(recordKey(1)) ?? "";

      const unnumbered = () =>
        rowsOf(
          db,
          `SELECT subject_id FROM private.outside_journal_records WHERE "position" IS NULL`,
        );

      store.held.set(
        recordKey(7),
        foreign.replace('"position":1', '"position":7'),
      );
      await expectRun(
        [url, "write"],
        "refused",
        "The store holds decisions that this database lacks",
        "or another database wrote to the store",
      );
      await expect(unnumbered()).resolves.toHaveLength(2);
      store.held.delete(recordKey(7));

      store.onceBefore(`GET ${recordKey(8)}`, () => {
        store.held.set(recordKey(8), foreign);
      });
      await expectRun(
        [url, "write"],
        "refused",
        "The store holds another record at position 8.",
      );
      expect(head().last).toBe(6);
      store.held.delete(recordKey(8));
      await expectRun([url, "write"], 0, "Holds positions 1 to 8");
    });

    it("refuses to replay a journal that lost a decision", async () => {
      const { url, store } = bench;
      const lost = store.held.get(recordKey(6)) ?? "";
      store.held.delete(recordKey(6));
      await expectRun(
        [url, "replay"],
        "refused",
        `The store holds no ${recordKey(6)}.`,
      );
      store.held.set(recordKey(6), lost);
      await expect(bench.run([url, "replay"])).resolves.toMatchObject({
        status: 0,
      });
    });

    it("forgets old decisions, and refuses a backup that is older than that", async () => {
      const { db, url, store, head } = bench;
      await rowsOf(
        db,
        `UPDATE private.outside_journal_records
            SET recorded_at = recorded_at - interval '40 days' WHERE "position" <= 4`,
      );
      store.refuseOnce(`DELETE ${recordKey(3)}`);
      await expectRun([url, "write", "--keep-days", "30"], "refused");
      await expectRun(
        [url, "write", "--keep-days", "30"],
        0,
        "Removed after 30 days: 2",
      );
      expect(head()).toMatchObject({ first: 5, last: 8 });
      expect(recordKeys()).toEqual([5, 6, 7, 8].map(recordKey));
      await expectRun([url, "replay"], 0, "Already held: 4");
      await rowsOf(
        db,
        `DELETE FROM private.outside_journal_records WHERE "position" = 4`,
      );
      await expectRun(
        [url, "write"],
        "refused",
        "The store holds decisions that this database lacks",
      );
      await expectRun([url, "expect-restore"], 0);
      await expectRun(
        [url, "replay", "--apply"],
        "refused",
        "decisions before position 5 have expired",
      );
    });
  },
);
