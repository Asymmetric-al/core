#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const defaultRepoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

const scriptPath = fileURLToPath(import.meta.url);
const STABLE_BUN_VERSION = /^\d+\.\d+\.\d+$/;
const ENGINES_NODE_RANGE = /^>=(\d+)\.(\d+)\.(\d+) <(\d+)$/;
const RELEASED_NODE_VERSION = /^v?(\d+)\.(\d+)\.(\d+)$/;

function resolveExistingPath(filePath) {
  try {
    return realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

function candidateBunPaths() {
  const candidates = process.env.BUN_BINARY ? [process.env.BUN_BINARY] : [];
  candidates.push("bun");

  const executableNames =
    process.platform === "win32" ? ["bun.exe", "bun.cmd", "bun"] : ["bun"];

  const candidateDirs = [
    process.env.BUN_INSTALL ? path.join(process.env.BUN_INSTALL, "bin") : null,
    path.join(homedir(), ".bun", "bin"),
    ...(process.env.PATH ?? "").split(path.delimiter),
  ].filter(Boolean);

  for (const dir of candidateDirs) {
    for (const executableName of executableNames) {
      candidates.push(path.join(dir, executableName));
    }
  }

  return [...new Set(candidates)];
}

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
  for (const candidate of candidateBunPaths()) {
    const useShell = process.platform === "win32" && candidate.endsWith(".cmd");

    const expression =
      "process.stdout.write(JSON.stringify(Bun.YAML.parse(await Bun.stdin.text())))";

    const result = spawnSync(
      candidate,
      ["--eval", useShell ? `"${expression}"` : expression],
      {
        input: source,
        encoding: "utf-8",
        shell: useShell,
        stdio: ["pipe", "pipe", "ignore"],
      },
    );

    if (result.error) {
      continue;
    }

    if (result.status !== 0) {
      continue;
    }

    return JSON.parse(result.stdout);
  }

  throw new Error("Unable to parse workflow YAML");
}

function isMapping(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readWorkflowEnv(env, label, expected, errors) {
  if (env == null) {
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

      if (job.steps == null) {
        continue;
      }

      if (!Array.isArray(job.steps)) {
        errors.push(`${jobLabel} steps must be an array`);
        continue;
      }

      for (const [index, step] of job.steps.entries()) {
        const stepLabel = `${jobLabel} step ${index + 1}`;

        if (!isMapping(step)) {
          errors.push(`${stepLabel} must be a mapping`);
          continue;
        }

        const stepEnv = readWorkflowEnv(step.env, stepLabel, expected, errors);

        if (
          typeof step.uses !== "string" ||
          !/^oven-sh\/setup-bun@/i.test(step.uses)
        ) {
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

        const effectiveEnv = { ...workflowEnv, ...jobEnv, ...stepEnv };

        if (!Object.hasOwn(effectiveEnv, "BUN_VERSION")) {
          errors.push(
            `${stepLabel} uses oven-sh/setup-bun but has no BUN_VERSION env pin in scope`,
          );
        }
      }
    }
  }

  return errors;
}

function readInstalledVersion() {
  for (const candidate of candidateBunPaths()) {
    const result = spawnSync(candidate, ["--version"], {
      encoding: "utf-8",
      shell: process.platform === "win32" && candidate.endsWith(".cmd"),
      stdio: ["ignore", "pipe", "ignore"],
    });

    if (result.status === 0) {
      return result.stdout.trim().replace(/^v/, "");
    }
  }

  return null;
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

export function checkRuntime(root = defaultRepoRoot) {
  let bunPin;
  let nodeRange;

  try {
    bunPin = readExpectedVersion(root);
    nodeRange = readEnginesNode(root);
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exit(2);
  }

  const bun = readPathVersion("bun");
  const node = readPathVersion("node");
  const mismatch = runtimeMismatch({ bun, bunPin, node, nodeRange });

  if (mismatch) {
    console.error(mismatch);
    process.exit(1);
  }

  console.log(`Runtime OK: Bun ${bun} and Node.js ${node} match package.json.`);
}

export function main(root = defaultRepoRoot) {
  let expected;

  try {
    expected = readExpectedVersion(root);
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exit(2);
  }

  const installed = readInstalledVersion();

  if (!installed) {
    console.error("error: bun is not installed or not on PATH.");
    console.error("Install Bun from https://bun.sh/docs/installation");
    process.exit(1);
  }

  if (installed !== expected) {
    console.error("error: Bun version mismatch.");
    console.error(`  expected (package.json packageManager): bun@${expected}`);
    console.error(`  installed (bun --version):              bun@${installed}`);
    console.error("");
    console.error("Upgrade Bun to match the repo pin, for example:");
    console.error("  curl -fsSL https://bun.sh/install | bash");
    console.error("  # or: bun upgrade");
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

const isDirectRun =
  Boolean(process.argv[1]) &&
  resolveExistingPath(process.argv[1]) === resolveExistingPath(scriptPath);

if (isDirectRun) {
  if (process.argv.slice(2).includes("--runtime")) {
    checkRuntime();
  } else {
    main();
  }
}
