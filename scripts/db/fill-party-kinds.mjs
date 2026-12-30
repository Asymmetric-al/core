#!/usr/bin/env node

import { invokedDirectly } from "../lib/invoked-directly.mjs";
import {
  admitDatabase,
  databaseRunner,
  parseArguments,
  pauseUnlessStopped,
  RETRYABLE,
  UsageError,
} from "./backfill-donor-giving.mjs";

const BATCH =
  /^(?<id>[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|)\|(?<read>\d+)\|(?<filled>\d+)\|(?<skipped>\d+)\|(?<refused>\d+)$/;

async function nextBatch(run, after, { batchSize, lockTimeout, maxRetries }) {
  const sql = `BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '${lockTimeout}ms';
DO $batch$
DECLARE
  r record;
BEGIN
  SELECT * INTO STRICT r
    FROM private.fill_party_kinds(${after ? `'${after}'::uuid` : "NULL::uuid"}, ${batchSize});
  PERFORM pg_catalog.set_config('asym.party_fill', pg_catalog.concat_ws('|',
    COALESCE(r.last_id::text, ''), r.rows_read, r.filled, r.skipped, r.refused), true);
EXCEPTION
  WHEN query_canceled THEN
    PERFORM pg_catalog.set_config('asym.party_fill', '57014', true);
  WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('asym.party_fill', SQLSTATE, true);
END
$batch$;
SELECT pg_catalog.current_setting('asym.party_fill');
COMMIT;`;

  for (let attempt = 1; ; attempt += 1) {
    const result = await run(sql).catch(() => "unknown");
    const value = result.trim();
    const batch = BATCH.exec(value)?.groups;

    if (batch && (!after || !batch.id || batch.id > after)) {
      return batch;
    }

    const state = /^[0-9A-Z]{5}$/.test(value) ? value : "unknown";
    const progress = `SQLSTATE=${state} after=${after ?? "start"}`;

    if (!RETRYABLE.includes(state) || attempt > maxRetries) {
      console.error(`${progress} stopped`);

      return null;
    }

    console.error(`${progress} retry=${attempt}`);
    await pauseUnlessStopped(Math.min(100 * attempt, 2000));
  }
}

function counts({ read, filled, skipped, refused }) {
  return `read=${read} filled=${filled} skipped=${skipped} refused=${refused}`;
}

async function fill(argv) {
  for (let index = 0; index < argv.length; index += 2) {
    if (
      !["--batch-size", "--lock-timeout", "--max-retries"].includes(argv[index])
    ) {
      throw new UsageError(
        "usage: node scripts/db/fill-party-kinds.mjs [--batch-size 1..1000] [--lock-timeout <ms>] [--max-retries 1..20]",
      );
    }
  }

  const options = parseArguments(["--all-tenants", ...argv]);

  if (!argv.includes("--batch-size")) {
    options.batchSize = 1;
  }

  const run = databaseRunner(admitDatabase());
  let after = null;
  const totals = { read: 0, filled: 0, skipped: 0, refused: 0 };

  for (;;) {
    const batch = await nextBatch(run, after, options);

    if (!batch) {
      return 1;
    }

    if (!batch.id) {
      console.log(counts(totals));

      return totals.refused > 0 ? 1 : 0;
    }

    after = batch.id;
    totals.read += Number(batch.read);
    totals.filled += Number(batch.filled);
    totals.skipped += Number(batch.skipped);
    totals.refused += Number(batch.refused);
    console.log(`through=${after} ${counts(batch)}`);
  }
}

if (invokedDirectly(import.meta.url)) {
  try {
    process.exitCode = await fill(process.argv.slice(2));
  } catch (error) {
    console.error(
      error instanceof UsageError
        ? error.message
        : "Party kind fill failed. Check the database and rerun the job.",
    );
    process.exitCode = 1;
  }
}
