import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { uiWorkspaces } from "./design-system.mjs";
import { assertNoImplicitSuppressions } from "../../scripts/lib/eslint-policy.mjs";
import { invokedDirectly } from "../../scripts/lib/invoked-directly.mjs";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(import.meta.url);

const eslintCli = path.join(
  path.dirname(require.resolve("eslint/package.json")),
  "bin/eslint.js",
);

// A small schema/ownership guard around ESLint's native data, not a second
// suppression engine. Only this integration's six rules may accrue legacy debt.
export function validateSuppressions(entries) {
  const allowed = new Set(
    [
      "no-restyle",
      "no-raw-colors",
      "no-arbitrary-values",
      "no-inline-styles",
      "no-unknown-classes",
      "require-static-classes",
    ].map((name) => `shadcn/${name}`),
  );

  if (!entries || typeof entries !== "object" || Array.isArray(entries)) {
    throw new Error("Invalid native ESLint suppression file.");
  }

  for (const [file, rules] of Object.entries(entries)) {
    if (
      file.includes("\\") ||
      file.split("/").includes("..") ||
      !uiWorkspaces.some((scope) => file.startsWith(`${scope}/`))
    ) {
      throw new Error(`Suppression path is outside first-party UI: ${file}`);
    }

    if (!rules || typeof rules !== "object" || Array.isArray(rules)) {
      throw new Error(`Invalid suppressions for ${file}`);
    }

    for (const [rule, entry] of Object.entries(rules)) {
      if (
        !allowed.has(rule) ||
        !entry ||
        Object.keys(entry).length !== 1 ||
        !Number.isSafeInteger(entry.count) ||
        entry.count <= 0
      ) {
        throw new Error(`Invalid or unrelated suppression ${file}: ${rule}`);
      }
    }
  }
}

// Native ESLint owns findings, formatting, fixes, and count-based suppressions.
// This adapter only fixes cwd semantics and rejects degraded discovery/cache.
export function lintInvocation({ args, cwd, rootDir = repositoryRoot }) {
  const resolvedCwd = path.resolve(cwd);
  const resolvedRootDir = path.resolve(rootDir);

  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      raw: { type: "boolean" },
      "prune-suppressions": { type: "boolean" },
      fix: { type: "boolean" },
      "fix-dry-run": { type: "boolean" },
      format: { type: "string", short: "f" },
      "output-file": { type: "string", short: "o" },
      "no-inline-config": { type: "boolean" },
      "no-color": { type: "boolean" },
      stats: { type: "boolean" },
    },
  });

  if (
    values.format !== undefined &&
    !["stylish", "json", "json-with-metadata", "html"].includes(values.format)
  ) {
    throw new Error(`Unsupported ESLint formatter: ${values.format}`);
  }

  if (values.raw && values["prune-suppressions"]) {
    throw new Error("--raw and --prune-suppressions are separate operations.");
  }

  const workspace = uiWorkspaces.find(
    (scope) => path.resolve(resolvedRootDir, scope) === resolvedCwd,
  );

  if (resolvedCwd !== resolvedRootDir && !workspace) {
    throw new Error(
      "Run from the repository root or a supported UI workspace.",
    );
  }

  const defaultTargets = workspace ? ["."] : uiWorkspaces;
  const targets = positionals.length ? positionals : defaultTargets;

  const paths = targets.map((target) => path.resolve(resolvedCwd, target));

  if (
    workspace &&
    paths.some(
      (target) =>
        target !== resolvedCwd && !target.startsWith(resolvedCwd + path.sep),
    )
  ) {
    throw new Error(
      "Use the repository-root lint:ui command for cross-workspace paths.",
    );
  }

  const selected = new Set();

  for (const target of paths) {
    const scope = uiWorkspaces.find((candidate) => {
      const directory = path.resolve(resolvedRootDir, candidate);

      return target === directory || target.startsWith(directory + path.sep);
    });

    if (!scope) {
      throw new Error(`Requested path is outside the UI workspaces: ${target}`);
    }

    selected.add(scope);
  }

  const workspaces = uiWorkspaces.filter((scope) => selected.has(scope));

  const configFile = path.join(
    resolvedRootDir,
    "tooling/quality/eslint-ui.config.mjs",
  );

  const cliArgs = [
    "--no-config-lookup",
    "--config",
    configFile,
    "--exit-on-fatal-error",
    "--max-warnings",
    "0",
    "--suppressions-location",
    path.join(resolvedRootDir, "tooling/eslint-config/suppressions.json"),
  ];

  for (const [option, value] of Object.entries(values)) {
    if (option === "raw" || value === false) {
      continue;
    }

    cliArgs.push(`--${option}`);

    if (typeof value === "string") {
      cliArgs.push(
        option === "output-file" ? path.resolve(resolvedCwd, value) : value,
      );
    }
  }

  return {
    cwd: resolvedRootDir,
    args: [...cliArgs, ...paths],
    workspaces,
    workspace,
    configFile,
    raw: values.raw === true,
  };
}

export function runCheckedProcess(script, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd,
      stdio: ["inherit", "inherit", "pipe"],
      shell: false,
    });

    let operationalWarning = false;
    let tail = "";
    child.stderr.on("data", (chunk) => {
      process.stderr.write(chunk);
      const text = tail + chunk.toString();
      operationalWarning ||= text.includes("[@shadcn/lint]");
      tail = text.slice(-32);
    });
    child.on("error", reject);
    child.on("close", (status) => {
      if (operationalWarning) {
        console.error(
          "Core design-system analysis emitted an upstream operational warning. Resolve the discovery/configuration problem above; a fallback result is not accepted.",
        );
      }

      resolve(operationalWarning ? 2 : (status ?? 2));
    });
  });
}

export async function runLint({
  args = process.argv.slice(2),
  cwd = process.cwd(),
  rootDir = repositoryRoot,
} = {}) {
  const invocation = lintInvocation({ args, cwd, rootDir });
  assertNoImplicitSuppressions(rootDir, cwd);
  validateSuppressions(
    JSON.parse(
      await readFile(
        path.join(rootDir, "tooling/eslint-config/suppressions.json"),
        "utf-8",
      ),
    ),
  );

  if (invocation.workspaces.length) {
    const healthStatus = await runCheckedProcess(
      fileURLToPath(new URL("health.mjs", import.meta.url)),
      [
        "--root",
        rootDir,
        "--config-file",
        invocation.configFile,
        ...invocation.workspaces.flatMap((workspace) => [
          "--workspace",
          workspace,
        ]),
      ],
      invocation.cwd,
    );

    if (healthStatus !== 0) {
      return healthStatus;
    }
  }

  let temporary;

  try {
    if (invocation.raw) {
      temporary = await mkdtemp(path.join(os.tmpdir(), "core-lint-raw-"));
      const empty = path.join(temporary, "suppressions.json");
      await writeFile(empty, "{}\n");
      invocation.args[invocation.args.indexOf("--suppressions-location") + 1] =
        empty;
    }

    return await runCheckedProcess(eslintCli, invocation.args, invocation.cwd);
  } finally {
    if (temporary) {
      await rm(temporary, { recursive: true, force: true });
    }
  }
}

if (invokedDirectly(import.meta.url)) {
  try {
    process.exitCode = await runLint();
  } catch (error) {
    console.error(`Core design-system lint setup failed: ${error.message}`);
    process.exitCode = 2;
  }
}
