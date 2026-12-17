import { spawnSync } from "node:child_process";

import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { z } from "zod";

import { observeDirectoryPrefetch } from "./browser-prefetch.mjs";
import { directoryPath } from "./directory";
import { seedDirectory } from "./seed-directory";
import { isLoopbackDatabaseUrl } from "../../packages/env/src/database-url.mjs";
import { releaseOrigin } from "../e2e/helpers/public-release";

const reads = z.object({ readsPerRequest: z.number() });

const loadReport = z.object({
  passed: z.boolean(),
  thumbnails: z.number(),
  page: z.object({ admitted: reads }),
  image: reads,
  prefetch: reads,
});

test("the directory meets its budgets before and after withdrawal with one admission read per page", async ({
  page,
}) => {
  expect(isLoopbackDatabaseUrl(process.env.PUBLIC_RELEASE_E2E_DB_URL)).toBe(
    true,
  );

  const db = new Client({
    connectionString: process.env.PUBLIC_RELEASE_E2E_DB_URL,
  });

  await db.connect();

  try {
    const world = await seedDirectory(db);
    const origin = releaseOrigin(world.host);

    const live = spawnSync(
      "bun",
      [
        "tests/perf/public-release-load.ts",
        "--origin",
        origin,
        "--visitors",
        "10",
        "--duration-seconds",
        "20",
      ],
      { encoding: "utf-8", timeout: 90_000 },
    );

    process.stdout.write(live.stdout ?? "");
    expect(live.status, live.stderr || live.error?.message).toBe(0);
    const report = loadReport.parse(JSON.parse(live.stdout));
    expect(report.passed).toBe(true);
    expect(report.thumbnails).toBe(24);
    expect(report.page.admitted.readsPerRequest).toBe(1);
    expect(report.image.readsPerRequest).toBe(1);
    expect(report.prefetch.readsPerRequest).toBe(1);

    const observation = await observeDirectoryPrefetch(
      page,
      origin,
      directoryPath,
      report.prefetch.readsPerRequest,
    );

    console.log(JSON.stringify(observation));
    await page.close();

    const result = spawnSync("bun", ["tests/perf/local-proof.ts"], {
      input: JSON.stringify(world),
      encoding: "utf-8",
      timeout: 90_000,
    });

    process.stdout.write(result.stdout ?? "");
    expect(result.status, result.stderr || result.error?.message).toBe(0);
  } finally {
    await db.end();
  }
});
