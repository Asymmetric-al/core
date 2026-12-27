import { spawnSync } from "node:child_process";
import { existsSync, globSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { localStackProfiles } from "./local-stack-suite-profiles.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

export const ROOT = "tests/unit/acceptance";

export const SUITE_GLOBS = [
  "**/*.postgrest.acceptance.test.ts",
  "**/*.localstack.test.ts",
];

const profileName = z.enum(Object.keys(localStackProfiles));

const fixtureConfig = z.strictObject({
  postgrest: profileName.optional(),
  localstack: profileName.optional(),
  files: z.record(z.string(), profileName).optional(),
});

const separatelyVerified = new Set([
  "issue-2675/operator-mfa.localstack.test.ts",
]);

export function discoverSuites(root = ROOT) {
  const selected = new Map();

  const relativeFiles = globSync(SUITE_GLOBS, { cwd: root })
    .map((f) => f.split(path.sep).join("/"))
    .filter((f) => !separatelyVerified.has(f));

  const configs = new Map();

  for (const configFile of globSync("**/local-stack.json", { cwd: root })) {
    const folder = path.dirname(configFile).split(path.sep).join("/");
    let config;

    try {
      config = fixtureConfig.parse(
        JSON.parse(readFileSync(path.join(root, configFile), "utf-8")),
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
      ) {
        throw new Error(`Invalid local stack file in ${configFile}: ${file}`);
      }

      if (file.endsWith(".realstack.acceptance.test.ts")) {
        relativeFiles.push(`${folder}/${file}`);
      }
    }
  }

  for (const file of relativeFiles.sort()) {
    const config = configs.get(path.posix.dirname(file));

    const kind = file.endsWith(".localstack.test.ts")
      ? "localstack"
      : "postgrest";

    const profile =
      config?.files?.[path.posix.basename(file)] ?? config?.[kind];

    if (!profile || !Object.hasOwn(localStackProfiles, profile)) {
      throw new Error(`${file}: declare its fixture in local-stack.json`);
    }

    selected.set(path.join(root, file).split(path.sep).join("/"), profile);
  }

  if (!selected.size) {
    throw new Error("No local stack suites found");
  }

  return selected;
}

const batchArgument = "--vitest-batch";
const runnerPath = import.meta.filename;

async function runVitestBatch(files) {
  if (!files.length) {
    throw new Error("A local stack batch needs at least one file");
  }

  const { startVitest } = await import("vitest/node");

  const context = await startVitest(files, {
    run: true,
    watch: false,
    maxWorkers: 1,
  });

  const modules = context.state.getTestModules();

  const report = {
    passing: modules
      .filter((module) => !module.children.allTests("passed").next().done)
      .map((module) => path.resolve(module.moduleId)),
    skipped: modules.flatMap((module) =>
      [...module.children.allTests("skipped")].flatMap((testCase) =>
        testCase.options.mode === "todo"
          ? []
          : [
              {
                file: path.resolve(module.moduleId),
                title: testCase.fullName,
              },
            ],
      ),
    ),
  };

  writeFileSync(3, JSON.stringify(report));
  await context.exit();
}

const batchReport = z.object({
  passing: z.array(z.string()),
  skipped: z.array(z.object({ file: z.string(), title: z.string() })),
});

const MAY_BE_SKIPPED = /\(fails, never skips\)|@manual/;

function readReport(output) {
  try {
    const { passing, skipped } = batchReport.parse(JSON.parse(String(output)));

    return { complete: true, passing, skipped };
  } catch {
    return { complete: false, passing: [], skipped: [] };
  }
}

export function runSuites(suites, run) {
  let failed = false;
  const batches = new Map();

  for (const [file, profile] of suites) {
    const group = profile === "signIn" ? profile : file;

    if (!batches.has(group)) {
      batches.set(group, { profile, files: [] });
    }

    batches.get(group).files.push(file);
  }

  for (const { profile, files } of batches.values()) {
    const options = {
      env: { ...process.env, ASYM_LOCAL_STACK_SUITE_PROFILE: profile },
      stdio: ["inherit", "inherit", "inherit", "pipe"],
      encoding: "utf-8",
      shell: false,
    };

    if (["operator", "signIn"].includes(profile)) {
      options.timeout = 600_000;
    }

    const result = run(
      process.execPath,
      [
        "--import",
        "./tests/fixtures/load-local-stack-suite.mjs",
        runnerPath,
        batchArgument,
        ...files,
      ],
      options,
    );

    const { complete, passing, skipped } = readReport(result.output?.[3]);
    const broken = !complete || result.status !== 0 || Boolean(result.error);

    for (const file of files) {
      if (!passing.includes(path.resolve(file))) {
        console.error(`No passing cases reported for ${file}`);
        failed = true;
      }

      const unexplained =
        broken || file.endsWith(".realstack.acceptance.test.ts")
          ? []
          : skipped.filter(
              (testCase) =>
                testCase.file === path.resolve(file) &&
                !MAY_BE_SKIPPED.test(testCase.title),
            );

      for (const { title } of unexplained) {
        console.error(
          `${file}: the local stack run skipped "${title}". Let it run, put "(fails, never skips)" in the title of a check that runs only when its setup is missing, or put @manual in the title and say in tooling/quality/manual-tests.json how to run it`,
        );
        failed = true;
      }
    }

    if (broken) {
      console.error(`Local stack verification failed: ${files.join(", ")}`);
      failed = true;
    }
  }

  return failed ? 1 : 0;
}

if (invokedDirectly(import.meta.url)) {
  if (process.argv[2] === batchArgument) {
    await runVitestBatch(process.argv.slice(3));
  } else {
    process.exitCode = runSuites(discoverSuites(), spawnSync);
  }
}
