if (process.argv.includes("--phase24-contract-check")) {
  const { runPhase24ContractCheck } =
    await import("./phase24-contract-check.mjs");

  process.exitCode = await runPhase24ContractCheck(
    process.argv.slice(2),
    import.meta.url,
  );
} else {
  const [
    { default: nextEnv },
    { repoRoot },
    { runCommand },
    { DEMO_ADMIN_EMAIL, DEMO_ADMIN_PASSWORD },
    { strictLocalE2eEnv },
  ] = await Promise.all([
    import("@next/env"),
    import("./lib/paths.mjs"),
    import("./lib/process.mjs"),
    import("./lib/local-data.mjs"),
    import("./lib/strict-e2e-env.mjs"),
  ]);

  const { loadEnvConfig } = nextEnv;

  loadEnvConfig(repoRoot);
  // The seeded login the local CMS seed creates (the published local fixture
  // of scripts/cms/lib/local-data.mjs), unless the environment names another:
  // cms:local:verify requires both, and the spec signs in through the form
  // with them.
  process.env.DEMO_ADMIN_EMAIL ||= DEMO_ADMIN_EMAIL;
  process.env.DEMO_PASSWORD ||= DEMO_ADMIN_PASSWORD;

  runCommand(
    "verify local CMS before strict E2E",
    "bun",
    ["run", "cms:local:verify"],
    {
      cwd: repoRoot,
    },
  );

  runCommand(
    "run strict local CMS E2E suite",
    "node",
    [
      "node_modules/@playwright/test/cli.js",
      "test",
      "tests/e2e/cms-local-happy-path.spec.ts",
      "--project=chromium",
      "--workers=1",
    ],
    {
      cwd: repoRoot,
      env: strictLocalE2eEnv(process.env),
    },
  );
}
