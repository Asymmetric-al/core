export const SEED_READY =
  "${{ !cancelled() && steps.seed.outcome == 'success' }}";

export const PROGRAM_SHARDS = [
  { range: "2670-2674", pattern: "267[0-4]" },
  { range: "2675-2679", pattern: "267[5-9]" },
  { range: "2680-2689", pattern: "268[0-9]" },
] as const;

export const MIGRATION_JOBS = [
  "migrate",
  "migrate-release",
  ...PROGRAM_SHARDS.map(({ range }) => `migrate-program-${range}`),
];

export const IN_MIGRATE_JOB =
  process.env.GITHUB_ACTIONS === "true" &&
  MIGRATION_JOBS.includes(process.env.GITHUB_JOB ?? "");

export const SMOKE_GATE_NEEDS = [...MIGRATION_JOBS, "smoke", "test-e2e-smoke"];
