import childProcess, { spawnSync } from "node:child_process";
import fs, {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  compilerShim,
  resolveCompilerCommand,
  resolveLintBackend,
} from "../../tooling/quality/compiler-identity.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const nativeVersion = "7.1.2";
const upstreamCommit = "715a8bf8d11b6ffac48be74167ea8caefa09e7a7";

const launcher = "tooling/quality/typecheck.mts";

const namedCompiler = /\b(?:_?tsc|tsgo|tsrs)\b/i;

const bypass =
  /--?(?:fast|noCheck|listFilesOnly|showConfig|dry|version|help|v|h)\b/i;

const noInputs = 18_003;

const generatedRouteTypes = ".next/types/**/*.ts";

const generatedRouteFiles = [
  ".next/types/routes.d.ts",
  ".next/types/validator.ts",
  ".next/types/cache-life.d.ts",
  ".next/types/root-params.d.ts",
];

const nextConfigs = ["ts", "mts", "js", "mjs", "cjs"].map(
  (extension) => `next.config.${extension}`,
);

export function validateCompilerToolchain(snapshot) {
  const { api, native, parser, tsrsTypescript, workspaces } = snapshot;

  if (tsrsTypescript !== nativeVersion) {
    throw new Error(
      `TSRS must port the pinned TypeScript ${nativeVersion} compiler, not ${tsrsTypescript}`,
    );
  }

  if (
    api.declared !== "6.0.3" ||
    api.installed !== api.declared ||
    !api.hasCompilerApi ||
    !api.hasEditorSdk
  ) {
    throw new Error(
      "Root tooling requires the pinned full TypeScript 6 JavaScript API and editor SDK",
    );
  }

  if (
    native.alias !== `npm:typescript@${nativeVersion}` ||
    native.installed !== nativeVersion ||
    !native.rootCommandMatches
  ) {
    throw new Error(
      "Root tsc must resolve to the pinned TypeScript 7 native compiler alias",
    );
  }

  if (parser.apiPath !== api.apiPath || parser.version !== api.installed) {
    throw new Error(
      "typescript-eslint must resolve the supported root TypeScript 6 API",
    );
  }

  if (!workspaces.length) {
    throw new Error("No product compiler workspaces found");
  }

  for (const workspace of workspaces) {
    if (
      workspace.declared !== nativeVersion ||
      workspace.installed !== nativeVersion
    ) {
      throw new Error(
        `${workspace.path} must use the pinned TypeScript 7 product compiler`,
      );
    }
  }

  return snapshot;
}

export function resolveRootCompilerCommand(root, platform = process.platform) {
  return resolveCompilerCommand(root, "tsc", platform);
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf-8"));

function checkCompilerEnvironment() {
  for (const [name, value] of Object.entries(process.env)) {
    if (
      /^(?:TSRS_|OXLINT_TSGOLINT_)/i.test(name) &&
      !(name.toUpperCase() === "TSRS_FAST" && value === "0")
    ) {
      throw new Error(`Unexpected compiler override: ${name}`);
    }
  }
}

function checkOutput(command, args, expected, help = false) {
  const result = spawnSync(command, args, {
    encoding: "utf-8",
    env: { ...process.env, TSRS_FAST: "0" },
    shell: false,
    timeout: 30_000,
    windowsHide: true,
  });

  const label = [command, ...args].join(" ");

  if (result.error || result.status !== 0) {
    throw new Error(
      `${label} failed: ${result.error?.message ?? result.signal ?? `exit ${result.status}`}`,
    );
  }

  const output = help ? result.stderr : result.stdout;
  const unexpected = help ? result.stdout : result.stderr;

  if (
    unexpected ||
    (help ? !output.startsWith(expected) : output.trim() !== expected)
  ) {
    throw new Error(`${label} expected "${expected}"`);
  }
}

function verifyTsrsPort(name, manifest) {
  if (
    manifest.tsrs?.typescriptVersion !== nativeVersion ||
    manifest.tsrs?.typescriptCommit !== upstreamCommit
  ) {
    throw new Error(
      `${name} must port TypeScript ${nativeVersion} at ${upstreamCommit}`,
    );
  }
}

function platformBinary(manifestPath, name, relative) {
  const owner = readJson(manifestPath);
  let file;

  try {
    file = createRequire(manifestPath).resolve(`${name}/package.json`);
  } catch (error) {
    throw new Error(
      `${manifestPath}: missing ${name} platform binary package`,
      { cause: error },
    );
  }

  const platform = readJson(file);

  if (
    owner.optionalDependencies?.[name] !== owner.version ||
    platform.name !== name ||
    platform.version !== owner.version
  ) {
    throw new Error(
      `${manifestPath}: expected ${name} platform binary at version ${owner.version}`,
    );
  }

  if (owner.name === "tsrs") {
    verifyTsrsPort(name, platform);
  } else if (platform.gitHead !== upstreamCommit) {
    throw new Error(`${name} must come from TypeScript@${upstreamCommit}`);
  }

  const binary = path.join(
    path.dirname(file),
    process.platform === "win32" ? `${relative}.exe` : relative,
  );

  if (
    !statSync(binary, { throwIfNoEntry: false })?.isFile() ||
    realpathSync(binary) !== binary
  ) {
    throw new Error(`${name} must provide its platform binary at ${binary}`);
  }

  return binary;
}

function verifyTsrsExecutables(root, installed) {
  const backend = resolveLintBackend(root);
  const file = realpathSync(path.join(root, "node_modules/tsrs/package.json"));
  const manifest = readJson(file);
  verifyTsrsPort("TSRS", manifest);
  const cli = path.join(path.dirname(file), "bin/tsrs");

  if (
    manifest.bin?.tsrs !== "./bin/tsrs" ||
    resolveCompilerCommand(root, "tsrs") !== cli
  ) {
    throw new Error(`tsrs must resolve to ${cli}`);
  }

  const { getPlatformPackageName } = createRequire(file)("./lib/platform.js");
  const name = getPlatformPackageName({ fs, childProcess });
  const binary = platformBinary(file, name, "tsrs");
  const expected = `Version ${nativeVersion} (tsrs ${installed}, microsoft/TypeScript@${upstreamCommit.slice(0, 12)})`;
  checkOutput(binary, ["--version"], expected);
  checkOutput(compilerShim(root, "tsrs"), ["--version"], expected);
  checkOutput(
    process.execPath,
    [path.join(root, launcher), "--version"],
    expected,
  );
  checkOutput(backend, ["--help"], "Usage: tsrs-lint headless", true);
}

export function verifyLintBackends(root, workspacePaths) {
  checkCompilerEnvironment();

  const declared = readJson(path.join(root, "package.json")).devDependencies
    ?.tsrs;

  const installed = readJson(
    path.join(root, "node_modules/tsrs/package.json"),
  ).version;

  if (
    !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(declared) ||
    declared !== installed
  ) {
    throw new Error(
      `Expected an exact root tsrs pin matching the installation: declared ${declared}, installed ${installed}`,
    );
  }

  const alternate = "oxlint-tsgolint";

  for (const file of ["package.json", ...workspacePaths]) {
    const manifest = readJson(path.join(root, file));

    for (const field of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ]) {
      for (const [name, value] of Object.entries(manifest[field] ?? {})) {
        if (
          name === alternate ||
          name.startsWith(`@${alternate}/`) ||
          /^npm:(?:oxlint-tsgolint(?:@|$)|@oxlint-tsgolint\/)/.test(value)
        ) {
          throw new Error(
            `${file}: alternate backend ${alternate} must not be declared`,
          );
        }
      }
    }

    const modules = path.join(root, path.dirname(file), "node_modules");

    if (
      [alternate, `@${alternate}`].some((name) =>
        existsSync(path.join(modules, name)),
      )
    ) {
      throw new Error(`${alternate} must not be installed in ${modules}`);
    }
  }

  if (
    globSync(
      [
        "node_modules/.bun/oxlint-tsgolint@*/node_modules/oxlint-tsgolint",
        "node_modules/.bun/@oxlint-tsgolint+*/node_modules/@oxlint-tsgolint",
      ],
      { cwd: root },
    ).length
  ) {
    throw new Error(
      `${alternate} must not be installed in the isolated Bun store`,
    );
  }

  verifyTsrsExecutables(root, installed);

  return installed;
}

const build = "node scripts/verify/ci-build.mjs";
const baseUi = "tests/fixtures/base-ui-compliance/tsconfig.json";

function rootCommands(root) {
  const commands = new Map([
    ["build", build],
    ["build:strict", `${build} --strict`],
    ["typecheck", "turbo run typecheck"],
    [
      "test:e2e:base-ui",
      `node ${launcher} -p ${baseUi} && node node_modules/@playwright/test/cli.js test --config tests/fixtures/base-ui-compliance/playwright.config.ts`,
    ],
    [
      "verify:typescript-toolchain",
      "node scripts/verify/typescript-toolchain.mjs",
    ],
    [
      "verify:workspace-contract",
      "node scripts/verify-workspace-contract.mjs && node scripts/verify/typescript-toolchain.mjs && bun run verify:pdf-package-provenance",
    ],
  ]);

  for (const app of ["admin", "donor", "missionary", "factory-console"]) {
    const workspace = app === "missionary" ? "missionary-app" : app;
    commands.set(`build:${app}`, `${build} --app ${app}`);
    commands.set(`build:${app}:strict`, `${build} --app ${app} --strict`);
    commands.set(
      `typecheck:${app}`,
      `turbo run typecheck --filter=@asym/${workspace}`,
    );
  }

  const inventory = readJson(
    path.join(root, "tooling/quality/program-inventory.json"),
  );

  const projects = inventory.programs
    .filter(
      ({ role, gate }) =>
        role === "typecheck" &&
        gate === "bun run typecheck (typecheck:programs)",
    )
    .map(({ config }) => config);

  const required = [
    "tsconfig.root.json",
    "scripts/tsconfig.json",
    "tooling/tsconfig.json",
    baseUi,
  ];

  if (
    required.some((config, index) => projects[index] !== config) ||
    new Set(projects).size !== projects.length ||
    projects
      .slice(required.length)
      .some(
        (project) =>
          !/^tests\/(?:[\w-]+\/)*tsconfig(?:\.[\w-]+)?\.json$/.test(project),
      )
  ) {
    throw new Error(
      "Unexpected typecheck:programs project list in tooling/quality/program-inventory.json",
    );
  }

  commands.set(
    "typecheck:programs",
    projects.map((config) => `node ${launcher} -p ${config}`).join(" && "),
  );

  return commands;
}

function workspaceCommands(root, file, manifest) {
  const commands = new Map();

  if (
    !manifest.devDependencies?.typescript &&
    !manifest.dependencies?.typescript &&
    !manifest.scripts?.typecheck
  ) {
    return commands;
  }

  const folder = path.posix.dirname(file);
  const check = `node ${path.posix.relative(folder, launcher)} --noEmit`;

  const next = nextConfigs.some((config) =>
    existsSync(path.join(root, folder, config)),
  );

  commands.set("typecheck", next ? `next typegen && ${check}` : check);

  if (folder === "packages/eve-runtime") {
    commands.set("build", "node scripts/build.mjs");

    for (const mode of ["artifacts", "full", "service"]) {
      commands.set(`build:${mode}`, `node scripts/build.mjs --${mode}`);
    }
  } else if (folder === "apps/admin") {
    commands.set(
      "build",
      "node ../../scripts/cms/check-payload-database-config.mjs && next build",
    );
  } else if (folder === "apps/factory-console") {
    commands.set("build", "next build --webpack");
  } else {
    commands.set("build", next ? "next build" : check);
  }

  return commands;
}

export function verifyTypecheckScripts(root, workspacePaths) {
  let launched = 0;

  for (const relative of ["package.json", ...workspacePaths]) {
    const file = relative.replaceAll("\\", "/");
    const manifest = readJson(path.join(root, file));
    const scripts = manifest.scripts ?? {};

    const commands =
      file === "package.json"
        ? rootCommands(root)
        : workspaceCommands(root, file, manifest);

    for (const [name, script] of Object.entries(scripts)) {
      if (typeof script !== "string") {
        throw new TypeError(`${file}: script ${name} must be a command`);
      }

      if (namedCompiler.test(script)) {
        throw new Error(
          `${file}: script ${name} names a TypeScript compiler (tsc, tsgo or tsrs); type checks run through ${launcher}`,
        );
      }

      if (
        /\b(?:TSRS_|OXLINT_TSGOLINT_)|--?noCheck\b/i.test(script) ||
        (/\btypecheck\b/i.test(script) && bypass.test(script))
      ) {
        throw new Error(
          `${file}: script ${name} overrides the compiler or type-check mode`,
        );
      }

      if (
        !commands.has(name) &&
        (/^(?:build|typecheck)(?::|$)/i.test(name) ||
          /\btypecheck\.mts\b/i.test(script))
      ) {
        throw new Error(
          `${file}: script ${name} is not an approved build or type-check command`,
        );
      }
    }

    for (const [name, expected] of commands) {
      if (scripts[name] !== expected) {
        throw new Error(
          `${file}: script ${name} must be exactly "${expected}"`,
        );
      }

      if (expected.includes(launcher)) {
        launched += 1;
      }
    }
  }

  return launched;
}

function unreadRouteTypes(api, root, config) {
  const file = path.join(root, config);
  const scratch = mkdtempSync(path.join(tmpdir(), "core-route-types-"));

  try {
    const standIn = path.join(scratch, path.relative(root, path.dirname(file)));

    for (const generated of generatedRouteFiles) {
      const probe = path.join(standIn, generated);
      mkdirSync(path.dirname(probe), { recursive: true });
      writeFileSync(probe, "");
    }

    const read = api.readConfigFile(
      file.split(path.sep).join("/"),
      api.sys.readFile,
    );

    const tree = root.replaceAll("\\", "/");
    const mirror = scratch.replaceAll("\\", "/");

    const inMirror = (specs) =>
      specs?.map((spec) =>
        spec === tree || spec.startsWith(`${tree}/`)
          ? `${mirror}${spec.slice(tree.length)}`
          : spec,
      );

    const host = {
      useCaseSensitiveFileNames: api.sys.useCaseSensitiveFileNames,
      fileExists: api.sys.fileExists,
      readFile: api.sys.readFile,
      readDirectory: (directory, extensions, excludes, includes, depth) =>
        api.sys
          .readDirectory(
            standIn,
            extensions,
            inMirror(excludes),
            inMirror(includes),
            depth,
          )
          .map((found) => path.join(directory, path.relative(standIn, found))),
    };

    const parsed = read.error
      ? { errors: [read.error], fileNames: [] }
      : api.parseJsonConfigFileContent(read.config, host, path.dirname(file));

    const refused = parsed.errors.filter(
      (diagnostic) =>
        diagnostic.category === api.DiagnosticCategory.Error &&
        diagnostic.code !== noInputs,
    );

    if (refused.length > 0) {
      throw new Error(
        `${config}: ${refused
          .map((diagnostic) =>
            api.flattenDiagnosticMessageText(diagnostic.messageText, " "),
          )
          .join("; ")}`,
      );
    }

    const members = new Set(
      parsed.fileNames.map((member) =>
        path.relative(path.dirname(file), member).replaceAll("\\", "/"),
      ),
    );

    return generatedRouteFiles.filter((generated) => !members.has(generated));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export function verifyRouteTypes(root, workspacePaths) {
  const api = createRequire(path.join(repoRoot, "package.json"))("typescript");

  const apps = workspacePaths.filter((file) =>
    nextConfigs.some((config) =>
      existsSync(path.join(root, path.dirname(file), config)),
    ),
  );

  for (const file of apps) {
    const app = path.dirname(file);

    const expected = `next typegen && node ${path
      .relative(app, launcher)
      .replaceAll("\\", "/")} --noEmit`;

    if (readJson(path.join(root, file)).scripts?.typecheck !== expected) {
      throw new Error(
        `${file}: script typecheck must be exactly "${expected}", so that the routes are checked against the types Next generates and nothing replaces the result`,
      );
    }

    const config = path.join(app, "tsconfig.json").replaceAll("\\", "/");
    const unread = unreadRouteTypes(api, root, config);

    if (unread.length > 0) {
      throw new Error(
        `${config}: the type check must read the route types Next generates (include ${generatedRouteTypes} and exclude none of it); this program would not read ${unread.join(", ")}`,
      );
    }
  }

  return apps.map((file) => file.replaceAll("\\", "/"));
}

function verifyNativeExecutables(installations) {
  const name = `@typescript/typescript-${process.platform}-${process.arch}`;
  const expected = `Version ${nativeVersion}`;
  const checked = new Set();

  for (const { directory, file } of installations) {
    const manifest = readJson(file);
    const owned = path.dirname(file);
    const target = path.join(owned, "bin/tsc");

    if (
      manifest.name !== "typescript" ||
      manifest.bin?.tsc !== "./bin/tsc" ||
      resolveRootCompilerCommand(directory) !== target
    ) {
      throw new Error(`${directory}: tsc must resolve to ${target}`);
    }

    if (manifest.gitHead !== upstreamCommit) {
      throw new Error(`${file} must come from TypeScript@${upstreamCommit}`);
    }

    const cli = path.join(owned, "lib/tsc.js");

    if (!checked.has(cli)) {
      const binary = platformBinary(file, name, "lib/tsc");

      if (!checked.has(binary)) {
        checkOutput(binary, ["--version"], expected);
        checked.add(binary);
      }

      if (realpathSync(cli) !== cli) {
        throw new Error(`${file} must own ${cli}`);
      }

      checkOutput(process.execPath, [cli, "--version"], expected);
      checked.add(cli);
    }

    const shim = compilerShim(directory, "tsc");

    const command = realpathSync(shim);

    if (!checked.has(command)) {
      checkOutput(shim, ["--version"], expected);
      checked.add(command);
    }
  }
}

export function verifyCompilerToolchain(root = repoRoot) {
  const rootPackage = readJson(path.join(root, "package.json"));
  const require = createRequire(path.join(root, "package.json"));
  const api = require("typescript");
  const apiPath = realpathSync(require.resolve("typescript"));
  const nativeManifestPath = require.resolve("@typescript/native/package.json");
  const nativePackage = readJson(nativeManifestPath);
  const nativeDirectory = path.dirname(nativeManifestPath);
  const installations = [{ directory: root, file: nativeManifestPath }];

  const parserRequire = createRequire(
    require.resolve("@typescript-eslint/parser"),
  );

  const estreeRequire = createRequire(
    parserRequire.resolve("@typescript-eslint/typescript-estree"),
  );

  const parserApi = estreeRequire("typescript");

  const workspacePaths = [
    ...new Set(
      globSync(
        rootPackage.workspaces.map((pattern) => `${pattern}/package.json`),
        { cwd: root },
      ),
    ),
  ].sort();

  const workspaces = workspacePaths.flatMap((relative) => {
    const file = path.join(root, relative);
    const manifest = readJson(file);

    const declared =
      manifest.devDependencies?.typescript ?? manifest.dependencies?.typescript;

    if (!declared && !manifest.scripts?.typecheck) {
      return [];
    }

    const installed = createRequire(file).resolve("typescript/package.json");
    installations.push({ directory: path.dirname(file), file: installed });

    return [
      {
        path: relative.replaceAll("\\", "/"),
        declared,
        installed: readJson(installed).version,
      },
    ];
  });

  const snapshot = validateCompilerToolchain({
    tsrs: verifyLintBackends(root, workspacePaths),
    tsrsTypescript: readJson(path.join(root, "node_modules/tsrs/package.json"))
      .tsrs?.typescriptVersion,
    launchedScripts: verifyTypecheckScripts(root, workspacePaths),
    routeTypedApps: verifyRouteTypes(root, workspacePaths),
    api: {
      declared: rootPackage.devDependencies.typescript,
      installed: api.version,
      apiPath,
      hasCompilerApi:
        typeof api.createSourceFile === "function" &&
        typeof api.parseConfigFileTextToJson === "function",
      hasEditorSdk: existsSync(
        path.join(
          path.dirname(require.resolve("typescript/package.json")),
          "lib/tsserver.js",
        ),
      ),
    },
    native: {
      alias: rootPackage.devDependencies["@typescript/native"],
      installed: nativePackage.version,
      rootCommandMatches:
        resolveRootCompilerCommand(root) ===
        path.join(nativeDirectory, "bin/tsc"),
    },
    parser: {
      apiPath: realpathSync(estreeRequire.resolve("typescript")),
      version: parserApi.version,
    },
    workspaces,
  });

  verifyNativeExecutables(installations);

  return snapshot;
}

if (invokedDirectly(import.meta.url)) {
  try {
    const snapshot = verifyCompilerToolchain();
    console.log(
      `TypeScript ${snapshot.native.installed}: ${snapshot.workspaces.length} product workspaces; API/editor/parser ${snapshot.api.installed}; TSRS ${snapshot.tsrs} (TypeScript ${snapshot.tsrsTypescript}) checks ${snapshot.launchedScripts} scripts; ${snapshot.routeTypedApps.length} apps generate route types first`,
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
