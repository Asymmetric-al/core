export const SEED_READY = `\${{ !cancelled() && steps.seed.outcome == 'success' }}`;

export const REHEARSAL_ENDED = `\${{ !cancelled() && (steps.bootstrap.outcome == 'success' || steps.bootstrap.outcome == 'failure') }}`;

export const PROGRAM_SHARD_COUNT = 6;

export const PROGRAM_SHARDS = [
  { shard: "1", run: "node scripts/github/run-realstack-shard.mjs 1/6" },
  { shard: "2", run: "node scripts/github/run-realstack-shard.mjs 2/6" },
  { shard: "3", run: "node scripts/github/run-realstack-shard.mjs 3/6" },
  { shard: "4", run: "node scripts/github/run-realstack-shard.mjs 4/6" },
  { shard: "5", run: "node scripts/github/run-realstack-shard.mjs 5/6" },
  { shard: "6", run: "node scripts/github/run-realstack-shard.mjs 6/6" },
] as const;

export const MIGRATION_JOBS = [
  "migrate",
  "migrate-release",
  ...PROGRAM_SHARDS.map(({ shard }) => `migrate-program-${shard}`),
];

export const DATABASE_JOBS = [...MIGRATION_JOBS, "affected-database"];

export const IN_MIGRATE_JOB =
  process.env.GITHUB_ACTIONS === "true" &&
  DATABASE_JOBS.includes(process.env.GITHUB_JOB ?? "");

export const SMOKE_GATE_NEEDS = [...MIGRATION_JOBS, "smoke", "test-e2e-smoke"];
