#!/usr/bin/env node

import { invokedDirectly } from "../lib/invoked-directly.mjs";
import {
  admitDatabase,
  databaseRunner,
  parseArguments,
  UsageError,
} from "./backfill-donor-giving.mjs";

const BATCH =
  /^(?<id>[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|)\|(?<read>\d+)\|(?<filled>\d+)\|(?<skipped>\d+)$/;

async function fill(argv) {
  for (let index = 0; index < argv.length; index += 2) {
    if (!["--batch-size", "--lock-timeout"].includes(argv[index])) {
      throw new UsageError(
        "usage: node scripts/db/fill-party-kinds.mjs [--batch-size 1..1000] [--lock-timeout <ms>]",
      );
    }
  }

  const { batchSize, lockTimeout } = parseArguments(["--all-tenants", ...argv]);
  const run = databaseRunner(admitDatabase());
  let after = null;
  let read = 0;
  let filled = 0;
  let skipped = 0;

  for (;;) {
    const result = await run(`BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '${lockTimeout}ms';
SELECT last_id, rows_read, filled, skipped
  FROM private.fill_party_kinds(${after ? `'${after}'::uuid` : "NULL::uuid"}, ${batchSize});
COMMIT;`);

    const batch = BATCH.exec(result.trim())?.groups;

    if (!batch || (after && batch.id && batch.id <= after)) {
      throw new Error("Invalid batch result");
    }

    if (!batch.id) {
      console.log(`read=${read} filled=${filled} skipped=${skipped}`);

      return;
    }

    after = batch.id;
    read += Number(batch.read);
    filled += Number(batch.filled);
    skipped += Number(batch.skipped);
    console.log(
      `through=${after} read=${batch.read} filled=${batch.filled} skipped=${batch.skipped}`,
    );
  }
}

if (invokedDirectly(import.meta.url)) {
  try {
    await fill(process.argv.slice(2));
  } catch (error) {
    console.error(
      error instanceof UsageError
        ? error.message
        : "Party kind fill failed. Check the database and rerun the job.",
    );
    process.exitCode = 1;
  }
}
