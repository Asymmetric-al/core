#!/usr/bin/env node

import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";

import {
  ORACLE_CONFIG,
  ORACLE_DIRECTORY,
  oracleWorkspaces,
} from "./lib/oracle-source.mjs";
import { EXPLORE_RUNS_MULTIPLIER, REPOSITORY_SEED } from "./lib/seed.mjs";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

const SHELL = String.raw`( \((?:PowerShell|cmd)\))?`;
const REPLAY = new RegExp(`^Replay${SHELL}: (.+) vitest run (-t .+)$`);
const RERUN = new RegExp(`^Rerun${SHELL}: (-t .+)$`);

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
    passthrough: separator === -1 ? [] : argv.slice(separator + 1),
  };
}

export const oracleVitestArguments = (passthrough) => [
  "run",
  "--config",
  ORACLE_CONFIG,
  ...passthrough,
];

export function coreReplayLine(line, workspaceDir) {
  const plain = stripVTControlCharacters(line).trim();
  const replay = REPLAY.exec(plain);

  if (replay !== null) {
    return `Core replay${replay[1] ?? ""}: ${replay[2]} bun run test:oracles ${workspaceDir} -- ${replay[3]}`;
  }

  const rerun = RERUN.exec(plain);

  return rerun === null
    ? null
    : `Core rerun${rerun[1] ?? ""}: bun run test:oracles ${workspaceDir} -- ${rerun[2]}`;
}

export function emptyWorkspaceProblem(workspace) {
  return workspace.oracleFiles.length === 0
    ? `${workspace.dir}: ${ORACLE_CONFIG} is present and ${ORACLE_DIRECTORY} holds no oracle file`
    : null;
}

function runWorkspace(root, workspace, env, passthrough) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        path.join(root, "node_modules/vitest/vitest.mjs"),
        ...oracleVitestArguments(passthrough),
      ],
      {
        cwd: path.join(root, workspace.dir),
        env,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    const forward = (stream, sink) => {
      let pending = "";
      stream.on("data", (chunk) => {
        pending += chunk.toString();
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";

        for (const line of lines) {
          sink.write(`${line}\n`);
          const core = coreReplayLine(line, workspace.dir);

          if (core !== null) {
            sink.write(`${core}\n`);
          }
        }
      });
      stream.on("end", () => {
        if (pending !== "") {
          sink.write(pending);
        }
      });
    };

    forward(child.stdout, process.stdout);
    forward(child.stderr, process.stderr);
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
  const { workspaces: wanted, explore, passthrough } = parseRunArguments(argv);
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
  let status = 0;

  for (const workspace of selected) {
    const problem = emptyWorkspaceProblem(workspace);

    if (problem !== null) {
      console.error(`oracles: FAIL ${problem}`);
      status = 1;
      continue;
    }

    console.log(`oracles: ${workspace.dir}`);
    const code = await run(root, workspace, env, passthrough);

    if (code !== 0) {
      status = 1;
    }
  }

  return status;
}

const isMain =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  process.exit(await main(process.argv.slice(2)));
}
