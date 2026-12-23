// Inventory of authored TypeScript by actual program membership (TS-3, design L9).
//
// Every tracked tsconfig is either a program listed here or named as a non-program. Membership comes
// from the native compiler (`tsc --listFilesOnly`); include roots come from the classic API's config
// parser. Each tracked `.ts`, `.tsx`, `.mts` or `.cts` file is then classed by the programs it is
// actually in, or by a named reason when it is in none. Run with `--write` to refresh the committed
// inventory and with `--check` to compare it with the tree.
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { z } from "zod";

import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { manualTestsFile, testRunnerProblems } from "./test-runners.mts";

export const root = fileURLToPath(new URL("../../", import.meta.url));

export const inventoryFile = "tooling/quality/program-inventory.json";

const nativeCompiler = path.join(
  root,
  "node_modules/@typescript/native/lib/tsc.js",
);

export type Role =
  | "typecheck"
  | "other-gate"
  | "negative-fixture"
  | "evidence"
  | "lint-context";

export type Program = {
  config: string;
  role: Role;
  gate: string;
  reason: string;
};

export type Class =
  | "compiled"
  | "compiled-elsewhere"
  | "negative-fixture"
  | "evidence"
  | "lint-context"
  | "none";

type NoProgramRule = {
  prefix: string;
  kind: string;
  reason: string;
  outranksLintContext?: true;
};

// Programs that are neither a workspace `typecheck` nor part of `typecheck:programs`.
export const listedPrograms: readonly Program[] = [
  {
    config: "tests/fixtures/capability-registry/tsconfig.json",
    role: "negative-fixture",
    gate: "tests/unit/auth/capabilities/fixtures.test.ts",
    reason:
      "Intentional compile failures; the test asserts the exact native diagnostics.",
  },
  {
    config: "docs/qa/admin-workspaces-hillclimb/fixtures/tsconfig.json",
    role: "evidence",
    gate: "none",
    reason: "Review evidence fixtures under docs/; no gate compiles them.",
  },
  {
    config: "tests/tsconfig.json",
    role: "lint-context",
    gate: "typed lint",
    reason:
      "Common strict editor and typed lint context for central tests. Node, browser and product test programs compile the active suites.",
  },
];

// Tracked tsconfig-named files that are not programs.
export const nonPrograms: readonly { pattern: RegExp; reason: string }[] = [
  {
    pattern:
      /^\.(?:agents|claude|cursor)\/skills\/typescript-expert\/references\/tsconfig-strict\.json$/,
    reason: "Skill reference document",
  },
  {
    pattern: /^tsconfig\.json$/,
    reason:
      "Solution file: it owns no file and refers editors and typed lint to tsconfig.root.json, the program of the root configuration files.",
  },
];

// Why a tracked TypeScript file belongs to no program. First matching prefix wins.
export const noProgramRules: readonly NoProgramRule[] = [
  {
    prefix: "scripts/archon-factory/pack/",
    kind: "factory-release",
    reason:
      "The factory's Archon pack: a changed pack is a new release under its own review (scripts/AGENTS.md, L2), so scripts/tsconfig.json excludes it, Oxlint ignores it and this change does not edit it. Central tests import some of its scripts, which puts those in lint-context programs, but typed lint does not read them, so they are classed here.",
    outranksLintContext: true,
  },
  {
    prefix: ".agents/",
    kind: "managed-copy",
    reason: "Installed and mirrored agent skills.",
  },
  {
    prefix: ".claude/",
    kind: "managed-copy",
    reason: "Installed and mirrored agent skills.",
  },
  {
    prefix: ".cursor/",
    kind: "managed-copy",
    reason: "Installed and mirrored agent skills.",
  },
  {
    prefix: "docs/",
    kind: "evidence",
    reason: "Documentation evidence and source probes, kept as recorded.",
  },
  {
    prefix: "vendor/",
    kind: "vendored",
    reason: "Unpacked third-party distributions.",
  },
];

// Tracked generated sources, with their producer.
export const generatedSources: readonly {
  pattern: RegExp;
  producer: string;
}[] = [
  {
    pattern: /^apps\/[^/]+\/bones\/registry\.ts$/,
    producer: "npx boneyard-js build",
  },
  {
    pattern: /^packages\/database\/types\/currency-foundation\.generated\.ts$/,
    producer: "scripts/generate-currency-foundation-types.mjs",
  },
];

const typeScriptFile = /\.(?:ts|tsx|mts|cts)$/;

export function listProgramInputs(cwd = root) {
  return execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    {
      cwd,
      encoding: "utf-8",
      maxBuffer: 64 * 1024 * 1024,
    },
  )
    .split("\0")
    .filter(Boolean);
}

type ScriptsManifest = {
  scripts: object;
};

function hasScripts(manifest: unknown): manifest is ScriptsManifest {
  return (
    typeof manifest === "object" &&
    manifest !== null &&
    "scripts" in manifest &&
    typeof manifest.scripts === "object" &&
    manifest.scripts !== null
  );
}

/** A manifest's `scripts`, keeping only string values. */
function scriptsOf(manifest: unknown): Record<string, string> {
  if (!hasScripts(manifest)) {
    return {};
  }

  return Object.fromEntries(
    Object.entries(manifest.scripts).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

function manifestScripts(file: string, cwd: string): Record<string, string> {
  const manifest: unknown = JSON.parse(
    readFileSync(path.join(cwd, file), "utf-8"),
  );

  return scriptsOf(manifest);
}

/** The configs a `typecheck:programs` script compiles, in order. */
export function programsScriptConfigs(script: string) {
  const configs = script
    .split(" && ")
    .map(
      (part) =>
        /^node tooling\/quality\/typecheck\.mts -p ([^\s;&|]+)$/.exec(
          part,
        )?.[1],
    );

  if (!script || configs.some((config) => config === undefined)) {
    throw new Error(`Unexpected typecheck:programs script: ${script}`);
  }

  return configs.filter((config) => config !== undefined);
}

const launchedTypecheck = "node ../../tooling/quality/typecheck.mts --noEmit";

export function checkWorkspaceTypecheck(
  file: string,
  script: string,
  nextApp: boolean,
) {
  const expected = nextApp
    ? `next typegen && ${launchedTypecheck}`
    : launchedTypecheck;

  if (script !== expected) {
    throw new Error(
      `${file}: script typecheck must be exactly "${expected}" (${nextApp ? "a workspace with a next.config file generates its route types first" : "a workspace without a next.config file"}), not "${script}", so that bun run typecheck checks the workspace's program and nothing replaces the result`,
    );
  }
}

export function checkListedPrograms(programs: readonly Program[]) {
  const typecheck = programs.filter(({ role }) => role === "typecheck");

  if (typecheck.length) {
    throw new Error(
      typecheck
        .map(
          ({ config }) =>
            `${config}: a listed program cannot have the typecheck role, because no gate runs a listed config; only a workspace typecheck script or typecheck:programs makes a type-check program`,
        )
        .join("\n"),
    );
  }
}

const rootProgramReasons = new Map([
  [
    "tests/tsconfig.application.json",
    "Product tests use Next's environment and application aliases.",
  ],
  [
    "tests/tsconfig.node.json",
    "Script, workflow, and documentation tests run in Node without Next's process environment declarations.",
  ],
  [
    "tests/tsconfig.browser.json",
    "Playwright fixtures and browser tests use their own page globals.",
  ],
  [
    "tests/unit/cms/tsconfig.json",
    "CMS tests use the Payload config and the Admin and Donor aliases they exercise.",
  ],
  [
    "tests/unit/packages/ui/tsconfig.json",
    "Shared UI tests: the UI package's options and @/ (E40).",
  ],
  [
    "tests/unit/apps/missionary/tsconfig.json",
    "Missionary tests: Missionary's options and @/ (E40).",
  ],
  [
    "tests/unit/apps/donor/tsconfig.json",
    "Donor tests: Donor's options and @/ (E40).",
  ],
  [
    "tests/unit/apps/admin/tsconfig.json",
    "Admin tests: Admin's options, @/ and @payload-config (E40, E45).",
  ],
  [
    "tests/unit/packages/api/principal/tsconfig.json",
    "Principal tests compile their own helpers separately from intentional failure probes.",
  ],
  [
    "tests/unit/packages/api/projection/tsconfig.json",
    "Projection tests compile against the API package aliases.",
  ],
  [
    "tests/unit/acceptance/issue-2364/tsconfig.json",
    "Donor acceptance tests outside the Donor partition: Donor's options and @/ (E40).",
  ],
  [
    "tests/fixtures/base-ui-compliance/tsconfig.json",
    "Base UI browser fixture program (R3 C2): compiled here so a gate runs it, and again before its Playwright run (bun run test:e2e:base-ui).",
  ],
]);

/** Every program: workspace typechecks, the root programs, then the listed ones. */
export function discoverPrograms(
  inputs = listProgramInputs(),
  cwd = root,
): Program[] {
  const scripts = manifestScripts("package.json", cwd);
  checkListedPrograms(listedPrograms);

  const nextApps = new Set(
    inputs
      .filter((file) => /\/next\.config\.(?:ts|mts|js|mjs|cjs)$/.test(file))
      .map((file) => path.posix.dirname(file)),
  );

  const workspaces = inputs
    .filter((file) =>
      /^(?:apps|packages|tooling)\/[^/]+\/package\.json$/.test(file),
    )
    .flatMap((file): Program[] => {
      const typecheck = manifestScripts(file, cwd).typecheck;

      if (typecheck === undefined) {
        return [];
      }

      const directory = path.posix.dirname(file);
      checkWorkspaceTypecheck(file, typecheck, nextApps.has(directory));

      return [
        {
          config: `${directory}/tsconfig.json`,
          role: "typecheck",
          gate: `bun run typecheck (${directory})`,
          reason: "Workspace program.",
        },
      ];
    });

  const rootPrograms = programsScriptConfigs(
    scripts["typecheck:programs"] ?? "",
  ).map((config): Program => ({
    config,
    role: "typecheck",
    gate: "bun run typecheck (typecheck:programs)",
    reason:
      rootProgramReasons.get(config) ??
      "Root configuration, scripts or tooling program (L9).",
  }));

  return [...workspaces, ...rootPrograms, ...listedPrograms];
}

/** Fails unless every tracked tsconfig is exactly one program or a named non-program. */
export function checkProgramCoverage(
  programs: readonly Program[],
  trackedConfigs: readonly string[],
) {
  const configs = programs.map((program) => program.config);

  const duplicates = configs.filter(
    (config, index) => configs.indexOf(config) !== index,
  );

  if (duplicates.length) {
    throw new Error(`Programs listed twice: ${duplicates.join(", ")}`);
  }

  const known = new Set(configs);

  const unclassified = trackedConfigs.filter(
    (config) =>
      !known.has(config) &&
      !nonPrograms.some(({ pattern }) => pattern.test(config)),
  );

  if (unclassified.length) {
    throw new Error(
      `Unclassified tsconfig files (add them to listedPrograms or nonPrograms): ${unclassified.join(", ")}`,
    );
  }

  const tracked = new Set(trackedConfigs);
  const missing = configs.filter((config) => !tracked.has(config));

  if (missing.length) {
    throw new Error(`Programs without a tracked config: ${missing.join(", ")}`);
  }
}

function toRepoPath(file: string) {
  const relative = path.relative(root, path.resolve(root, file));

  if (
    !relative ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return null;
  }

  const posix = relative.split(path.sep).join("/");

  return posix.split("/").includes("node_modules") ? null : posix;
}

/** The repository files the native compiler puts in a program. */
export function listMembers(
  config: string,
  inputs: readonly string[] = listProgramInputs(),
): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [nativeCompiler, "-p", config, "--listFilesOnly"],
      { cwd: root, shell: false },
    );

    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf-8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf-8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(
          new Error(
            `tsc --listFilesOnly -p ${config} exited ${code}: ${stdout}${stderr}`,
          ),
        );

        return;
      }

      let lines = `\n${stdout}`;

      for (const file of inputs) {
        if (file.includes("\n")) {
          const absolute = path.resolve(root, file);
          const encoded = absolute.replaceAll("\n", "\0");
          lines = lines.replaceAll(`\n${absolute}\n`, () => `\n${encoded}\n`);
        }
      }

      resolve(
        lines
          .split(/\r?\n/)
          .filter(Boolean)
          .map((file) => toRepoPath(file.replaceAll("\0", "\n")))
          .filter((file): file is string => file !== null),
      );
    });
  });
}

/** The files a config's include and exclude select, by the classic API's parser. */
export function listRoots(config: string): string[] {
  const parsed = ts.getParsedCommandLineOfConfigFile(
    path.join(root, config),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic(diagnostic) {
        throw new Error(
          `${config}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`,
        );
      },
    },
  );

  if (!parsed) {
    throw new Error(`${config}: unreadable config`);
  }

  return parsed.fileNames
    .map(toRepoPath)
    .filter((file): file is string => file !== null);
}

export function readCompilerOptions(config: string): ts.CompilerOptions {
  const parsed = ts.getParsedCommandLineOfConfigFile(
    path.join(root, config),
    {},
    {
      ...ts.sys,
      readDirectory: () => [],
      onUnRecoverableConfigFileDiagnostic(diagnostic) {
        throw new Error(
          `${config}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`,
        );
      },
    },
  );

  if (!parsed) {
    throw new Error(`${config}: unreadable config`);
  }

  return parsed.options;
}

export function typecheckOptionProblems(
  config: string,
  options: Pick<ts.CompilerOptions, "noCheck">,
) {
  return options.noCheck === true
    ? [
        `${config}: noCheck is true, so bun run typecheck reads its files without checking them`,
      ]
    : [];
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>,
) {
  const results: R[] = [];
  let next = 0;

  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      const item = items[index];

      if (item !== undefined) {
        results[index] = await work(item);
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );

  return results;
}

const classOrder: readonly Class[] = [
  "compiled",
  "compiled-elsewhere",
  "negative-fixture",
  "evidence",
  "lint-context",
];

const classOfRole: Record<Role, Class> = {
  typecheck: "compiled",
  "other-gate": "compiled-elsewhere",
  "negative-fixture": "negative-fixture",
  evidence: "evidence",
  "lint-context": "lint-context",
};

/** The strongest class among the programs a file is actually in. */
export function classify(roles: readonly Role[]): Class {
  const classes = new Set(roles.map((role) => classOfRole[role]));

  return classOrder.find((value) => classes.has(value)) ?? "none";
}

export type FileClass = { class: Class; kind: string };

export function classifyFile(file: string, roles: readonly Role[]): FileClass {
  const membership = classify(roles);

  if (membership === "compiled") {
    return { class: membership, kind: "" };
  }

  const rule = noProgramRules.find(({ prefix }) => file.startsWith(prefix));

  if (rule?.outranksLintContext && membership === "lint-context") {
    return { class: "none", kind: rule.kind };
  }

  return { class: membership, kind: rule?.kind ?? "" };
}

export type FileEntry = {
  file: string;
  class: Class;
  roots: string;
  kind: string;
};

export type Scope = {
  path: string;
  members?: string[];
  files: number;
  class: Class;
  roots: string;
  kind: string;
};

function append<T>(map: Map<string, T[]>, key: string, value: T) {
  const list = map.get(key);

  if (list) {
    list.push(value);
  } else {
    map.set(key, [value]);
  }
}

const signature = (entry: FileEntry | Scope) =>
  JSON.stringify([entry.class, entry.roots, entry.kind]);

const isWithin = (directory: string, home: string) =>
  home === "" || directory === home || directory.startsWith(`${home}/`);

/**
 * The scope a directory states: the most common signature among files rooted only in programs at or
 * above the directory, else the most common signature of files rooted in no program. Ties go to the
 * signature text. A directory with neither states nothing and keeps its parent's scope.
 */
function directoryDefault(directory: string, members: readonly FileEntry[]) {
  const counts = new Map<string, { entry: FileEntry; count: number }>();

  for (const entry of members) {
    const key = signature(entry);
    const known = counts.get(key);

    if (known) {
      known.count += 1;
    } else {
      counts.set(key, { entry, count: 1 });
    }
  }

  const best = (candidates: { entry: FileEntry; count: number }[]) =>
    candidates.sort(
      (left, right) =>
        right.count - left.count ||
        signature(left.entry).localeCompare(signature(right.entry)),
    )[0]?.entry;

  const values = [...counts.values()];

  return (
    best(
      values.filter(
        ({ entry }) =>
          entry.roots !== "" &&
          entry.roots
            .split(", ")
            .every((config) =>
              isWithin(
                directory,
                path.posix.dirname(config) === "."
                  ? ""
                  : path.posix.dirname(config),
              ),
            ),
      ),
    ) ?? best(values.filter(({ entry }) => entry.roots === ""))
  );
}

/**
 * Rolls files up by directory. A file is described by the most specific scope that matches it: its
 * own path, else the nearest `dir/**`. A directory states its default (see `directoryDefault`) when
 * it differs from its parent's, and only the files that differ are listed below it. `files` counts
 * the files each scope describes.
 */
export function rollUp(entries: readonly FileEntry[]): Scope[] {
  const scopes: Scope[] = [];

  const visit = (
    directory: string,
    members: readonly FileEntry[],
    inherited: Scope | undefined,
  ) => {
    let current = inherited;
    const head = directoryDefault(directory, members);

    if (head && (!current || signature(current) !== signature(head))) {
      current = {
        path: directory ? `${directory}/**` : "**",
        files: 0,
        class: head.class,
        roots: head.roots,
        kind: head.kind,
      };

      if (head.class !== "compiled") {
        current.members = [];
      }

      scopes.push(current);
    }

    const prefix = directory ? `${directory}/` : "";
    const children = new Map<string, FileEntry[]>();

    for (const entry of members) {
      const rest = entry.file.slice(prefix.length);
      const slash = rest.indexOf("/");

      if (slash !== -1) {
        append(children, prefix + rest.slice(0, slash), entry);
      } else if (current && signature(entry) === signature(current)) {
        current.files += 1;
        current.members?.push(entry.file);
      } else {
        scopes.push({
          path: entry.file,
          files: 1,
          class: entry.class,
          roots: entry.roots,
          kind: entry.kind,
        });
      }
    }

    for (const [child, childMembers] of [...children].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      visit(child, childMembers, current);
    }
  };

  visit(
    "",
    [...entries].sort((a, b) => a.file.localeCompare(b.file)),
    undefined,
  );

  // A default that every file below overrides describes nothing.
  return scopes.filter((scope) => scope.files > 0);
}

async function readTree() {
  const inputs = listProgramInputs();
  const programs = discoverPrograms(inputs);

  const unchecked = programs
    .filter(({ role }) => role === "typecheck")
    .flatMap(({ config }) =>
      typecheckOptionProblems(config, readCompilerOptions(config)),
    );

  if (unchecked.length) {
    throw new Error(
      `${unchecked.join("\n")}\nA type-check program must check its files: remove noCheck from its tsconfig.json and the configs it extends.`,
    );
  }

  checkProgramCoverage(
    programs,
    inputs.filter((file) => /(?:^|\/)tsconfig[^/]*\.json$/.test(file)),
  );

  const tracked = inputs.filter((file) => typeScriptFile.test(file));

  const trackedSet = new Set(tracked);

  const members = (
    await mapLimit(programs, 4, (program) =>
      listMembers(program.config, tracked),
    )
  ).map((files) => files.filter((file) => trackedSet.has(file)));

  const programsOf = new Map<string, Program[]>();

  for (const [index, program] of programs.entries()) {
    for (const file of members[index] ?? []) {
      append(programsOf, file, program);
    }
  }

  return { programs, tracked, trackedSet, members, programsOf };
}

export function classifyTree(
  tracked: readonly string[],
  programsOf: ReadonlyMap<string, readonly Program[]>,
  rootsOf: ReadonlyMap<string, readonly string[]>,
) {
  const unclassified: string[] = [];

  const entries = tracked.map((file): FileEntry => {
    const classed = classifyFile(
      file,
      (programsOf.get(file) ?? []).map((program) => program.role),
    );

    if (classed.class === "none" && classed.kind === "") {
      unclassified.push(file);
    }

    return {
      file,
      class: classed.class,
      roots: [...(rootsOf.get(file) ?? [])].sort().join(", "),
      kind: classed.kind,
    };
  });

  if (unclassified.length) {
    throw new Error(
      `Tracked TypeScript in no program and no named reason: ${unclassified.join(", ")}. Add each file to the include of the program that should type-check it (a product file belongs in its workspace's tsconfig.json), or name why it is in no program with a rule in noProgramRules (scripts/verify/typescript-programs.mts) for review.`,
    );
  }

  return entries;
}

/** Builds the inventory from the tree. */
export async function buildInventory() {
  const { programs, tracked, trackedSet, members, programsOf } =
    await readTree();

  const rootsOf = new Map<string, string[]>();

  const programSummaries = programs.map((program, index) => {
    const authored = members[index] ?? [];

    const roots = listRoots(program.config).filter((file) =>
      trackedSet.has(file),
    );

    for (const file of roots) {
      append(rootsOf, file, program.config);
    }

    const rootSet = new Set(roots);

    return {
      config: program.config,
      role: program.role,
      gate: program.gate,
      trackedMembers: authored.length,
      importedOnly: authored.filter((file) => !rootSet.has(file)).length,
      reason: program.reason,
    };
  });

  const entries = classifyTree(tracked, programsOf, rootsOf);

  const counts = Object.fromEntries(
    [...classOrder, "none"].map((value) => [
      value,
      entries.filter((entry) => entry.class === value).length,
    ]),
  );

  const generated = tracked.flatMap((file) => {
    const source = generatedSources.find(({ pattern }) => pattern.test(file));

    if (!source) {
      return [];
    }

    const entry = entries.find((candidate) => candidate.file === file);

    return [
      {
        file,
        producer: source.producer,
        class: entry?.class ?? "none",
      },
    ];
  });

  return {
    description:
      "Tracked TypeScript by actual program membership (TS-3, design L9). A file is described by the most specific scope matching it: its own path, else the nearest dir/**. `bun run verify:typescript-programs` (`--policy`, required CI) fails unless every file has the class and kind of the scope that describes it, every scope describes a file, every file outside tests/ is compiled or has a kind, and every uncompiled directory lists exactly the paths it describes. A new uncompiled file needs a reviewed record change. The other counts are a dated record that no gate compares: regenerate the whole record with `node scripts/verify/typescript-programs.mts --write`; `--check` compares it with the tree.",
    classes: {
      compiled: "In a program that `bun run typecheck` compiles.",
      "compiled-elsewhere": "In a program another gate compiles.",
      "negative-fixture": "In a program that is meant to fail.",
      evidence: "In a documentation evidence program no gate compiles.",
      "lint-context":
        "Retired factory tests remain in the central typed lint context.",
      none: "In no program, or only in lint-context programs when lint ignores it (the factory pack); `kind` names why.",
    },
    kinds: Object.fromEntries(
      noProgramRules.map(({ kind, reason }) => [kind, reason]),
    ),
    trackedFiles: tracked.length,
    counts,
    programs: programSummaries,
    generated,
    scopes: rollUp(entries),
  };
}

export type ScopeClass = Pick<
  Scope,
  "path" | "class" | "kind" | "files" | "members"
>;

function describingScope(
  file: string,
  scopes: ReadonlyMap<string, ScopeClass>,
) {
  const own = scopes.get(file);

  if (own) {
    return own;
  }

  let directory = path.posix.dirname(file);

  while (directory !== ".") {
    const scope = scopes.get(`${directory}/**`);

    if (scope) {
      return scope;
    }

    directory = path.posix.dirname(directory);
  }

  return scopes.get("**");
}

const label = ({ class: value, kind }: FileClass) =>
  kind ? `${value} (${kind})` : value;

export function programPolicyProblems(
  scopes: readonly ScopeClass[],
  entries: readonly FileEntry[],
) {
  const problems: string[] = [];
  const byPath = new Map<string, ScopeClass>();

  for (const scope of scopes) {
    if (byPath.has(scope.path)) {
      problems.push(`${scope.path}: listed twice`);
    } else {
      byPath.set(scope.path, scope);
    }
  }

  const described = new Map<string, number>();
  const expected = new Map<string, Set<string>>();

  for (const scope of byPath.values()) {
    if (scope.members) {
      expected.set(scope.path, new Set(scope.members));
    }
  }

  for (const entry of entries) {
    const scope = describingScope(entry.file, byPath);

    if (scope) {
      described.set(scope.path, (described.get(scope.path) ?? 0) + 1);

      const members = expected.get(scope.path);

      if (members && !members.delete(entry.file)) {
        problems.push(
          `${entry.file}: unlisted file in uncompiled scope ${scope.path}`,
        );
      }

      if (scope.class !== entry.class || scope.kind !== entry.kind) {
        problems.push(
          `${entry.file}: ${scope.path} says ${label(scope)}, the programs say ${label(entry)}`,
        );
      }
    } else {
      problems.push(`${entry.file}: no scope of ${inventoryFile} describes it`);
    }

    if (
      !entry.file.startsWith("tests/") &&
      entry.class !== "compiled" &&
      entry.kind === ""
    ) {
      problems.push(
        `${entry.file}: outside tests/ it is in no typecheck program (${entry.class}) and no rule names why`,
      );
    }
  }

  for (const scope of byPath.values()) {
    const count = described.get(scope.path) ?? 0;

    for (const file of expected.get(scope.path) ?? []) {
      problems.push(`${file}: no longer in uncompiled scope ${scope.path}`);
    }

    if (count === 0) {
      problems.push(`${scope.path}: describes no tracked TypeScript file`);
    } else if (
      scope.class !== "compiled" &&
      !scope.path.startsWith("tests/") &&
      scope.files !== count
    ) {
      problems.push(
        `${scope.path}: the record counts ${scope.files} ${scope.files === 1 ? "file" : "files"} in this uncompiled scope, the tree has ${count}. Run node scripts/verify/typescript-programs.mts --write and have the reason for each new file, ${label(scope)}, reviewed.`,
      );
    }
  }

  if (!entries.length) {
    problems.push(
      "The program policy read no tracked TypeScript file, so it cannot show that every file is classed.",
    );
  }

  return problems;
}

const recordScopes = z.object({
  scopes: z.array(
    z
      .object({
        path: z.string(),
        members: z.array(z.string()).optional(),
        files: z.number().int().nonnegative(),
        class: z.enum([
          "compiled",
          "compiled-elsewhere",
          "negative-fixture",
          "evidence",
          "lint-context",
          "none",
        ]),
        kind: z.string(),
      })
      .refine((scope) => {
        if (
          scope.class === "compiled" ||
          (!scope.path.endsWith("/**") && scope.path !== "**")
        ) {
          return scope.members === undefined;
        }

        return (
          scope.members !== undefined &&
          scope.members.length === scope.files &&
          new Set(scope.members).size === scope.files
        );
      }, "An uncompiled directory must list each of its files exactly once"),
  ),
});

async function checkPolicy() {
  const { tracked, programsOf } = await readTree();
  const entries = classifyTree(tracked, programsOf, new Map());

  const { scopes } = recordScopes.parse(
    JSON.parse(readFileSync(path.join(root, inventoryFile), "utf-8")),
  );

  const problems = programPolicyProblems(scopes, entries);

  const unrun = testRunnerProblems(
    listProgramInputs().filter(
      (file) => !noProgramRules.some(({ prefix }) => file.startsWith(prefix)),
    ),
    (file) => readFileSync(path.join(root, file), "utf-8"),
  );

  if (unrun.length) {
    console.error(unrun.join("\n"));
  }

  if (problems.length) {
    console.error(
      [
        ...problems,
        `Each line names a file whose programs disagree with ${inventoryFile}, a scope the tree no longer has, or an uncompiled scope whose membership changed. A product file belongs in its workspace's program: fix the tsconfig or the import. When the new class is intended, run node scripts/verify/typescript-programs.mts --write and review the record's diff; a file outside tests/ that no typecheck program compiles needs a rule in noProgramRules that names why.`,
      ].join("\n"),
    );

    return 1;
  }

  if (unrun.length) {
    return 1;
  }

  console.log(
    `${inventoryFile}: each of ${entries.length} tracked TypeScript files has the class and kind its scope names, and each outside tests/ is compiled or named`,
  );
  console.log(`Each test file runs in CI or is in ${manualTestsFile}`);

  return 0;
}

export function serialize(inventory: unknown) {
  return `${JSON.stringify(inventory, null, 2)}\n`;
}

async function main(argv: readonly string[]) {
  const mode = argv[0];

  if (argv.length === 1 && mode === "--policy") {
    return await checkPolicy();
  }

  if (argv.length !== 1 || (mode !== "--write" && mode !== "--check")) {
    throw new Error(
      "Run: node scripts/verify/typescript-programs.mts --write | --check | --policy",
    );
  }

  const text = serialize(await buildInventory());
  const target = path.join(root, inventoryFile);

  if (mode === "--write") {
    writeFileSync(target, text);
    console.log(`Wrote ${inventoryFile}`);

    return 0;
  }

  if (readFileSync(target, "utf-8").replaceAll("\r\n", "\n") === text) {
    console.log(`${inventoryFile} matches the tree`);

    return 0;
  }

  console.error(
    `${inventoryFile} is stale: run node scripts/verify/typescript-programs.mts --write`,
  );

  return 1;
}

if (invokedDirectly(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
