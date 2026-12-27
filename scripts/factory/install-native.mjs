#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

const configMarkers = [
  "# BEGIN Samson native role configuration",
  "# END Samson native role configuration",
];

const policyMarkers = [
  "<!-- BEGIN Samson coordination policy -->",
  "<!-- END Samson coordination policy -->",
];

function escapeRegex(value) {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function ownedBlock(text, markers, label, required = false) {
  const starts = [
    ...text.matchAll(new RegExp(`^${escapeRegex(markers[0])}\\r?$`, "gm")),
  ];

  const ends = [
    ...text.matchAll(new RegExp(`^${escapeRegex(markers[1])}\\r?$`, "gm")),
  ];

  // Also reject marker text that is present but not on a complete marker line.
  const occurrences = markers.map((marker) => text.split(marker).length - 1);

  if (
    starts.length === 0 &&
    ends.length === 0 &&
    occurrences.every((count) => count === 0) &&
    !required
  ) {
    return null;
  }

  if (
    starts.length !== 1 ||
    ends.length !== 1 ||
    occurrences.some((count) => count !== 1) ||
    starts[0].index >= ends[0].index
  ) {
    throw new Error(`Malformed owned markers in ${label}`);
  }

  const start = starts[0].index;
  const end = ends[0].index + ends[0][0].length;

  return { start, end, text: text.slice(start, end) };
}

function mergeBlock(existing, block, markers, label) {
  const owned = ownedBlock(existing, markers, label);

  const outside = owned
    ? existing.slice(0, owned.start) + existing.slice(owned.end)
    : existing;

  if (
    markers === configMarkers &&
    /^\s*(?:\[\[?\s*["']?agents(?:["']?\s*[.\]])|["']?agents["']?\s*[.=])/m.test(
      outside,
    )
  ) {
    throw new Error(
      `Unmanaged agents configuration in ${label}. Reconcile the existing agents configuration with the owned block before installation. Files were left unchanged.`,
    );
  }

  if (owned) {
    return existing.slice(0, owned.start) + block + existing.slice(owned.end);
  }

  return `${existing + (existing && !existing.endsWith("\n") ? "\n" : "") + block}\n`;
}

function treeFiles(directory, prefix = "") {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const relative = path.join(prefix, entry.name);

    if (entry.isDirectory()) {
      return treeFiles(path.join(directory, entry.name), relative);
    }

    if (!entry.isFile()) {
      throw new Error(
        `Source asset must be a regular file: ${path.join(directory, entry.name)}`,
      );
    }

    return [relative];
  });
}

function validateToml(files) {
  const parser = spawnSync(
    "python3",
    [
      "-B",
      "-c",
      `
import base64, json, sys, tomllib
for asset in json.load(sys.stdin):
    try:
        tomllib.loads(base64.b64decode(asset["bytes"]).decode("utf-8"))
    except (tomllib.TOMLDecodeError, UnicodeDecodeError) as error:
        reason = str(error) if isinstance(error, tomllib.TOMLDecodeError) else "Invalid UTF-8 encoding"
        print(json.dumps({"path": asset["path"], "reason": reason}))
        sys.exit(1)
`,
    ],
    {
      input: JSON.stringify(
        files.map(([file, bytes]) => ({
          path: file,
          bytes: bytes.toString("base64"),
        })),
      ),
      encoding: "utf-8",
      shell: false,
    },
  );

  if (parser.status === 0) {
    return;
  }

  if (parser.status === 1 && parser.stdout.trim()) {
    const failure = JSON.parse(parser.stdout);
    throw new Error(
      `Invalid TOML in ${failure.path}: ${failure.reason}. Files were left unchanged.`,
    );
  }

  throw new Error(
    "TOML validation requires Python 3.11 or later with tomllib. Files were left unchanged.",
  );
}

// Resolve the existing portion without creating missing directories.
function canonicalDirectory(directory) {
  let ancestor = path.resolve(directory);
  const suffix = [];

  for (;;) {
    try {
      lstatSync(ancestor);
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw error;
      }

      suffix.unshift(path.basename(ancestor));
      ancestor = path.dirname(ancestor);
      continue;
    }

    let resolved;

    try {
      resolved = realpathSync(ancestor);
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ELOOP") {
        throw error;
      }

      throw new Error(
        `Invalid or dangling destination directory alias: ${ancestor}. Files were left unchanged.`,
        { cause: error },
      );
    }

    if (!statSync(resolved).isDirectory()) {
      throw new Error(
        `Destination parent must be a directory: ${ancestor}. Files were left unchanged.`,
      );
    }

    return path.join(resolved, ...suffix);
  }
}

function rejectDestinationSymlinks(file, root) {
  const relative = path.relative(root, file);

  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(`Destination is outside its installation root: ${file}`);
  }

  const paths = [root];

  for (const segment of relative.split(path.sep)) {
    paths.push(path.join(paths.at(-1), segment));
  }

  for (const destination of paths) {
    try {
      const entry = lstatSync(destination);

      if (entry.isSymbolicLink()) {
        throw new Error(
          `Destination symlink is unsupported: ${destination}. Files were left unchanged.`,
        );
      }

      if (destination !== file && !entry.isDirectory()) {
        throw new Error(
          `Destination parent must be a directory: ${destination}. Files were left unchanged.`,
        );
      }
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw error;
      }
    }
  }
}

function readOptional(file, root) {
  rejectDestinationSymlinks(file, root);

  try {
    return readFileSync(file);
  } catch (error) {
    if (error.code === "ENOENT") {
      return null;
    }

    throw error;
  }
}

function replaceAtomically(file, bytes, root, atomicIO) {
  rejectDestinationSymlinks(file, root);

  const existingMode = (() => {
    try {
      return statSync(file).mode & 0o7777;
    } catch (error) {
      if (error.code === "ENOENT") {
        return null;
      }

      throw error;
    }
  })();

  const directory = path.dirname(file);
  mkdirSync(directory, { recursive: true });

  const staging = mkdtempSync(
    path.join(directory, `.${path.basename(file)}.install-`),
  );

  try {
    const candidate = path.join(staging, "replacement");
    atomicIO.writeFileSync(candidate, bytes);

    if (existingMode !== null) {
      chmodSync(candidate, existingMode);
    }

    rejectDestinationSymlinks(file, root);
    atomicIO.renameSync(candidate, file);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** @type {{ writeFileSync(file: string, bytes: Buffer): void, renameSync(from: string, to: string): void }} */
const nodeIO = { writeFileSync, renameSync };

/** Install owned native configuration, global policy and personal skill; verify is read-only. */
export function installNative({
  sourceRoot = repositoryRoot,
  home = os.homedir(),
  codexHome = process.env.CODEX_HOME,
  verify = false,
  planOnly = false,
  atomicIO = nodeIO,
} = {}) {
  if (verify && planOnly) {
    throw new Error("Choose either verify or planOnly.");
  }

  const configSource = path.join(sourceRoot, ".codex/config.toml");
  const configBytes = readFileSync(configSource);
  const tomlFiles = [[configSource, configBytes]];

  const config = ownedBlock(
    configBytes.toString("utf-8"),
    configMarkers,
    configSource,
    true,
  ).text;

  const policySource = path.join(sourceRoot, ".codex/factory-AGENTS.md");

  const policy = ownedBlock(
    readFileSync(policySource, "utf-8"),
    policyMarkers,
    policySource,
    true,
  ).text;

  const agentsSource = path.join(sourceRoot, ".codex/agents");

  const roleFiles = treeFiles(agentsSource).filter((file) =>
    file.endsWith(".toml"),
  );

  if (!roleFiles.length) {
    throw new Error("Missing native role assets");
  }

  const roles = roleFiles.map((file) => [
    file,
    readFileSync(path.join(agentsSource, file)),
  ]);

  for (const [file, bytes] of roles) {
    tomlFiles.push([path.join(agentsSource, file), bytes]);
  }

  const references = [
    ...config.matchAll(
      /^\s*config_file\s*=\s*("(?:[^"\\]|\\.)*")\s*(?:#.*)?$/gm,
    ),
  ];

  if (!references.length) {
    throw new Error("Missing native config_file references");
  }

  for (const reference of references) {
    const relative = JSON.parse(reference[1]);

    if (
      !relative.startsWith("agents/") ||
      !roleFiles.includes(relative.slice(7))
    ) {
      throw new Error(`Missing or invalid role asset: ${relative}`);
    }
  }

  const skillSource = path.join(sourceRoot, "docs/ai/skills/samson-factory");
  const skillFiles = treeFiles(skillSource);

  for (const required of ["SKILL.md", path.join("references", "protocol.md")]) {
    if (!skillFiles.includes(required)) {
      throw new Error(`Missing skill asset: ${required}`);
    }
  }

  const skill = skillFiles.map((file) => [
    file,
    readFileSync(path.join(skillSource, file)),
  ]);

  const personalHome = canonicalDirectory(home);

  const destinations = [
    ...new Set([
      canonicalDirectory(path.join(personalHome, ".codex")),
      ...(codexHome ? [canonicalDirectory(codexHome)] : []),
    ]),
  ];

  const plan = [];

  for (const destination of destinations) {
    const resolvedConfig = config.replaceAll(
      /^(\s*config_file\s*=\s*)("(?:[^"\\]|\\.)*")/gm,
      (_, prefix, relative) =>
        prefix + JSON.stringify(path.join(destination, JSON.parse(relative))),
    );

    for (const [name, block, markers] of [
      ["config.toml", resolvedConfig, configMarkers],
      ["AGENTS.md", policy, policyMarkers],
    ]) {
      const file = path.join(destination, name);
      const existing = readOptional(file, destination);

      const merged = Buffer.from(
        mergeBlock(existing?.toString("utf-8") ?? "", block, markers, file),
      );

      plan.push([file, merged, existing, destination]);

      if (name === "config.toml") {
        if (existing) {
          tomlFiles.push([file, existing]);
        }

        tomlFiles.push([`${file} (merged)`, merged]);
      }
    }

    for (const [relative, bytes] of roles) {
      const file = path.join(destination, "agents", relative);
      plan.push([file, bytes, readOptional(file, destination), destination]);
    }
  }

  for (const [relative, bytes] of skill) {
    const file = path.join(
      personalHome,
      ".agents/skills/samson-factory",
      relative,
    );

    plan.push([file, bytes, readOptional(file, personalHome), personalHome]);
  }

  // Complete all source and destination validation before the first write.
  for (const entry of plan) {
    rejectDestinationSymlinks(entry[0], entry[3]);
  }

  validateToml(tomlFiles);

  const changed = plan.filter(
    ([, bytes, existing]) => !existing?.equals(bytes),
  );

  if (verify && changed.length) {
    throw new Error(
      `Native installation drift: ${changed.map(([file]) => file).join(", ")}`,
    );
  }

  if (!verify && !planOnly) {
    for (const [file, bytes, , root] of changed) {
      replaceAtomically(file, bytes, root, atomicIO);
    }
  }

  return { destinations, changedFiles: changed.map(([file]) => file) };
}

export function runNativeCli({
  args = /** @type {readonly string[]} */ ([]),
  ...options
} = {}) {
  if (
    args.length > 1 ||
    args.some((arg) => !["--verify-only", "--plan-only"].includes(arg))
  ) {
    throw new Error(
      "Unsupported installer flags; use --verify-only, --plan-only, or no flags.",
    );
  }

  return installNative({
    ...options,
    verify: args[0] === "--verify-only",
    planOnly: args[0] === "--plan-only",
  });
}

if (invokedDirectly(import.meta.url)) {
  try {
    runNativeCli({ args: process.argv.slice(2) });
    console.log(
      process.argv[2] === "--plan-only"
        ? "Native factory installation plan validated; no files were changed."
        : "Native factory instructions verified.",
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
