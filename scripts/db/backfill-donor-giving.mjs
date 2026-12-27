#!/usr/bin/env node

import {
  SUPABASE_POOLER_HOST,
  databaseUrlProblem,
  libpqQueryEntries,
} from "../../packages/env/src/database-url.mjs";
import { assertProjectCaFile } from "../cms/lib/postgres.mjs";
import { isLoopbackDatabaseUrl, runPsqlQuery } from "../lib/psql.mjs";
import { assertDatabaseTarget } from "../release/lib/database-target.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const BUCKET = /^([a-z]{3}):((?!0000)\d{4}-(?:0[1-9]|1[0-2])-01):(1[0-5]|\d)$/;

const MONTHS_BATCH = Object.freeze([1, 16]);

const MONTHS_DEFAULT_BATCH = 16;

export const RETRYABLE = Object.freeze(["40001", "55P03", "40P01"]);

export const DEFAULTS = Object.freeze({
  batchSize: 200,
  lockTimeout: 2000,
  maxRetries: 5,
  checkTimeout: 300_000,
  clientTimeout: 900,
});

const BOUNDS = Object.freeze({
  batchSize: [1, 1000],
  lockTimeout: [1, 600_000],
  maxRetries: [1, 20],
  checkTimeout: [1000, 3_600_000],
  clientTimeout: [30, 7200],
});

const NUMERIC = Object.freeze({
  "--batch-size": "batchSize",
  "--lock-timeout": "lockTimeout",
  "--max-retries": "maxRetries",
  "--check-timeout": "checkTimeout",
  "--client-timeout": "clientTimeout",
});

export const USAGE =
  "usage: node scripts/db/backfill-donor-giving.mjs --tenant-id <uuid> [--after-donor <uuid>] | --all-tenants\n" +
  "         [--batch-size 1..1000] [--lock-timeout <ms>] [--max-retries 1..20] [--check-timeout <ms>]\n" +
  "         [--client-timeout 30..7200 seconds, default 900] [--verify-only]\n" +
  "   or: node scripts/db/backfill-donor-giving.mjs --months --tenant-id <uuid> [--after-bucket <currency>:<YYYY-MM-01>:<shard>] | --months --all-tenants\n" +
  "         [--batch-size 1..16, default 16] and the other options above\n" +
  "Set BACKFILL_DATABASE_URL (and BACKFILL_SUPABASE_PROJECT_REF for a hosted address); never put an address or a password on the command line.";

export class UsageError extends Error {
  name = "UsageError";
}

const looksLikeSecret = (value) =>
  /:\/\/|password|^postgres(ql)?:|@[^\s]*:/i.test(value);

export function parseArguments(argv) {
  if (argv.some((a) => looksLikeSecret(String(a)))) {
    throw new UsageError(
      "an address or a password may not be given on the command line; set BACKFILL_DATABASE_URL.",
    );
  }

  const months = argv.includes("--months");

  const options = months
    ? { ...DEFAULTS, batchSize: MONTHS_DEFAULT_BATCH, verifyOnly: false }
    : { ...DEFAULTS, verifyOnly: false };

  const seen = new Set();

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];

    if (seen.has(flag)) {
      throw new UsageError(`${flag} is given twice.`);
    }

    if (flag === "--help") {
      return { help: true };
    }

    if (flag === "--all-tenants" || flag === "--verify-only") {
      seen.add(flag);
      options[flag === "--all-tenants" ? "allTenants" : "verifyOnly"] = true;
      continue;
    }

    if (flag === "--months") {
      seen.add(flag);
      options.months = true;
      continue;
    }

    const value = argv[i + 1];

    if (flag === "--after-bucket") {
      if (!BUCKET.test(value ?? "")) {
        throw new UsageError(
          "--after-bucket needs <currency>:<YYYY-MM-01>:<shard>: three lowercase letters, the first day of a month and a shard from 0 to 15.",
        );
      }

      seen.add(flag);
      options.afterBucket = value;
      i += 1;
      continue;
    }

    if (flag === "--tenant-id" || flag === "--after-donor") {
      if (!UUID.test(value ?? "")) {
        throw new UsageError(`${flag} needs an ID (UUID).`);
      }

      seen.add(flag);
      options[flag === "--tenant-id" ? "tenantId" : "afterDonor"] =
        value.toLowerCase();
      i += 1;
      continue;
    }

    if (Object.hasOwn(NUMERIC, flag)) {
      const key = NUMERIC[flag];

      const [min, max] =
        months && key === "batchSize" ? MONTHS_BATCH : BOUNDS[key];

      if (!/^\d+$/.test(value ?? "") || +value < min || +value > max) {
        throw new UsageError(
          `${flag} needs a whole number from ${min} to ${max}.`,
        );
      }

      seen.add(flag);
      options[key] = Number(value);
      i += 1;
      continue;
    }

    throw new UsageError(`an argument is not understood.\n${USAGE}`);
  }

  if (Boolean(options.tenantId) === Boolean(options.allTenants)) {
    throw new UsageError(`name exactly one scope.\n${USAGE}`);
  }

  if (options.months && options.afterDonor) {
    throw new UsageError(
      "--months resumes with --after-bucket, not --after-donor.",
    );
  }

  if (options.afterBucket && !options.months) {
    throw new UsageError("--after-bucket needs --months.");
  }

  if (options.afterBucket && !options.tenantId) {
    throw new UsageError("--after-bucket needs --tenant-id.");
  }

  if (options.afterBucket && options.verifyOnly) {
    throw new UsageError(
      "--verify-only rebuilds nothing, so it takes no --after-bucket.",
    );
  }

  if (options.afterDonor && !options.tenantId) {
    throw new UsageError("--after-donor needs --tenant-id.");
  }

  if (options.afterDonor && options.verifyOnly) {
    throw new UsageError(
      "--verify-only rebuilds nothing, so it takes no --after-donor.",
    );
  }

  return options;
}

export function admitDatabase(env = process.env) {
  const databaseUrl = env.BACKFILL_DATABASE_URL?.trim();

  if (!databaseUrl) {
    throw new UsageError("BACKFILL_DATABASE_URL is not set.");
  }

  if (databaseUrlProblem(databaseUrl, { forPsql: true }) !== null) {
    throw new UsageError(
      "BACKFILL_DATABASE_URL is refused: psql would not take it as written (a key in its query, such as options, or its shape); give the plain address and set nothing else in it.",
    );
  }

  if (isLoopbackDatabaseUrl(databaseUrl)) {
    return databaseUrl;
  }

  const projectRef = env.BACKFILL_SUPABASE_PROJECT_REF?.trim();

  if (!projectRef) {
    throw new UsageError(
      "BACKFILL_DATABASE_URL is not on this machine; set BACKFILL_SUPABASE_PROJECT_REF to the hosted project it must address.",
    );
  }

  const targetError =
    "BACKFILL_DATABASE_URL must address BACKFILL_SUPABASE_PROJECT_REF as postgres with exactly one sslmode=verify-full and sslrootcert naming the absolute path of the project's readable CA certificate file (not system).";

  let url;

  try {
    assertDatabaseTarget({ databaseUrl, projectRef, role: "postgres" });

    const certificates = libpqQueryEntries(databaseUrl).filter(
      ([key]) => key === "sslrootcert",
    );

    if (certificates.length !== 1) {
      throw new Error(targetError);
    }

    assertProjectCaFile(certificates[0][1]);
    url = new URL(databaseUrl);
  } catch {
    throw new UsageError(targetError);
  }

  if (SUPABASE_POOLER_HOST.test(url.hostname) && url.port === "6543") {
    throw new UsageError(
      "BACKFILL_DATABASE_URL names the transaction pooler (port 6543); use the session pooler on port 5432.",
    );
  }

  return databaseUrl;
}

export function batchStatement({ tenantId, after, batchSize, lockTimeout }) {
  const afterSql = after ? `'${after}'::uuid` : "NULL::uuid";

  return `BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '${lockTimeout}ms';
DO $batch$
BEGIN
  PERFORM pg_catalog.set_config('asym.backfill_cursor',
    COALESCE(private.rebuild_donor_giving('${tenantId}'::uuid, ${afterSql}, ${batchSize})::text, ''), true);
  PERFORM pg_catalog.set_config('asym.backfill_state', 'ok', true);
EXCEPTION
  WHEN query_canceled THEN
    PERFORM pg_catalog.set_config('asym.backfill_state', '57014', true);
  WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('asym.backfill_state', SQLSTATE, true);
END
$batch$;
SELECT pg_catalog.current_setting('asym.backfill_state') || ' '
       || COALESCE(pg_catalog.current_setting('asym.backfill_cursor', true), '');
COMMIT;`;
}

export function monthsBatchStatement({
  tenantId,
  after,
  batchSize,
  lockTimeout,
}) {
  const [, currency, month, shard] = BUCKET.exec(after ?? "") ?? [];

  const afterSql = currency
    ? `'${currency}'::text, '${month}'::date, ${shard}::smallint`
    : "NULL::text, NULL::date, NULL::smallint";

  return `BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '${lockTimeout}ms';
DO $batch$
DECLARE
  v_next text;
BEGIN
  SELECT pg_catalog.concat_ws(':', b.currency, pg_catalog.to_char(b.month_start, 'YYYY-MM-DD'), b.shard)
    INTO v_next
    FROM private.rebuild_giving_month('${tenantId}'::uuid, ${afterSql}, ${batchSize}) AS b;
  PERFORM pg_catalog.set_config('asym.backfill_cursor', COALESCE(v_next, ''), true);
  PERFORM pg_catalog.set_config('asym.backfill_state', 'ok', true);
EXCEPTION
  WHEN query_canceled THEN
    PERFORM pg_catalog.set_config('asym.backfill_state', '57014', true);
  WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('asym.backfill_state', SQLSTATE, true);
END
$batch$;
SELECT pg_catalog.current_setting('asym.backfill_state') || ' '
       || COALESCE(pg_catalog.current_setting('asym.backfill_cursor', true), '');
COMMIT;`;
}

const COUNTS = [
  "expected",
  "stored",
  "missing",
  "extra",
  "unready",
  "mismatched",
];

const GIVING_ONLY = "giving_only";

export function checkStatement({ tenantId, checkTimeout }) {
  return `BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL statement_timeout = '${checkTimeout}ms';
DO $check$
DECLARE
  r record;
  v_state text := 'ok';
BEGIN
  IF pg_catalog.to_regprocedure('private.record_crm_donor_giving(uuid)') IS NULL THEN
    v_state := '${GIVING_ONLY}';
    SELECT * INTO STRICT r FROM private.check_donor_giving_coverage('${tenantId}'::uuid);
  ELSE
    SELECT * INTO STRICT r FROM private.record_crm_donor_giving('${tenantId}'::uuid);
  END IF;
  PERFORM pg_catalog.set_config('asym.backfill_check', pg_catalog.concat_ws(' ', v_state, r.complete,
    r.expected_keys, r.stored_keys, r.missing_keys, r.extra_keys, r.unready_keys, r.mismatched_keys), true);
EXCEPTION
  WHEN query_canceled THEN
    PERFORM pg_catalog.set_config('asym.backfill_check', 'timeout', true);
  WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('asym.backfill_check', SQLSTATE, true);
END
$check$;
SELECT pg_catalog.current_setting('asym.backfill_check');
COMMIT;`;
}

export function monthsCheckStatement({ tenantId, checkTimeout }) {
  return `BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL statement_timeout = '${checkTimeout}ms';
DO $check$
DECLARE
  r record;
BEGIN
  SELECT * INTO STRICT r FROM private.record_giving_month_coverage('${tenantId}'::uuid);
  PERFORM pg_catalog.set_config('asym.backfill_check', pg_catalog.concat_ws(' ', 'ok', r.complete,
    r.expected_buckets, r.stored_buckets, r.missing_buckets, r.extra_buckets, r.unready_buckets, r.mismatched_buckets), true);
EXCEPTION
  WHEN query_canceled THEN
    PERFORM pg_catalog.set_config('asym.backfill_check', 'timeout', true);
  WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('asym.backfill_check', SQLSTATE, true);
END
$check$;
SELECT pg_catalog.current_setting('asym.backfill_check');
COMMIT;`;
}

export const TENANTS_STATEMENT =
  "SELECT t.id FROM public.tenants AS t ORDER BY t.id;";

const lastLine = (out) =>
  String(out ?? "")
    .trim()
    .split(/\r?\n/)
    .pop()
    ?.trim() ?? "";

const resumeHint = (tenantId, cursor) =>
  `resume with --tenant-id ${tenantId}${cursor ? ` --after-donor ${cursor}` : ""}, or run again`;

const monthsResumeHint = (tenantId, cursor) =>
  `resume with --months --tenant-id ${tenantId}${cursor ? ` --after-bucket ${cursor}` : ""}, or run again`;

const CANCELLED = /\bcanceling statement due to\b/;

const pastDeadline = (error) => error?.cause?.code === "ETIMEDOUT";

export function pauseUnlessStopped(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();

      return;
    }

    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };

    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

const stoppedBeforeCheck = (tenantId, mode = "") =>
  `stopped: before checking organization ${tenantId}; not verified; check with ${mode}--tenant-id ${tenantId} --verify-only, or run again.`;

export async function backfill(options, { run, log, sleep, stopRequested }) {
  let tenants;

  const deadline = `--client-timeout (${options.clientTimeout} seconds)`;

  const mode = options.months ? "--months " : "";
  const hint = options.months ? monthsResumeHint : resumeHint;
  const cursorForm = options.months ? BUCKET : UUID;

  const verifyAgain = (tenantId) =>
    options.allTenants
      ? `${mode}--all-tenants --verify-only`
      : `${mode}--tenant-id ${tenantId} --verify-only`;

  const unreachable = (where) =>
    log(
      `error: ${where}: the database could not be reached, or its client could not start (postgresql-client 16 or later, PSQL_BIN).`,
    );

  if (options.allTenants) {
    try {
      tenants = String(await run(TENANTS_STATEMENT))
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => UUID.test(s));
    } catch (error) {
      if (pastDeadline(error)) {
        log(
          `error: listing organizations ran past ${deadline}; nothing was rebuilt; run again.`,
        );
      } else {
        unreachable("listing organizations");
      }

      return 1;
    }
  } else {
    tenants = [options.tenantId];
  }

  log(`organizations: ${tenants.length}`);

  if (!options.verifyOnly) {
    for (const tenantId of tenants) {
      let cursor =
        tenantId === options.tenantId
          ? ((options.months ? options.afterBucket : options.afterDonor) ??
            null)
          : null;

      let batches = 0;

      for (;;) {
        if (stopRequested()) {
          log(`stopped: organization ${tenantId}; ${hint(tenantId, cursor)}.`);

          return 1;
        }

        let outcome;

        for (let attempt = 1; ; attempt += 1) {
          let out;

          try {
            out = await run(
              (options.months ? monthsBatchStatement : batchStatement)({
                tenantId,
                after: cursor,
                batchSize: options.batchSize,
                lockTimeout: options.lockTimeout,
              }),
            );
          } catch (error) {
            if (stopRequested()) {
              log(
                `stopped: organization ${tenantId}; ${hint(tenantId, cursor)}.`,
              );
            } else if (pastDeadline(error)) {
              log(
                `error: organization ${tenantId}: batch after ${cursor ?? "the start"} ran past ${deadline}; its outcome is unknown (it may have committed); ${hint(tenantId, cursor)}.`,
              );
            } else if (CANCELLED.test(String(error?.message ?? ""))) {
              log(
                `error: organization ${tenantId}: batch after ${cursor ?? "the start"} was cancelled (SQLSTATE 57014); ${hint(tenantId, cursor)}.`,
              );
            } else {
              unreachable(`organization ${tenantId}`);
              log(`${hint(tenantId, cursor)}.`);
            }

            return 1;
          }

          const [state, next = ""] = lastLine(out).split(" ");

          if (state === "ok" && (next === "" || cursorForm.test(next))) {
            outcome = next || null;
            break;
          }

          if (RETRYABLE.includes(state) && attempt <= options.maxRetries) {
            log(
              `organization ${tenantId}: batch after ${cursor ?? "the start"} met SQLSTATE ${state}; retry ${attempt} of ${options.maxRetries}.`,
            );
            await sleep(Math.min(100 * attempt, 2000));

            if (stopRequested()) {
              log(
                `stopped: organization ${tenantId}; ${hint(tenantId, cursor)}.`,
              );

              return 1;
            }

            continue;
          }

          const code = /^[0-9A-Z]{5}$/.test(state) ? state : "unknown";

          const why = RETRYABLE.includes(code)
            ? `still met SQLSTATE ${code} after ${options.maxRetries} retries`
            : `failed with SQLSTATE ${code}`;

          log(
            `error: organization ${tenantId}: batch after ${cursor ?? "the start"} ${why}; ${hint(tenantId, cursor)}.`,
          );

          return 1;
        }

        if (outcome === null) {
          log(`organization ${tenantId}: rebuilt in ${batches} batches.`);
          break;
        }

        batches += 1;
        cursor = outcome;
        log(
          `organization ${tenantId}: batch ${batches} committed through ${options.months ? "bucket" : "donor"} ${cursor}.`,
        );
      }
    }
  }

  let allComplete = true;

  for (const tenantId of tenants) {
    if (stopRequested()) {
      log(stoppedBeforeCheck(tenantId, mode));

      return 1;
    }

    let out;

    try {
      out = await run(
        (options.months ? monthsCheckStatement : checkStatement)({
          tenantId,
          checkTimeout: options.checkTimeout,
        }),
      );
    } catch (error) {
      if (stopRequested()) {
        log(stoppedBeforeCheck(tenantId, mode));
      } else if (pastDeadline(error)) {
        log(
          `error: checking organization ${tenantId} ran past ${deadline}; not verified; check with ${verifyAgain(tenantId)}, or run again.`,
        );
      } else {
        unreachable(`checking organization ${tenantId}`);
      }

      return 1;
    }

    const [state, complete, ...counts] = lastLine(out).split(" ");

    if (state === "timeout") {
      log(
        `organization ${tenantId}: not verified (the check ran past --check-timeout).`,
      );
      allComplete = false;
      continue;
    }

    if (
      (state !== "ok" && state !== GIVING_ONLY) ||
      counts.length !== COUNTS.length ||
      counts.some((c) => !/^\d+$/.test(c))
    ) {
      const code = /^[0-9A-Z]{5}$/.test(state) ? state : "unknown";
      log(
        `organization ${tenantId}: not verified (the check failed with SQLSTATE ${code}).`,
      );
      allComplete = false;
      continue;
    }

    const done = complete === "true" || complete === "t";

    log(
      `organization ${tenantId}: complete=${done} ${COUNTS.map((name, i) => `${name}=${counts[i]}`).join(" ")}`,
    );

    if (state === GIVING_ONLY) {
      log(
        `organization ${tenantId}: the CRM list's own rows were not checked: this database has no private.record_crm_donor_giving (20270276230000 is not applied).`,
      );
    }

    if (!done) {
      allComplete = false;
    }
  }

  if (stopRequested()) {
    const last = tenants.at(-1);

    log(
      last === undefined
        ? "stopped: no organization was checked, so coverage is not reported; run again."
        : `stopped: after checking organization ${last}, so coverage is not reported; check with ${verifyAgain(last)}, or run again.`,
    );

    return 1;
  }

  log(allComplete ? "coverage: complete" : "coverage: NOT complete");

  return allComplete ? 0 : 1;
}

export function databaseRunner(
  databaseUrl,
  env = process.env,
  query = runPsqlQuery,
  timeoutMs = DEFAULTS.clientTimeout * 1000,
) {
  return async (sql) =>
    query({
      databaseUrl,
      sql,
      psqlBin: env.PSQL_BIN?.trim() || "psql",
      baseEnv: env,
      noPassword: true,
      timeoutMs,
    });
}

export async function main(
  argv = process.argv.slice(2),
  env = process.env,
  deps = {},
) {
  const log = deps.log ?? ((line) => console.log(line));
  const error = deps.error ?? ((line) => console.error(line));
  let options;
  let databaseUrl;

  try {
    options = parseArguments(argv);

    if (options.help) {
      log(USAGE);

      return 0;
    }

    databaseUrl = deps.run ? null : admitDatabase(env);
  } catch (error_) {
    error(
      `error: ${error_ instanceof UsageError ? error_.message : "the arguments or the address are refused."}`,
    );

    return 2;
  }

  let stop = false;
  const stopped = new AbortController();

  const onSignal = () => {
    stop = true;
    stopped.abort();
  };

  const signals = deps.signals ?? process;
  signals.on("SIGINT", onSignal);
  signals.on("SIGTERM", onSignal);

  const run =
    deps.run ??
    databaseRunner(databaseUrl, env, deps.query, options.clientTimeout * 1000);

  const sleep = deps.sleep ?? pauseUnlessStopped;

  try {
    return await backfill(options, {
      run: async (sql) => {
        const out = await run(sql);
        await new Promise((resolve) => {
          setImmediate(resolve);
        });

        return out;
      },
      log,
      sleep: (ms) => sleep(ms, stopped.signal),
      stopRequested: () => stop,
    });
  } finally {
    signals.off("SIGINT", onSignal);
    signals.off("SIGTERM", onSignal);
  }
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = await main();
}
