export const SEED_READY = `\${{ !cancelled() && steps.seed.outcome == 'success' }}`;

export const PROGRAM_SHARDS = [
  {
    shard: "1",
    files:
      "tests/unit/acceptance/issue-513/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-514/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-570/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-607/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-608/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-609/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-611/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-612/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-619/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-625/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-2278/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-2279/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-620/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-2676/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-2681/*[a-e].realstack.acceptance.test.ts",
  },
  {
    shard: "2",
    files:
      "tests/unit/acceptance/issue-267[0-4]/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-267[78]/*.realstack.acceptance.test.ts",
  },
  {
    shard: "3",
    files:
      "tests/unit/acceptance/issue-2562/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-2680/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-2681/*[f-r].realstack.acceptance.test.ts",
  },
  {
    shard: "4",
    files:
      "tests/unit/acceptance/issue-2675/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-694/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-1041/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-1047/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-1055/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-1080/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-1081/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-1086/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-1090/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-3702/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-2145/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-2147/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-3581/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-1133/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-1144/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-2070/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-669/*.realstack.acceptance.test.ts",
  },
  {
    shard: "5",
    files:
      "tests/unit/acceptance/issue-2679/*.realstack.acceptance.test.ts tests/unit/acceptance/issue-2681/*s.realstack.acceptance.test.ts tests/unit/acceptance/issue-268[6-9]/*.realstack.acceptance.test.ts",
  },
  {
    shard: "6",
    files:
      "tests/unit/acceptance/issue-2681/*[!a-s].realstack.acceptance.test.ts tests/unit/acceptance/issue-268[2-5]/*.realstack.acceptance.test.ts",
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
