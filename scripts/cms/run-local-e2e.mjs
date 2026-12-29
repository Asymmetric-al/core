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
    { requireDisposableDatabase },
    { authMailRunEnv },
    { runStrictCases, happyFile, scopeFile },
    { requireStrictSettings },
    { strictLocalE2eEnv },
  ] = await Promise.all([
    import("@next/env"),
    import("./lib/paths.mjs"),
    import("./lib/process.mjs"),
    import("../lib/environment-marker.mjs"),
    import("../e2e/run-auth-mail.mjs"),
    import("./lib/strict-cases.mjs"),
    import("./lib/strict-scope.mjs"),
    import("./lib/strict-e2e-env.mjs"),
  ]);

  nextEnv.loadEnvConfig(repoRoot);
  const local = strictLocalE2eEnv();
  requireStrictSettings(process.env, local);

  const env = authMailRunEnv(
    {
      SUPABASE_SERVICE_ROLE_KEY: local.SUPABASE_SERVICE_ROLE_KEY,
      SUPABASE_SECRET_KEY: local.SUPABASE_SECRET_KEY,
      E2E_AUTH_MAIL_DB_URL: local.PAYLOAD_DATABASE_URI,
      AUTH_MAIL_ADMIN_PORT: new URL(local.PLAYWRIGHT_ADMIN_BASE_URL).port,
      AUTH_MAIL_DONOR_PORT: new URL(local.PLAYWRIGHT_BASE_URL).port,
      AUTH_MAIL_MISSIONARY_PORT: new URL(local.PLAYWRIGHT_MISSIONARY_BASE_URL)
        .port,
    },
    local,
  );

  requireDisposableDatabase({
    databaseUrl: env.PAYLOAD_DATABASE_URI,
    action: "prepare strict CMS cases on",
  });
  runCommand("seed strict CMS fixtures", "bun", ["run", "cms:fixtures"], {
    cwd: repoRoot,
    env,
  });

  runStrictCases(env, [
    `tests/e2e/${happyFile}`,
    `tests/e2e/${scopeFile}`,
    ...process.argv.slice(2),
  ]);
}
