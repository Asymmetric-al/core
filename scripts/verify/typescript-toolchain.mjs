import { existsSync, globSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const nativeVersion = "7.1.2";

const launcher = "tooling/quality/typecheck.mts";

const namedCompiler = /\b(?:tsc|tsgo)\b/;

const generatedRouteTypes = ".next/types/**/*.ts";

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

export function verifyRouteTypes(root, workspacePaths) {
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
    const { include } = readJson(path.join(root, config));

    if (!(Array.isArray(include) && include.includes(generatedRouteTypes))) {
      throw new Error(
        `${config}: include must list ${generatedRouteTypes}, or the type check does not read the route types Next generates`,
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

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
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
