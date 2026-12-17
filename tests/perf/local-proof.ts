import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { z } from "zod";

import { directoryPath } from "./directory";
import { runLoad } from "./load";
import { planBudgets } from "./report";
import { isLoopbackDatabaseUrl } from "../../packages/env/src/database-url.mjs";
import { releaseOrigin, withdrawPath } from "../e2e/helpers/public-release";
import type { ReleaseWorld } from "../e2e/helpers/public-release";

const uuid = z.templateLiteral([
  z.string(),
  "-",
  z.string(),
  "-",
  z.string(),
  "-",
  z.string(),
  "-",
  z.string(),
]);

const releaseWorld = z.object({
  user: uuid,
  site: z.string(),
  host: z.string(),
  tenant: z.string(),
  releases: z.object({
    home: z.string(),
    about: z.string(),
    linkOnly: z.string(),
    restrict: z.string(),
  }),
  restrictParty: z.string(),
  restrictWorker: z.string(),
  restrictPath: z.string(),
  workerPaths: z.array(z.string()),
  assignment: uuid,
});

async function proveWithdrawal() {
  if (!isLoopbackDatabaseUrl(process.env.PUBLIC_RELEASE_E2E_DB_URL)) {
    throw new Error("Use the local public release runner.");
  }

  const world: ReleaseWorld = releaseWorld.parse(
    JSON.parse(readFileSync(0, "utf-8")),
  );

  assert.match(world.host, /^gg[0-9a-f]+-site-a\.localhost$/);

  const db = new Client({
    connectionString: process.env.PUBLIC_RELEASE_E2E_DB_URL,
  });

  await db.connect();

  try {
    const marker = await db.query<{ kind: string | null }>(
      "SELECT platform.environment_kind() AS kind",
    );

    assert.equal(marker.rows[0]?.kind, "disposable");

    const report = await runLoad(
      db,
      {
        origin: releaseOrigin(world.host),
        visitors: 10,
        durationSeconds: 20,
        budgets: planBudgets,
      },
      () => withdrawPath(db, world, directoryPath),
    );

    console.log(JSON.stringify(report));
    assert.equal(report.thumbnails, 24);
    assert.equal(report.unexpected404, 0);
    assert.ok(report.expected404 > 0);
    assert.equal(report.page.refused.readsPerRequest, 1);
    assert.equal(report.passed, true);
    assert.deepEqual(report.breaches, []);
  } finally {
    await db.end();
  }
}

await proveWithdrawal();
