import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  assertNoImplicitSuppressions,
  usesQuery,
} from "../../scripts/lib/eslint-policy.mjs";
import { invokedDirectly } from "../../scripts/lib/invoked-directly.mjs";

const root = path.resolve(import.meta.dirname, "../..");

function lintStatus(code) {
  return code === 0 || code === 1 ? code : 2;
}

async function runAll() {
  const scripts = ["lint:residual", "lint:query", "lint:ui"];

  const statuses = await Promise.all(
    scripts.map(async (script) => {
      const child = spawn("bun", ["run", script], { stdio: "inherit" });
      const [code] = await once(child, "close");

      return lintStatus(code);
    }),
  );

  return Math.max(...statuses);
}

function runNode(args, stdio = "inherit") {
  const result = spawnSync(process.execPath, args, { stdio, shell: false });

  if (result.error) {
    throw result.error;
  }

  return lintStatus(result.status);
}

function runQueryWorkspaces() {
  const args = [
    path.join(root, "node_modules/turbo/bin/turbo"),
    "run",
    "lint:query",
    "--concurrency=1",
    "--continue=always",
  ];

  const status = runNode(args);

  if (status === 1 && runNode([...args, "--dry=json"], "ignore") !== 0) {
    return 2;
  }

  return status;
}

function checkedFile(file) {
  const target = path.resolve(root, file);

  if (
    !file.startsWith("./") ||
    !/\.(?:[cm]?[jt]s|[jt]sx)$/u.test(file) ||
    !target.startsWith(root + path.sep) ||
    realpathSync(target) !== target ||
    !statSync(target).isFile()
  ) {
    throw new Error(`Expected a changed source file in this checkout: ${file}`);
  }

  return target;
}

function runBridge([mode, ...args]) {
  const cwd = process.cwd();
  assertNoImplicitSuppressions(root, cwd);

  if (mode !== "residual-files" && args.length > 0) {
    throw new Error(`Refused unexpected ESLint argument: ${args[0]}`);
  }

  if (mode === "query") {
    if (
      !/^(?:apps|packages)\/[^/]+$/u.test(
        path.relative(root, cwd).replaceAll("\\", "/"),
      ) ||
      !usesQuery(
        JSON.parse(readFileSync(path.join(cwd, "package.json"), "utf-8")),
      )
    ) {
      throw new Error("Run the Query bridge from a Query workspace.");
    }
  } else if (cwd !== root) {
    throw new Error("Run this bridge from the repository root.");
  } else if (mode === "all") {
    return runAll();
  } else if (mode === "query-all") {
    return runQueryWorkspaces();
  } else if (
    mode !== "residual" &&
    (mode !== "residual-files" || args.length === 0)
  ) {
    throw new Error("Expected a lint bridge and its required targets.");
  }

  const query = mode === "query";

  const targets =
    mode === "residual-files"
      ? ["--no-warn-ignored", ...args.map(checkedFile)]
      : [query ? "**/*.{ts,tsx}" : "."];

  const config = query
    ? "eslint-query.config.mjs"
    : "eslint-residual.config.mjs";

  const temporary = mkdtempSync(path.join(tmpdir(), "core-eslint-"));

  try {
    const empty = path.join(temporary, "suppressions.json");
    writeFileSync(empty, "{}\n");

    return runNode([
      path.join(root, "node_modules/eslint/bin/eslint.js"),
      "--no-config-lookup",
      "--config",
      path.join(import.meta.dirname, config),
      "--suppressions-location",
      empty,
      "--no-inline-config",
      "--exit-on-fatal-error",
      "--max-warnings",
      "0",
      ...targets,
    ]);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (invokedDirectly(import.meta.url)) {
  try {
    process.exitCode = await runBridge(process.argv.slice(2));
  } catch (error) {
    console.error(`ESLint bridge setup failed: ${error.message}`);
    process.exitCode = 2;
  }
}
