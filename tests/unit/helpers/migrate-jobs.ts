export const SEED_READY = `\${{ !cancelled() && steps.seed.outcome == 'success' }}`;

export const PROGRAM_SHARDS = [
  {
    shard: "1",
    files:
      "tests/unit/acceptance/issue-620/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-2681/[!w]*.realstack.acceptance.test.ts",
  },
  {
    shard: "2",
    files:
      "tests/unit/acceptance/issue-267[4-9]/*.realstack.acceptance.test.ts",
  },
  {
    shard: "3",
    files:
      "tests/unit/acceptance/issue-267[0-3]/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-2562/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-2681/w*.realstack.acceptance.test.ts",
  },
  {
    shard: "4",
    files:
      "tests/unit/acceptance/issue-2680/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-268[2-9]/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-694/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-1041/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-1047/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-1055/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-1080/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-1086/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-1090/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-3702/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-2145/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-2147/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-3581/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-1133/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-1140/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-1144/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-2070/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-669/*.realstack.acceptance.test.ts",
  },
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
