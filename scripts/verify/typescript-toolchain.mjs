import {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const nativeVersion = "7.1.2";

const launcher = "tooling/quality/typecheck.mts";

const namedCompiler = /\b(?:tsc|tsgo)\b/;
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

// Bun's pinned Windows shim stores its target and Node launcher in UTF-16LE.
// Verify that target instead of treating the .exe wrapper as a Unix symlink.
export function resolveRootCompilerCommand(root, platform = process.platform) {
  const bin = path.join(root, "node_modules", ".bin", "tsc");

  if (platform !== "win32") {
    return realpathSync(bin);
  }

  if (!existsSync(`${bin}.exe`) || !existsSync(`${bin}.bunx`)) {
    return null;
  }

  const shim = readFileSync(`${bin}.bunx`);

  if (shim.length < 16 || shim.length % 2) {
    return null;
  }

  const flags = shim.readUInt16LE(shim.length - 2);

  // Version 5, Node launcher, shebang present; bit 3 permits absolute targets.
  if ((flags & ~8) !== ((2739 << 4) | 7)) {
    return null;
  }

  const targetBytes = shim.readUInt32LE(shim.length - 10);
  const launcherBytes = shim.readUInt32LE(shim.length - 6);

  if (
    !targetBytes ||
    targetBytes % 2 ||
    launcherBytes !== 10 ||
    targetBytes + 4 + launcherBytes + 10 !== shim.length
  ) {
    return null;
  }

  if (
    shim.toString("utf16le", targetBytes, targetBytes + 4) !== '"\0' ||
    shim.toString("utf16le", targetBytes + 4, targetBytes + 14) !== "node "
  ) {
    return null;
  }

  const target = shim.toString("utf16le", 0, targetBytes);

  if (target.includes("\0")) {
    return null;
  }

  const resolved = path.resolve(
    root,
    "node_modules",
    target.replaceAll("\\", path.sep),
  );

  return existsSync(resolved) ? realpathSync(resolved) : null;
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf-8"));

export function verifyLintBackends(root, workspacePaths) {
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

  return installed;
}

export function verifyTypecheckScripts(root, workspacePaths) {
  let launched = 0;

  for (const file of ["package.json", ...workspacePaths]) {
    const scripts = readJson(path.join(root, file)).scripts ?? {};

    for (const [name, script] of Object.entries(scripts)) {
      if (typeof script !== "string") {
        continue;
      }

      if (namedCompiler.test(script)) {
        throw new Error(
          `${file}: script ${name} names a TypeScript compiler (tsc or tsgo); type checks run through ${launcher}`,
        );
      }

      if (script.includes(launcher)) {
        launched += 1;
      }
    }
  }

  if (!launched) {
    throw new Error(`No script type-checks through ${launcher}`);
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

export function verifyCompilerToolchain(root = repoRoot) {
  const rootPackage = readJson(path.join(root, "package.json"));
  const require = createRequire(path.join(root, "package.json"));
  const api = require("typescript");
  const apiPath = realpathSync(require.resolve("typescript"));
  const nativeManifestPath = require.resolve("@typescript/native/package.json");
  const nativePackage = readJson(nativeManifestPath);
  const nativeDirectory = path.dirname(nativeManifestPath);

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

    const workspaceRequire = createRequire(file);

    return [
      {
        path: relative.replaceAll("\\", "/"),
        declared,
        installed: workspaceRequire("typescript/package.json").version,
      },
    ];
  });

  return validateCompilerToolchain({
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
        realpathSync(path.join(nativeDirectory, nativePackage.bin.tsc)),
    },
    parser: {
      apiPath: realpathSync(estreeRequire.resolve("typescript")),
      version: parserApi.version,
    },
    workspaces,
  });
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
