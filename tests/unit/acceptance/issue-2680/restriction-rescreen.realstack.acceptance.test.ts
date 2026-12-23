import { Client, DatabaseError } from "pg";
import { describe, expect, it, test } from "vitest";

import {
  createGivingWorld,
  journeyAccounts,
  removeGivingWorld,
} from "../../../e2e/helpers/guest-giving";
import {
  liveHeads,
  restrictWorker,
  seedReleaseWorld,
  withdrawPath,
} from "../../../e2e/helpers/public-release";
import { insertRelease } from "./public-admission-fixture";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./harness";
import { readColumn, readText } from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job provides its database",
  () => {
    expect(ADMIN_URL).toBeTruthy();
  },
);

const SAMPLE_DEADLINE_MS = 12_000;

async function measure(headCount: number) {
  const db = new Client({ connectionString: ADMIN_URL });
  await db.connect();
  const giving = await createGivingWorld(db, journeyAccounts());
  const world = await seedReleaseWorld(db, giving, headCount - 4);
  await db.query(
    "update public.parties set public_alias = 'Field team' where tenant_id = $1 and id = $2",
    [world.tenant, world.restrictParty],
  );

  try {
    await expect(liveHeads(db, world.tenant)).resolves.toBe(headCount);
    await db.query("BEGIN");

    try {
      await db.query("select set_config('statement_timeout', $1, true)", [
        String(SAMPLE_DEADLINE_MS),
      ]);
      let elapsed: number;

      try {
        elapsed = await restrictWorker(db, world);
      } catch (error) {
        if (
          error instanceof DatabaseError &&
          error.code === "57014" &&
          error.message === "canceling statement due to statement timeout"
        ) {
          return Infinity;
        }

        throw error;
      }

      await expect(liveHeads(db, world.tenant)).resolves.toBe(headCount - 1);

      const { rows } = await db.query(
        "select status, withdrawal_cause from public.site_release_heads where tenant_id = $1 and doc_id = (select doc_id from public.site_releases where id = $2)",
        [world.tenant, world.releases.restrict],
      );

      expect(rows).toEqual([
        { status: "withdrawn", withdrawal_cause: "worker_restriction" },
      ]);

      return elapsed;
    } finally {
      await db.query("ROLLBACK");
    }
  } finally {
    await removeGivingWorld(db, giving);
    await db.query("delete from auth.users where id = $1", [world.user]);
    await db.end();
  }
}

async function restrictionTimings(run = measure) {
  await run(27);
  await run(108);
  const small: number[] = [];
  const large: number[] = [];

  for (let sample = 0; sample < 3; sample++) {
    small.push(await run(27));
    large.push(await run(108));
  }

  const median = (samples: number[]) => {
    const middle = samples.sort((a, b) => a - b)[1];

    if (middle === undefined) {
      throw new Error("A median needs the second of three samples");
    }

    return middle;
  };

  return { small: median(small), large: median(large) };
}

test("discards the warmup and tolerates one scheduler stall per size while distinguishing quadratic growth", async () => {
  for (const large of [400, 1600]) {
    const samples = new Map([
      [27, [900, 100, 9000, 100]],
      [108, [12_000, 8000, large, large]],
    ]);

    const result = await restrictionTimings(async (size) => {
      const sample = samples.get(size)?.shift();

      if (sample === undefined) {
        throw new Error(`No sample left for ${size} heads`);
      }

      return sample;
    });

    expect(result).toEqual({ small: 100, large });
    expect(result.large <= 6 * result.small).toBe(large === 400);
  }
});

describe.skipIf(!ADMIN_URL)(
  "a worker restriction re-screens live Site heads",
  () => {
    it("reserves the exact index page and preserves its children", async () => {
      const db = new Client({ connectionString: ADMIN_URL });
      await db.connect();

      try {
        expect(
          (
            await db.query(
              "select private.normalize_site_page_path('index') as exact, private.normalize_site_page_path('index/team') as child",
            )
          ).rows,
        ).toEqual([{ exact: null, child: "/index/team" }]);
      } finally {
        await db.end();
      }
    });

    it("screens a literal index link against the home head's worker in publication and restriction", async () => {
      const db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
      const giving = await createGivingWorld(db, journeyAccounts());
      const world = await seedReleaseWorld(db, giving, 0);

      try {
        const worker = readText(
          readColumn(
            (
              await db.query(
                "select ministry_assignment_id from public.site_releases where id = $1",
                [world.releases.restrict],
              )
            ).rows[0],
            "ministry_assignment_id",
          ),
        );

        await withdrawPath(db, world, "/");
        await insertRelease(db, world, {
          tenant: world.tenant,
          site: world.site,
          kind: "page",
          path: "/",
          subject: { kind: "missionary", worker },
        });
        const body = { href: "/index" };

        const linker = await insertRelease(db, world, {
          tenant: world.tenant,
          site: world.site,
          kind: "page",
          path: "/read-home",
          reach: "link_only",
          body,
        });

        expect(
          (
            await db.query(
              "select t.worker_ids from private.extract_core_links_from_body($1, $3::jsonb) l cross join lateral private.resolve_referenced_page_targets($1, $2, 'en', l.page_paths) t",
              [world.tenant, world.site, JSON.stringify(body)],
            )
          ).rows,
        ).toEqual([{ worker_ids: [worker] }]);
        await restrictWorker(db, world);
        expect(
          (
            await db.query(
              "select h.withdrawal_cause from public.site_release_heads h join public.site_releases r using (tenant_id,doc_id) where r.id=$1",
              [linker],
            )
          ).rows,
        ).toEqual([{ withdrawal_cause: "worker_restriction" }]);
      } finally {
        await removeGivingWorld(db, giving);
        await db.query("delete from auth.users where id=$1", [world.user]);
        await db.end();
      }
    });

    it("withdraws a menu that leads to a worker's page at /missionaries when the worker is restricted", async () => {
      const db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
      const giving = await createGivingWorld(db, journeyAccounts());
      const world = await seedReleaseWorld(db, giving, 0);

      const admitted = async () =>
        (
          await db.query<{ release_id: string }>(
            "select release_id from public.admit_public_request_v2($1, '/missionaries') where release_id is not null",
            [world.host],
          )
        ).rows.map((row) => row.release_id);

      const menuHead = async (release: string) =>
        (
          await db.query<{
            status: string;
            withdrawal_cause: string | null;
          }>(
            "select h.status, h.withdrawal_cause from public.site_release_heads h join public.site_releases r using (tenant_id, doc_id) where r.id = $1",
            [release],
          )
        ).rows;

      try {
        const page = await insertRelease(db, world, {
          tenant: world.tenant,
          site: world.site,
          kind: "page",
          path: "/missionaries",
          subject: { kind: "missionary", worker: world.restrictWorker },
        });

        const body = {
          label: "Main",
          items: [{ label: "Our missionaries", href: "/missionaries" }],
        };

        const menu = await insertRelease(db, world, {
          tenant: world.tenant,
          site: world.site,
          kind: "navigation",
          path: null,
          body,
        });

        await expect(admitted()).resolves.toEqual([page]);
        expect(
          (
            await db.query(
              "select t.worker_ids from private.extract_core_links_from_body($1, $3::jsonb) l cross join lateral private.resolve_referenced_page_targets($1, $2, 'en', l.page_paths) t",
              [world.tenant, world.site, JSON.stringify(body)],
            )
          ).rows,
        ).toEqual([{ worker_ids: [world.restrictWorker] }]);
        await expect(menuHead(menu)).resolves.toEqual([
          { status: "live", withdrawal_cause: null },
        ]);

        await restrictWorker(db, world);

        await expect(menuHead(menu)).resolves.toEqual([
          { status: "withdrawn", withdrawal_cause: "worker_restriction" },
        ]);
        await expect(admitted()).resolves.toEqual([]);
      } finally {
        await removeGivingWorld(db, giving);
        await db.query("delete from auth.users where id=$1", [world.user]);
        await db.end();
      }
    });

    it("scales from 27 to 108 heads within six times the smaller run and four seconds", async () => {
      const { small, large } = await restrictionTimings();

      const duration = (ms: number) =>
        Number.isFinite(ms)
          ? `${ms.toFixed(1)} ms`
          : `at least ${SAMPLE_DEADLINE_MS} ms`;

      const measured = `27 heads: ${duration(small)}, 108 heads: ${duration(large)}`;
      console.info(measured);
      expect.soft(small, measured).toBeLessThanOrEqual(2000);
      expect.soft(large, measured).toBeLessThanOrEqual(4000);
      expect(large, measured).toBeLessThanOrEqual(6 * small);
    }, 360_000);
  },
);
