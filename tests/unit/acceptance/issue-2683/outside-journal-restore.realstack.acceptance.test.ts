import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  dumpDatabase,
  restoreIntoNewServer,
} from "../../../../scripts/verify/backup-restore-proof.mjs";
import { platformOperator } from "../issue-2680/public-admission-fixture";
import { tenantTables } from "../issue-2681/money-proofs-lane-harness";
import { readInteger } from "../issue-2681/postgres-result";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest1-harness";
import { subscriptionEvent } from "../issue-2685/al813-pause-harness";
import { claim, report, rowsOf } from "../issue-2685/al813-skip-harness";
import {
  committed,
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

async function rowsOfOrganization(db: Client, tenant: string) {
  const tables = await tenantTables(db);

  const { rows } = await db.query(
    [
      "SELECT 'public.tenants' AS name, t::text AS content FROM public.tenants AS t WHERE id = $1",
      ...tables.map(
        (table) =>
          `SELECT '${table}', t::text FROM ${table} AS t WHERE tenant_id = $1`,
      ),
    ].join(" UNION ALL "),
    [tenant],
  );

  return z
    .array(z.object({ name: z.string(), content: z.string() }))
    .parse(rows)
    .map(({ name, content }) => `${name} ${content}`)
    .sort();
}

async function stopTime(db: Client, { group }: { group: string }) {
  const { rows } = await db.query(
    "SELECT cancel_at::text AS at FROM public.recurring_groups WHERE id = $1",
    [group],
  );

  return z.tuple([z.object({ at: z.string() })]).parse(rows)[0].at;
}

describe.skipIf(!ADMIN_URL)(
  "AL-2683: a restore keeps what the outside journal holds",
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

    it("closes organization A again, holds every stop, and leaves organization B as it was", async () => {
      const { db, url, head } = bench;
      await expectRun([url, "start"], 0);
      const sides = await newSides(db);
      const others = await newSides(db);
      const leaving = await newGift(db, { sides });
      const unsettled = await newGift(db, { sides, status: "pending" });

      const neighbour = await newGift(db, {
        sides: { A: sides.B, B: sides.A },
      });

      const stopped = await newGift(db, { sides: others });

      const unfinished = await newGift(db, {
        sides: others,
        status: "pending",
      });

      const known = await newGift(db, { sides: others });
      await stop(db, known);

      const dump = dumpDatabase(url);

      await setStatus(db, unsettled, "active");

      for (const gift of [leaving, unsettled]) {
        const op = await stop(db, gift);

        await committed(db, async () => {
          const { attempt } = await claim(db, op);
          await report(db, op, readInteger(attempt), {
            result: "succeeded",
            providerObjectId: gift.sub,
            status: "canceled",
          });
          await subscriptionEvent(db, gift, null, {
            type: "customer.subscription.deleted",
            status: "canceled",
          });
        });
      }

      await expect(stateOf(db, leaving)).resolves.toMatchObject({
        gift: "cancelled",
      });
      await committed(db, async () => {
        const setTenantStatus = await platformOperator(db);
        await setTenantStatus(sides.A.tenant, "closed");
      });
      await stop(db, stopped);
      await setStatus(db, unfinished, "active");
      await stop(db, unfinished);
      const later = await newGift(db, { sides: others });
      await stop(db, later);

      await expectRun([url, "write"], 0, "Written: 7");
      await expectRun([url, "expect-restore"], 0, "Generation: 2");
      await expectRun(
        [url, "write"],
        "refused",
        "has not applied generation 2",
      );

      const restored = await restoreIntoNewServer(dump).finally(() =>
        dump.remove(),
      );

      const copy = await connected(restored.url);

      try {
        const before = await rowsOfOrganization(copy, sides.B.tenant);
        expect(before.length).toBeGreaterThan(10);
        expect(before).toEqual(await rowsOfOrganization(db, sides.B.tenant));
        const open = { gift: "active", organization: "active", cancel: null };
        await expect(stateOf(copy, leaving)).resolves.toEqual(open);
        await expect(stateOf(copy, stopped)).resolves.toEqual(open);

        await expectRun([restored.url, "replay"], 1, "Would apply again: 3");
        await expect(stateOf(copy, leaving)).resolves.toEqual(open);

        const missing =
          "Not in this backup, because it began later: 1\n- 7: monthly_gift_stopped of";

        await expectRun(
          [restored.url, "replay", "--apply"],
          1,
          "Decisions: 7",
          "Already held: 2",
          "Applied again: 3",
          `organization ${sides.A.tenant}, monthly gift ${leaving.group}`,
          `organization ${others.A.tenant}, monthly gift ${stopped.group}`,
          "organization_closed of",
          missing,
          `monthly gift ${later.group}`,
          "Can't be applied yet: 1",
          `monthly gift ${unfinished.group}`,
          "Not complete.",
        );

        await expect(stateOf(copy, leaving)).resolves.toEqual({
          gift: "stop_pending",
          organization: "closed",
          cancel: "queued",
        });
        await expect(stateOf(copy, stopped)).resolves.toEqual({
          gift: "stop_pending",
          organization: "active",
          cancel: "queued",
        });
        await expect(stopTime(copy, stopped)).resolves.toBe(
          await stopTime(db, stopped),
        );
        await expect(stateOf(copy, neighbour)).resolves.toEqual(open);
        await expect(rowsOfOrganization(copy, sides.B.tenant)).resolves.toEqual(
          before,
        );

        await expectRun(
          [restored.url, "write", "--take-over"],
          "refused",
          "has not applied generation 2 of the journal for: monthly_gift_stopped",
        );
        await setStatus(copy, unfinished, "active");
        await expectRun(
          [restored.url, "replay", "--apply"],
          0,
          missing,
          "Complete for generation 2.",
        );
        await expect(stateOf(copy, unfinished)).resolves.toMatchObject({
          gift: "stop_pending",
          cancel: "queued",
        });
        await expect(rowsOfOrganization(copy, sides.B.tenant)).resolves.toEqual(
          before,
        );

        await stop(copy, neighbour);
        await expectRun(
          [restored.url, "write"],
          "refused",
          "Another database writes to this store.",
        );
        await expectRun(
          [restored.url, "write", "--take-over"],
          0,
          "Holds positions 1 to 8",
        );
        await expectRun([restored.url, "write"], 0, "Written: 0");
        await expectRun(
          [url, "write"],
          "refused",
          "Another database writes to this store.",
        );
      } finally {
        await copy.end();
        restored.stop();
      }

      await expectRun([url, "replay", "--apply"], 0, "Applied again: 1\n");
      await expect(stateOf(db, neighbour)).resolves.toMatchObject({
        gift: "stop_pending",
      });
      await expectRun([url, "write", "--take-over"], 0, "Written: 0");
      expect(head()).toMatchObject({ first: 1, last: 8 });
    });

    it("applies a decision whose copy to the store broke off just before the restore", async () => {
      const { url, store } = bench;
      const gift = await newGift(bench.db);
      const backup = await bench.copy();
      await stop(bench.db, gift);
      store.refuseOnce("PUT head.json");
      await expectRun([url, "write"], "refused", "SlowDown");
      expect(bench.head().last).toBe(8);
      await expectRun([url, "expect-restore"], 0, "Generation: 3");

      const busy = await connected(backup);
      await busy.query("BEGIN");
      await rowsOf(
        busy,
        "SELECT id FROM public.recurring_groups WHERE id = $1 FOR UPDATE",
        [gift.group],
      );
      await expectRun([backup, "replay", "--apply"], "refused", "lock timeout");
      await busy.end();
      await expectRun(
        [backup, "replay", "--apply"],
        0,
        "Applied again: 1\n",
        `monthly gift ${gift.group}`,
      );
      await expectRun(
        [backup, "write", "--take-over"],
        0,
        "Holds positions 1 to 9",
      );
      await expectRun([url, "replay", "--apply"], 0, "Applied again: 0");
      await expectRun([url, "write", "--take-over"], 0);
    });

    it("changes no database that it does not know, and none before a restore is expected", async () => {
      const { url, store } = bench;

      const replays = async (database: string, message: string) => {
        for (const options of [[], ["--apply"]]) {
          await expectRun([database, "replay", ...options], "refused", message);
        }
      };

      await replays(ADMIN_URL, "The journal is off in this database.");
      await expectRun(
        [url, "replay", "--apply"],
        "refused",
        "This database is complete for generation 3. After a restore, run expect-restore first.",
      );

      const file = store.held.get("generation.json") ?? "";
      store.held.set("generation.json", file.replace(/:3}$/, ":2}"));
      await replays(url, "answers for a later generation than 2");
      store.held.set(
        "generation.json",
        file.replace(/"journal":"[^"]+"/, `"journal":"${randomUUID()}"`),
      );
      await replays(url, "This database belongs to another journal");
      await expectRun([url, "write"], "refused", "belongs to another journal");
      store.held.set("generation.json", file);
      await expectRun([url, "write"], 0);
      expect(bench.head().last).toBe(9);
    });

    it("leaves out a closing that was itself the damage, until the organization closes for good", async () => {
      const { db, url, head } = bench;
      const mistaken = "00000000-0000-0000-0000-000000002683";
      await rowsOf(
        db,
        "INSERT INTO public.tenants (id, name, slug) VALUES ($1, 'Closed by mistake', 'closed-by-mistake')",
        [mistaken],
      );
      const gift = await newGift(db);
      const backup = await bench.copy();

      const close = (on: Client) =>
        rowsOf(
          on,
          "UPDATE public.tenants SET status = 'closed' WHERE id = $1",
          [mistaken],
        );

      const status = (on: Client) =>
        rowsOf(on, "SELECT status FROM public.tenants WHERE id = $1", [
          mistaken,
        ]);

      await stop(bench.db, gift);
      await close(bench.db);
      await expectRun([url, "write"], 0, "Written: 2");
      await expectRun([url, "expect-restore"], 0, "Generation: 4");

      const listed = `- 11: organization_closed of ${head().completeTo.slice(0, 10)}`;
      await expectRun([backup, "replay"], 0, "Would apply again: 2\n", listed);
      await expectRun(
        [backup, "replay", "--leave-out", "1,11"],
        "refused",
        "Position 1 can't be left out",
      );
      await expectRun(
        [backup, "replay", "--leave-out", "11,12"],
        "refused",
        "The store holds no decision at position 12",
      );

      const options = ["--apply", "--leave-out", "11"];
      await expectRun(
        [backup, "replay", ...options],
        0,
        "Applied again: 1\n",
        `Left out: 1\n${listed}`,
      );
      await expectRun([backup, "write", "--take-over"], 0, "Written: 0");

      const restored = await connected(backup);

      try {
        await expect(status(restored)).resolves.toEqual([{ status: "active" }]);
        await expect(stateOf(restored, gift)).resolves.toMatchObject({
          gift: "stop_pending",
        });
        await expectRun([url, "expect-restore"], 0, "Generation: 5");
        await expectRun(
          [backup, "replay", "--apply"],
          0,
          "Applied again: 0",
          "Left out: 1",
        );
        await expect(status(restored)).resolves.toEqual([{ status: "active" }]);
        await close(restored);
        await expectRun([backup, "write"], 0, "Written: 1");
        expect(head().last).toBe(12);
      } finally {
        await restored.end();
      }
    });

    it("loses no decision when two databases numbered one for the same place", async () => {
      const { url, store, head } = bench;
      await expectRun([url, "replay", "--apply"], 0);
      await expectRun([url, "write", "--take-over"], 0);
      const sides = await newSides(bench.db);
      const here = await newGift(bench.db, { sides });
      const there = await newGift(bench.db, { sides });
      const twin = await bench.copy();
      await stop(bench.db, here);
      store.refuseOnce("PUT records/000000000013.json");
      await expectRun([url, "write"], "refused", "SlowDown");

      const other = await connected(twin);
      await stop(other, there);
      await other.end();
      await expectRun([twin, "write", "--take-over"], 0, "Written: 1");

      await expectRun(
        [url, "write", "--take-over"],
        "refused",
        "The store holds another record at position 13.",
      );
      expect(head().last).toBe(13);
      await expectRun([url, "expect-restore"], 0, "Generation: 6");
      await expectRun(
        [url, "replay", "--apply"],
        0,
        "Applied again: 1\n",
        `monthly gift ${there.group}`,
      );
      await expectRun([url, "write", "--take-over"], 0, "Written: 1");
      expect(store.held.get("records/000000000014.json")).toContain(here.group);
    });

    it("carries both journals into a backup from before the journal was started over", async () => {
      const sides = await newSides(bench.db);
      const earlier = await newGift(bench.db, { sides });
      const later = await newGift(bench.db, { sides });
      const backup = await bench.copy();
      const { db, url, store } = bench;

      const forget = async (on: Client) => {
        await rowsOf(on, "DELETE FROM private.outside_journal_kinds");
        await rowsOf(on, "DELETE FROM private.outside_journal_records");
      };

      const useBucket = (files: Map<string, string>) => {
        store.held.clear();

        for (const [key, text] of files) {
          store.held.set(key, text);
        }
      };

      await stop(db, earlier);
      await expectRun([url, "write"], 0, "Written: 1");
      const oldBucket = new Map(store.held);
      await forget(db);
      useBucket(new Map());
      await expectRun([url, "start"], 0);
      await stop(db, later);
      await expectRun([url, "write"], 0, "Written: 1");
      const newBucket = new Map(store.held);
      await expectRun(
        [backup, "replay"],
        "refused",
        "the journal was started over after this backup",
      );

      useBucket(oldBucket);
      await expectRun([backup, "expect-restore"], 0);
      await expectRun(
        [backup, "replay", "--apply"],
        0,
        "Applied again: 1\n",
        `monthly gift ${earlier.group}`,
      );
      const restored = await connected(backup);
      await forget(restored);
      useBucket(newBucket);
      await expectRun([backup, "expect-restore"], 0);
      await expectRun(
        [backup, "replay", "--apply", "--older-backup"],
        1,
        "Not complete.",
        "Applied again: 1\n",
        `monthly gift ${later.group}`,
      );

      for (const gift of [earlier, later]) {
        await expect(stateOf(restored, gift)).resolves.toMatchObject({
          gift: "stop_pending",
          cancel: "queued",
        });
      }

      await restored.end();
      await expectRun(
        [backup, "write", "--take-over"],
        "refused",
        "has not applied generation",
      );
    });

    it("names a stop whose subscription the provider has not ended", async () => {
      const { url, head } = bench;
      await expectRun([url, "replay", "--apply"], 0);
      await expectRun([url, "write", "--take-over"], 0);
      const gift = await newGift(bench.db);
      await rowsOf(
        bench.db,
        "UPDATE public.payment_account_bindings SET status = 'disconnected' WHERE id = $1",
        [gift.side.binding],
      );
      const backup = await bench.copy();
      await stop(bench.db, gift);
      await expectRun([url, "write"], 0, "Written: 1");
      await expectRun([url, "expect-restore"], 0);

      const unsent = `The provider has not ended the subscription, because its account is disconnected or the request failed: 1\n- ${head().last}: monthly_gift_stopped of`;

      await expectRun([backup, "replay"], 0, "Would apply again: 0\n", unsent);
      await expectRun(
        [backup, "replay", "--apply"],
        0,
        "Applied again: 0\n",
        unsent,
        `monthly gift ${gift.group}`,
        "Complete for generation",
      );
      const restored = await connected(backup);
      await expect(stateOf(restored, gift)).resolves.toMatchObject({
        gift: "stop_pending",
        cancel: "parked",
      });
      await expectRun([backup, "replay"], 0, unsent);
      await restored.end();
    });
  },
);
