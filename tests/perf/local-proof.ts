import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

import pg from "pg";

import { statusArguments } from "../../scripts/e2e/run-auth-mail.mjs";
import { publicReleaseEnvFromStatus } from "../../scripts/e2e/run-public-release.mjs";
import { releaseOrigin, withdrawPath } from "../e2e/helpers/public-release";
import { directoryPath } from "./directory";
import { runLoad } from "./load";
import { planBudgets } from "./report";
import { seedDirectory } from "./seed-directory";

async function prove() {
  const status = spawnSync(
    "node",
    ["scripts/supabase-cli.mjs", ...statusArguments()],
    { encoding: "utf8" },
  );
  if (status.status !== 0) throw new Error("Local stack unavailable.");
  Object.assign(process.env, publicReleaseEnvFromStatus(status.stdout));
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
    for (const withdrawal of [false, true]) {
      const report = await runLoad(
        db,
        options,
        withdrawal ? () => withdrawPath(db, world, directoryPath) : undefined,
      );
      console.log(JSON.stringify(report));
      assert.equal(report.thumbnails, 24);
      assert.equal(report.page.readsPerView, 1);
      assert.equal(report.prefetch.readsPerPrefetch, 1);
      assert.equal(report.unexpected404, 0);
      assert.equal(report.expected404 > 0, withdrawal);
      assert.equal(report.passed, true);
    }
  } finally {
    await db.end();
  }
}

await prove();
