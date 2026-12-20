#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const defaultRepoRoot = path.resolve(import.meta.dirname, "../..");

const STABLE_BUN_VERSION = /^\d+\.\d+\.\d+$/;
const ENGINES_NODE_RANGE = /^>=(\d+)\.(\d+)\.(\d+) <(\d+)$/;
const RELEASED_NODE_VERSION = /^v?(\d+)\.(\d+)\.(\d+)$/;

export function readExpectedVersion(root = defaultRepoRoot) {
  const packageJsonPath = path.join(root, "package.json");

  if (!existsSync(packageJsonPath)) {
    throw new Error(`missing root package.json at ${packageJsonPath}`);
  }

  const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf-8"));
  const packageManager = packageJson.packageManager;

  if (!packageManager || typeof packageManager !== "string") {
    throw new Error("package.json is missing packageManager");
  }

  const match = packageManager.match(/^bun@(.+)$/);

  if (!match) {
    throw new Error(
      `packageManager must look like bun@<version>, got: ${packageManager}`,
    );
  }

  const expected = match[1].replace(/^v/i, "");

  if (!STABLE_BUN_VERSION.test(expected)) {
    throw new Error(
      `packageManager must pin a stable bun@x.y.z release, got: ${packageManager}`,
    );
  }

  const bunVersionPath = path.join(root, ".bun-version");

  if (!existsSync(bunVersionPath)) {
    throw new Error("missing .bun-version; it must match packageManager");
  }

  const bunVersionFile = readFileSync(bunVersionPath, "utf-8")
    .trim()
    .replace(/^v/i, "");

  if (bunVersionFile !== expected) {
    throw new Error(
      `.bun-version (${bunVersionFile}) does not match packageManager bun@${expected}`,
    );
  }

  return expected;
}

export function readEnginesNode(root = defaultRepoRoot) {
  const packageJson = JSON.parse(
    readFileSync(path.join(root, "package.json"), "utf-8"),
  );

  const range = packageJson.engines?.node;

  if (typeof range !== "string" || !ENGINES_NODE_RANGE.test(range)) {
    throw new Error(
      `package.json engines.node must look like >=x.y.z <major, got: ${String(range)}`,
    );
  }

  return range;
}

function nodeSatisfiesRange(version, range) {
  const found = RELEASED_NODE_VERSION.exec(version);
  const bounds = ENGINES_NODE_RANGE.exec(range);

  if (!found || !bounds) {
    return false;
  }

  const [major, minor, patch] = found.slice(1).map(Number);

  const [floorMajor, floorMinor, floorPatch, ceiling] = bounds
    .slice(1)
    .map(Number);

  if (major >= ceiling) {
    return false;
  }

  if (major !== floorMajor) {
    return major > floorMajor;
  }

  if (minor !== floorMinor) {
    return minor > floorMinor;
  }

  return patch >= floorPatch;
}

export function runtimeMismatch({ bun, bunPin, node, nodeRange }) {
  if (bun === bunPin && node && nodeSatisfiesRange(node, nodeRange)) {
    return null;
  }

  const foundBun = bun ? `Bun ${bun}` : "no Bun";
  const foundNode = node ? `Node.js ${node.replace(/^v/, "")}` : "no Node.js";

  return `Found ${foundBun} and ${foundNode} on PATH, but this repository requires Bun ${bunPin} (package.json packageManager) and Node.js ${nodeRange} (package.json engines).`;
}

export function isGitHubWorkflowFile(name) {
  return name.endsWith(".yml") || name.endsWith(".yaml");
}

// This verifier runs before bun install during setup, so use Bun's built-in
// YAML parser without importing a package from node_modules.
function parseWorkflowYaml(source) {
  const result = spawnSync(
    "bun",
    [
      "--eval",
      "process.stdout.write(JSON.stringify(Bun.YAML.parse(await Bun.stdin.text())))",
    ],
    { input: source, encoding: "utf-8", stdio: ["pipe", "pipe", "ignore"] },
  );

  if (result.status !== 0) {
    throw new Error("Unable to parse workflow YAML");
  }

  return JSON.parse(result.stdout);
}

function isMapping(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readWorkflowEnv(env, label, expected, errors) {
  if (env === undefined || env === null) {
    return {};
  }

  if (!isMapping(env)) {
    errors.push(`${label} env must be a static mapping`);

    return {};
  }

  if (Object.hasOwn(env, "BUN_VERSION") && env.BUN_VERSION !== expected) {
    errors.push(
      `${label} BUN_VERSION is ${String(env.BUN_VERSION)}, expected ${expected}`,
    );
  }

  return env;
}

export function collectGitHubWorkflowBunPinDrift(root, expected) {
  const workflowDir = path.join(root, ".github", "workflows");

  if (!existsSync(workflowDir)) {
    return [];
  }

  const errors = [];

  const actions = new Map();

  function readAction(name) {
    if (!/^\.\/\.github\/actions\/[\w-]+(?:\/[\w-]+)*$/.test(name)) {
      throw new Error("unexpected local action path");
    }

    if (!actions.has(name)) {
      const directory = path.join(root, name);

      const file = ["action.yml", "action.yaml"].find((item) =>
        existsSync(path.join(directory, item)),
      );

      if (!file) {
        throw new Error("missing action definition");
      }

      const source = parseWorkflowYaml(
        readFileSync(path.join(directory, file), "utf-8"),
      );

      actions.set(name, source.runs);
    }

    return actions.get(name);
  }

  function checkSteps(steps, label, inherited, ancestors) {
    if (!Array.isArray(steps)) {
      errors.push(`${label} steps must be an array`);

      return;
    }

    for (const [index, step] of steps.entries()) {
      const stepLabel = `${label} step ${index + 1}`;

      if (!isMapping(step)) {
        errors.push(`${stepLabel} must be a mapping`);
        continue;
      }

      const stepEnv = readWorkflowEnv(step.env, stepLabel, expected, errors);
      const env = { ...inherited, ...stepEnv };

      if (typeof step.uses !== "string") {
        continue;
      }

      if (step.uses.startsWith("./.github/actions/")) {
        const name = step.uses;
        const where = `${stepLabel} (${name})`;

        if (ancestors.includes(name)) {
          errors.push(`${where} contains an action cycle`);
          continue;
        }

        try {
          const runs = readAction(name);

          if (runs.using === "composite") {
            checkSteps(runs.steps, where, env, [...ancestors, name]);
          }
        } catch (error) {
          errors.push(`${where} could not be read: ${error.message}`);
        }

        continue;
      }

      if (!/^oven-sh\/setup-bun@/i.test(step.uses)) {
        continue;
      }

      const version = step.with?.["bun-version"];

      if (
        typeof version !== "string" ||
        !/^\$\{\{\s*env\.BUN_VERSION\s*\}\}$/.test(version)
      ) {
        errors.push(
          `${stepLabel} must set its own with.bun-version to \${{ env.BUN_VERSION }}`,
        );
      }

      if (!Object.hasOwn(env, "BUN_VERSION")) {
        errors.push(
          `${stepLabel} uses oven-sh/setup-bun but has no BUN_VERSION env pin in scope`,
        );
      }
    }
  }

  for (const fileName of readdirSync(workflowDir).filter(
    isGitHubWorkflowFile,
  )) {
    let workflow;

    try {
      workflow = parseWorkflowYaml(
        readFileSync(path.join(workflowDir, fileName), "utf-8"),
      );
    } catch {
      errors.push(`${fileName} is not valid workflow YAML`);
      continue;
    }

    if (!isMapping(workflow) || !isMapping(workflow.jobs)) {
      errors.push(`${fileName} must define a jobs mapping`);
      continue;
    }

    const workflowEnv = readWorkflowEnv(
      workflow.env,
      fileName,
      expected,
      errors,
    );

    for (const [jobId, job] of Object.entries(workflow.jobs)) {
      const jobLabel = `${fileName} job ${jobId}`;

      if (!isMapping(job)) {
        errors.push(`${jobLabel} must be a mapping`);
        continue;
      }

      const jobEnv = readWorkflowEnv(job.env, jobLabel, expected, errors);

      if (job.steps !== undefined && job.steps !== null) {
        checkSteps(job.steps, jobLabel, { ...workflowEnv, ...jobEnv }, []);
      }
    }
  }

  return errors;
}

function checkRunner(expected) {
  const runner =
    process.versions.bun ??
    /^bun\/(\S+)/.exec(process.env.npm_config_user_agent ?? "")?.[1];

  if (runner && runner !== expected) {
    console.error(
      `error: Bun version mismatch. This command was started with Bun ${runner} but requires Bun ${expected}.`,
    );
    process.exit(1);
  }
}

function readPathVersion(command) {
  const result = spawnSync(command, ["--version"], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "ignore"],
  });

  if (result.status !== 0) {
    return null;
  }

  return result.stdout.trim().replace(/^v/, "") || null;
}

function resolvedBunExecutable() {
  const result = spawnSync("bun", ["--print", "process.execPath"], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "ignore"],
  });

  return result.status === 0 ? result.stdout.trim() : "";
}

export function checkRuntime(root = defaultRepoRoot, selected = null) {
  let bunPin;
  let nodeRange;

  try {
    bunPin = readExpectedVersion(root);
    nodeRange = readEnginesNode(root);
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exit(2);
  }

  checkRunner(bunPin);
  const bun = readPathVersion("bun");
  const node = readPathVersion("node");
  const mismatch = runtimeMismatch({ bun, bunPin, node, nodeRange });

  if (mismatch) {
    console.error(mismatch);
    process.exit(1);
  }

  if (!nodeSatisfiesRange(process.versions.node, nodeRange)) {
    console.error(
      `This command is running with Node.js ${process.versions.node} but requires Node.js ${nodeRange}.`,
    );
    process.exit(1);
  }

  const executable = selected ?? resolvedBunExecutable();

  const selectedVersion = path.isAbsolute(executable)
    ? readPathVersion(executable)
    : null;

  if (selectedVersion !== bunPin) {
    console.error(
      `The Bun setup executable must be Bun ${bunPin}. Found ${selectedVersion ?? "no working binary"}.`,
    );
    process.exit(1);
  }

  console.log(`Runtime OK: Bun ${bun} and Node.js ${node} match package.json.`);

  return executable;
}

export function main(root = defaultRepoRoot, shellVersion = null) {
  let expected;

  try {
    expected = readExpectedVersion(root);
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exit(2);
  }

  checkRunner(expected);
  const installed = readPathVersion("bun");

  if (!installed) {
    console.error("error: bun is not installed or not on PATH.");
    console.error("Install Bun from https://bun.sh/docs/installation");
    process.exit(1);
  }

  const selected =
    shellVersion === null || shellVersion === expected
      ? installed
      : shellVersion;

  if (selected !== expected) {
    console.error("error: Bun version mismatch.");
    console.error(`  expected (package.json packageManager): bun@${expected}`);
    console.error(`  installed (bun --version):              bun@${selected}`);
    console.error(
      `Select Bun ${expected} on PATH before installing dependencies.`,
    );
    process.exit(1);
  }

  const workflowDrift = collectGitHubWorkflowBunPinDrift(root, expected);

  if (workflowDrift.length > 0) {
    console.error(
      "error: GitHub Actions Bun pin does not match packageManager.",
    );

    for (const line of workflowDrift) {
      console.error(`  ${line}`);
    }

    process.exit(2);
  }

  console.log(`Bun version OK: bun@${installed}`);
}

const isDirectRun = invokedDirectly(import.meta.url);

if (isDirectRun) {
  if (process.argv[2] === "--runtime") {
    checkRuntime(defaultRepoRoot, process.argv[3]);
  } else {
    main(
      defaultRepoRoot,
      process.argv[2] === "--shell-version" ? process.argv[3] : null,
    );
  }
}
