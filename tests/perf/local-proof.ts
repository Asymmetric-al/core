import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

import pg from "pg";

import { directoryPath } from "./directory";
import { runLoad } from "./load";
import { planBudgets } from "./report";
import { seedDirectory } from "./seed-directory";
import { isLoopbackDatabaseUrl } from "../../packages/env/src/database-url.mjs";
import { releaseOrigin, withdrawPath } from "../e2e/helpers/public-release";

async function prove() {
  if (!isLoopbackDatabaseUrl(process.env.PUBLIC_RELEASE_E2E_DB_URL))
    throw new Error("Use the local public release runner.");
  const db = new pg.Client({
    connectionString: process.env.PUBLIC_RELEASE_E2E_DB_URL,
  });
  await db.connect();
  try {
    const world = await seedDirectory(db);
    const options = {
      origin: releaseOrigin(world.host),
      visitors: 10,
      durationSeconds: 20,
      budgets: planBudgets,
    };
    const live = spawnSync(
      "bun",
      [
        "tests/perf/public-release-load.ts",
        "--origin",
        options.origin,
        "--visitors",
        String(options.visitors),
        "--duration-seconds",
        String(options.durationSeconds),
      ],
      { encoding: "utf8" },
    );
    process.stdout.write(live.stdout);
    assert.equal(live.status, 0, "The live load CLI must exit successfully.");
    const admitted: Awaited<ReturnType<typeof runLoad>> = JSON.parse(
      live.stdout,
    );
    assert.equal(admitted.page.admitted.readsPerRequest, 1);
    const browser = spawnSync(
      "node",
      [
        "tests/perf/browser-prefetch.mjs",
        options.origin,
        directoryPath,
        String(admitted.prefetch.readsPerRequest),
      ],
      { encoding: "utf8", timeout: 60000 },
    );
    assert.equal(browser.status, 0, browser.stderr);
    process.stdout.write(browser.stdout);
    const refused = await runLoad(db, options, () =>
      withdrawPath(db, world, directoryPath),
    );
    console.log(JSON.stringify(refused));
    for (const [report, withdrawal] of [
      [admitted, false],
      [refused, true],
    ] as const) {
      assert.equal(report.thumbnails, 24);

      assert.equal(report.prefetch.readsPerRequest, 1);
      assert.equal(report.unexpected404, 0);
      assert.equal(report.expected404 > 0, withdrawal);
      assert.equal(report.passed, !withdrawal);
      assert.deepEqual(
        report.breaches,
        withdrawal
          ? ["refused page: more than one admission read per request"]
          : [],
      );
      assert.equal(report.page.refused.readsPerRequest, withdrawal ? 2 : null);
    }
  } finally {
    await db.end();
  }
}

await prove();
