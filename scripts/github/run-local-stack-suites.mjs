import { spawnSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { z } from "zod";

import { localStackProfiles } from "../../tests/fixtures/local-stack-suite-environment.mjs";

const ROOT = "tests/unit/acceptance";
const profileName = z.enum(localStackProfiles);
const fixtureConfig = z.strictObject({
  postgrest: profileName.optional(),
  localstack: profileName.optional(),
  files: z.record(z.string(), profileName).optional(),
});

const separatelyVerified = new Set([
  "issue-2269/donations-embed.postgrest.acceptance.test.ts",
  "issue-2675/operator-mfa.localstack.test.ts",
]);

export function discoverSuites(root = ROOT) {
  const selected = new Map();
  const relativeFiles = globSync(
    ["**/*.postgrest.acceptance.test.ts", "**/*.localstack.test.ts"],
    { cwd: root },
  )
    .map((f) => f.split(path.sep).join("/"))
    .filter((f) => !separatelyVerified.has(f));
  const configs = new Map();
  for (const configFile of globSync("**/local-stack.json", { cwd: root })) {
    const folder = path.dirname(configFile).split(path.sep).join("/");
    let config;
    try {
      config = fixtureConfig.parse(
        JSON.parse(readFileSync(path.join(root, configFile), "utf8")),
      );
    } catch (error) {
      throw new Error(`Invalid suite fixture in ${configFile}`, {
        cause: error,
      });
    }
    configs.set(folder, config);
    for (const file of Object.keys(config.files ?? {})) {
      if (
        path.basename(file) !== file ||
        !/\.(?:postgrest\.acceptance|realstack\.acceptance|localstack)\.test\.ts$/.test(
          file,
        ) ||
        !existsSync(path.join(root, folder, file))
      )
        throw new Error(`Invalid local stack file in ${configFile}: ${file}`);
      if (file.endsWith(".realstack.acceptance.test.ts"))
        relativeFiles.push(`${folder}/${file}`);
    }
  }
  for (const file of relativeFiles.sort()) {
    const config = configs.get(path.posix.dirname(file));
    const kind = file.endsWith(".localstack.test.ts")
      ? "localstack"
      : "postgrest";
    const profile =
      config?.files?.[path.posix.basename(file)] ?? config?.[kind];
    if (!profile || !localStackProfiles.includes(profile))
      throw new Error(`${file}: declare its fixture in local-stack.json`);
    selected.set(path.join(root, file).split(path.sep).join("/"), profile);
  }
  if (!selected.size) throw new Error("No local stack suites found");
  return selected;
}

export function runSuites(suites, run) {
  let failed = false;
  const batches = new Map();
  for (const [file, profile] of suites) {
    const group = profile === "signIn" ? profile : file;
    if (!batches.has(group)) batches.set(group, { profile, files: [] });
    batches.get(group).files.push(file);
  }
  for (const { profile, files } of batches.values()) {
    const result = run(
      process.execPath,
      [
        "--import",
        "./tests/fixtures/load-local-stack-suite.mjs",
        "node_modules/vitest/vitest.mjs",
        "run",
        "--maxWorkers=1",
        ...files,
      ],
      {
        env: { ...process.env, ASYM_LOCAL_STACK_SUITE_PROFILE: profile },
        stdio: "inherit",
        shell: false,
        ...(["operator", "signIn"].includes(profile)
          ? { timeout: 600_000 }
          : {}),
      },
    );
    if (result.status !== 0 || result.error) {
      console.error(`Local stack verification failed: ${files.join(", ")}`);
      failed = true;
    }
  }
  return failed ? 1 : 0;
}

if (
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
) {
  process.exitCode = runSuites(discoverSuites(), spawnSync);
}
