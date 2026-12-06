import pg from "pg";
import { describe, expect, it } from "vitest";

import {
  createGivingWorld,
  journeyAccounts,
  removeGivingWorld,
} from "../../../e2e/helpers/guest-giving";
import {
  liveHeads,
  restrictWorker,
  seedReleaseWorld,
} from "../../../e2e/helpers/public-release";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job provides its database",
  () => {
    expect(ADMIN_URL).toBeTruthy();
  },
);

async function measure(db: pg.Client, headCount: number) {
  const giving = await createGivingWorld(db, journeyAccounts());
  const world = await seedReleaseWorld(db, giving, headCount - 4);
  try {
    const times: number[] = [];
    expect(await liveHeads(db, world.tenant)).toBe(headCount);
    for (let sample = 0; sample < 3; sample++) {
      await db.query("BEGIN");
      try {
        times.push(await restrictWorker(db, world));
        expect(await liveHeads(db, world.tenant)).toBe(headCount - 1);
        const { rows } = await db.query(
          "select status, withdrawal_cause from public.site_release_heads where tenant_id = $1 and doc_id = (select doc_id from public.site_releases where id = $2)",
          [world.tenant, world.releases.restrict],
        );
        expect(rows).toEqual([
          { status: "withdrawn", withdrawal_cause: "worker_restriction" },
        ]);
      } finally {
        await db.query("ROLLBACK");
      }
    }
    times.sort((left, right) => left - right);
    return times[1]!;
  } finally {
    await removeGivingWorld(db, giving);
    await db.query("delete from auth.users where id = $1", [world.user]);
  }
}

describe.skipIf(!ADMIN_URL)(
  "a worker restriction re-screens live Site heads",
  () => {
    it("scales from 27 to 108 heads within six times the smaller run and four seconds", async () => {
      const db = new pg.Client({ connectionString: ADMIN_URL });
      await db.connect();
      try {
        const small = await measure(db, 27);
        const large = await measure(db, 108);
        const measured = `27 heads: ${small.toFixed(1)} ms, 108 heads: ${large.toFixed(1)} ms`;
        console.info(measured);
        expect(large, measured).toBeLessThanOrEqual(4_000);
        expect(large, measured).toBeLessThanOrEqual(6 * small);
      } finally {
        await db.end();
      }
    }, 180_000);
  },
);
