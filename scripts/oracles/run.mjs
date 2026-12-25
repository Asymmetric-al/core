#!/usr/bin/env node

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ORACLE_CONFIG,
  ORACLE_DIRECTORY,
  oracleWorkspaces,
} from "./lib/oracle-source.mjs";
import { RAN_FILE_VARIABLE } from "./lib/ran-reporter.mjs";
import { EXPLORE_RUNS_MULTIPLIER, REPOSITORY_SEED } from "./lib/seed.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

export function oracleEnvironment(env, explore) {
  if (explore) {
    const exploring = {
      ...env,
      ORACLE_RUNS_MULTIPLIER:
        env.ORACLE_RUNS_MULTIPLIER ?? String(EXPLORE_RUNS_MULTIPLIER),
    };

    delete exploring.ORACLE_SEED;

    return exploring;
  }

  return { ...env, ORACLE_SEED: env.ORACLE_SEED ?? String(REPOSITORY_SEED) };
}

export function parseRunArguments(argv) {
  const separator = argv.indexOf("--");
  const own = separator === -1 ? argv : argv.slice(0, separator);

  return {
    workspaces: own.filter((argument) => !argument.startsWith("-")),
    explore: own.includes("--explore"),
    unread: own.filter(
      (argument) => argument.startsWith("-") && argument !== "--explore",
    ),
    passthrough: separator === -1 ? [] : argv.slice(separator + 1),
  };
}

export const oracleVitestArguments = (passthrough) => [
  "run",
  "--config",
  ORACLE_CONFIG,
  ...passthrough,
];

export function emptyWorkspaceProblem(workspace) {
  return workspace.oracleFiles.length === 0
    ? `${workspace.dir}: ${ORACLE_CONFIG} is present and ${ORACLE_DIRECTORY} holds no oracle file`
    : null;
}

const RAN_REPORTER = fileURLToPath(
  new URL("lib/ran-reporter.mjs", import.meta.url),
);

const reporterArguments = (passthrough) => [
  ...(passthrough.some((argument) => argument.startsWith("--reporter"))
    ? []
    : ["--reporter=default"]),
  `--reporter=${RAN_REPORTER}`,
];

const lawsRan = (ranFile) =>
  existsSync(ranFile) ? Number(readFileSync(ranFile, "utf-8")) : 0;

function runWorkspace(root, workspace, env, passthrough, ranFile) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        path.join(root, "node_modules/vitest/vitest.mjs"),
        ...oracleVitestArguments([
          ...(ranFile === null ? [] : reporterArguments(passthrough)),
          ...passthrough,
        ]),
      ],
      {
        cwd: path.join(root, workspace.dir),
        env: ranFile === null ? env : { ...env, [RAN_FILE_VARIABLE]: ranFile },
        shell: false,
        stdio: ["ignore", "inherit", "inherit"],
      },
    );

    child.on("close", (code) => resolve(code ?? 1));
  });
}

export async function main(
  argv,
  {
    root = repositoryRoot,
    env: ambient = process.env,
    run = runWorkspace,
  } = {},
) {
  const {
    workspaces: wanted,
    explore,
    unread,
    passthrough,
  } = parseRunArguments(argv);

  if (unread.length > 0) {
    console.error(
      `oracles: cannot read ${unread.join(" ")}; name a workspace before the Vitest arguments: bun run test:oracles <workspace> -- -t <property id>`,
    );

    return 1;
  }

  const all = oracleWorkspaces(root).filter((workspace) => workspace.hasConfig);
  const unknown = wanted.filter((dir) => !all.some((one) => one.dir === dir));

  if (unknown.length > 0) {
    console.error(`oracles: no oracle workspace at ${unknown.join(", ")}`);

    return 1;
  }

  const selected =
    wanted.length > 0 ? all.filter((one) => wanted.includes(one.dir)) : all;

  if (selected.length === 0) {
    console.error("oracles: no oracle workspace found");

    return 1;
  }

  const env = oracleEnvironment(ambient, explore);
  console.log(
    explore
      ? `oracles: exploring with random seeds and ${env.ORACLE_RUNS_MULTIPLIER} times the run budget; each property prints its seed`
      : `oracles: seed ${env.ORACLE_SEED}`,
  );

  const counts =
    passthrough.length > 0
      ? mkdtempSync(path.join(os.tmpdir(), "oracle-ran-"))
      : null;

  let status = 0;
  let ran = 0;

  for (const [index, workspace] of selected.entries()) {
    const problem = emptyWorkspaceProblem(workspace);

    if (problem !== null) {
      console.error(`oracles: FAIL ${problem}`);
      status = 1;
      continue;
    }

    console.log(`oracles: ${workspace.dir}`);
    const ranFile = counts && path.join(counts, String(index));

    const code = await run(root, workspace, env, passthrough, ranFile);

    if (code !== 0) {
      status = 1;
    }

    if (ranFile !== null) {
      ran += lawsRan(ranFile);
    }
  }

  if (counts === null) {
    return status;
  }

  rmSync(counts, { recursive: true, force: true });

  if (status === 0 && ran === 0) {
    console.error(
      "oracles: FAIL no law ran with these arguments, so nothing was checked",
    );

    return 1;
  }

  return status;
}

const isMain = invokedDirectly(import.meta.url);

if (isMain) {
  process.exit(await main(process.argv.slice(2)));
}
