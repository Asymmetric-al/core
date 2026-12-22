import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import parser from "@typescript-eslint/parser";
import ts from "typescript";
import { assert, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  validateCompilerToolchain,
  verifyCompilerToolchain,
  verifyRouteTypes,
  verifyTypecheckScripts,
} from "../../../scripts/verify/typescript-toolchain.mjs";
import { listRoots } from "../../../scripts/verify/typescript-programs.mts";

describe("type-check scripts", () => {
  const launched = "node ../../tooling/quality/typecheck.mts --noEmit";

  const rootScripts = z
    .object({ scripts: z.record(z.string(), z.string()) })
    .parse(JSON.parse(readFileSync("package.json", "utf-8"))).scripts;

  const projects = [
    "tsconfig.root.json",
    "scripts/tsconfig.json",
    "tooling/tsconfig.json",
    "tests/fixtures/base-ui-compliance/tsconfig.json",
    "tests/unit/extra/tsconfig.json",
  ];

  const programs = projects
    .map((config) => `node tooling/quality/typecheck.mts -p ${config}`)
    .join(" && ");

  function check(
    workspace: Record<string, string | undefined>,
    aliases: Record<string, string | undefined> = {},
  ) {
    const parent = os.tmpdir();
    const root = mkdtempSync(path.join(parent, "quality-typecheck-scripts-"));
    const file = "packages/lib/package.json";

    try {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      const inventory = "tooling/quality/program-inventory.json";
      mkdirSync(path.dirname(path.join(root, inventory)), { recursive: true });
      writeFileSync(
        path.join(root, inventory),
        JSON.stringify({
          programs: projects.map((config) => ({
            config,
            role: "typecheck",
            gate: "bun run typecheck (typecheck:programs)",
          })),
        }),
      );
      writeFileSync(
        path.join(root, "package.json"),
        JSON.stringify({
          scripts: {
            ...rootScripts,
            "typecheck:programs": programs,
            ...aliases,
          },
        }),
      );
      writeFileSync(
        path.join(root, file),
        JSON.stringify({
          devDependencies: { typescript: "7.1.2" },
          scripts: { build: launched, typecheck: launched, ...workspace },
        }),
      );

      return verifyTypecheckScripts(root, [file]);
    } finally {
      if (path.dirname(root) === parent) {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }

  it("counts scripts that use the approved launcher", () => {
    expect(check({})).toBe(4);
  });

  it.each([
    ["a direct compiler", "tsc --noEmit"],
    ["a compiler after typegen", "next typegen && tsc --noEmit"],
    [
      "the native compiler file",
      "node node_modules/@typescript/native/lib/tsc.js -p a.json",
    ],
    [
      "a workspace compiler file",
      "node node_modules/typescript/lib/tsc.js --noEmit",
    ],
    ["a compiler through bunx", "bunx tsc --noEmit"],
    ["a compiler after a runner flag", "npx --no-install tsc --noEmit"],
    [
      "a compiler after a runner flag and its value",
      "npx -p typescript tsc --noEmit",
    ],
    [
      "a compiler after an environment assignment",
      "NODE_OPTIONS=--max-old-space-size=8192 tsc --noEmit",
    ],
    ["a compiler by its bin path", "./node_modules/.bin/tsc --noEmit"],
    [
      "the native compiler by a workspace bin path",
      "../../node_modules/.bin/tsgo -p tsconfig.json",
    ],
    ["a compiler behind env", "env NODE_ENV=production tsc --noEmit"],
    ["a compiler behind cross-env", "cross-env CI=1 tsc --noEmit"],
    ["a compiler behind a shell", 'sh -c "tsc --noEmit"'],
    ["a compiler after a pipe", "node list-projects.mjs | tsc --build"],
    ["a compiler behind another command", "time tsgo -p tsconfig.json"],
    ["a compiler in a subshell", "(tsc --noEmit)"],
    ["a direct TSRS invocation", "tsrs --fast --noCheck"],
    ["a TSRS binary", "node ../../node_modules/tsrs/bin/tsrs --noEmit"],
    ["a Windows compiler command", "TSRS.EXE --noCheck"],
  ])("refuses %s", (_variant, typecheck) => {
    expect(() => check({ typecheck })).toThrow(
      "packages/lib/package.json: script typecheck names a TypeScript compiler",
    );
  });

  it.each([
    ["build", undefined],
    ["typecheck", undefined],
    ["build", `${launched} || true`],
    ["typecheck", "echo tooling/quality/typecheck.mts"],
    ["quick", `${launched} --fast`],
    ["quick", "TSRS_BINARY=alternate bun run typecheck"],
    ["quick", "bun run typecheck -- --noCheck"],
    ["quick", "bun run typecheck -- --listFilesOnly"],
    ["quick", "node ../../node_modules/typescript/lib/_tsc.js"],
    ["typecheck:quick", "echo done"],
    ["build:quick", "node other.mjs"],
  ])("refuses the workspace override %s = %s", (name, value) => {
    expect(() => check({ [name]: value })).toThrow(
      `packages/lib/package.json: script ${name}`,
    );
  });

  it.each([
    ["typecheck", "turbo run typecheck --only"],
    ["verify:workspace-contract", "turbo run typecheck"],
    ["typecheck:admin", "turbo run typecheck --filter=@asym/donor"],
    [
      "typecheck:programs",
      programs.replace("tests/unit/extra/", "tests/unrelated/"),
    ],
    [
      "typecheck:programs",
      "node tooling/quality/typecheck.mts -p tsconfig.root.json --noCheck",
    ],
    ["test:e2e:base-ui", "echo ok"],
    ["build", "node scripts/verify/ci-build.mjs || true"],
    ["build:admin:strict", undefined],
    ["typecheck:fast", "TSRS_FAST=1 tsrs --noCheck"],
    ["check:custom", "node tooling/quality/typecheck.mts -p elsewhere.json"],
  ])("refuses the root override %s = %s", (name, value) => {
    expect(() => check({}, { [name]: value })).toThrow(
      `package.json: script ${name}`,
    );
  });

  it("reads a long run of runner options in linear time", () => {
    const started = performance.now();
    expect(check({ lint: `npx ${"--yes ".repeat(28)}eslint .` })).toBe(4);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("route types before an app's type check", () => {
  const launched = "node ../../tooling/quality/typecheck.mts --noEmit";
  const generated = ".next/types/**/*.ts";
  const included = ["next-env.d.ts", "**/*.ts", generated];
  const refusal = "apps/web/package.json: script typecheck must be exactly";
  const unread = "apps/web/tsconfig.json: the type check must read";

  it.each([
    [
      "typegen then the launcher",
      `next typegen && ${launched}`,
      included,
      ["apps/web/package.json"],
    ],
    ["the launcher alone", launched, included, refusal],
    [
      "typegen after the launcher",
      `${launched} && next typegen`,
      included,
      refusal,
    ],
    [
      "typegen whose failure is ignored",
      `next typegen; ${launched}`,
      included,
      refusal,
    ],
    [
      "typegen that may be skipped",
      `next typegen || true && ${launched}`,
      included,
      refusal,
    ],
    [
      "typegen then another command",
      "next typegen && next lint",
      included,
      refusal,
    ],
    [
      "a launcher that never runs",
      `next typegen && true || ${launched}`,
      included,
      refusal,
    ],
    [
      "typegen in the middle of the script",
      `NODE_OPTIONS=x ${launched} && next typegen && true`,
      included,
      refusal,
    ],
    [
      "a check of another project",
      `next typegen && ${launched} -p ../other/tsconfig.json`,
      included,
      refusal,
    ],
    [
      "a check that checks nothing",
      `next typegen && ${launched} --noCheck`,
      included,
      refusal,
    ],
    [
      "a check whose failure is ignored",
      `next typegen && ${launched} || true`,
      included,
      refusal,
    ],
    [
      "a check whose exit code is replaced",
      `next typegen && ${launched}; exit 0`,
      included,
      refusal,
    ],
    [
      "the launcher's path as a word",
      "next typegen && echo tooling/quality/typecheck.mts",
      included,
      refusal,
    ],
    [
      "generated types left out of the program",
      `next typegen && ${launched}`,
      ["next-env.d.ts", "**/*.ts"],
      unread,
    ],
    ["no include list", `next typegen && ${launched}`, null, unread],
    ["no type-check script", null, included, refusal],
  ])("checks %s", (_variant, typecheck, include, expected) => {
    const parent = os.tmpdir();
    const root = mkdtempSync(path.join(parent, "quality-route-types-"));

    const manifests = {
      "apps/web/package.json": {
        scripts: typecheck === null ? {} : { typecheck },
      },
      "apps/web/tsconfig.json": include === null ? {} : { include },
      "packages/lib/package.json": { scripts: { typecheck: launched } },
    };

    try {
      for (const [file, manifest] of Object.entries(manifests)) {
        const destination = path.join(root, file);
        mkdirSync(path.dirname(destination), { recursive: true });
        writeFileSync(destination, JSON.stringify(manifest));
      }

      writeFileSync(path.join(root, "apps/web/next.config.ts"), "");

      let result: string[] | string;

      try {
        result = z
          .array(z.string())
          .parse(
            verifyRouteTypes(root, [
              "apps/web/package.json",
              "packages/lib/package.json",
            ]),
          );
      } catch (error) {
        if (!(error instanceof Error)) {
          throw error;
        }

        result = error.message.slice(0, expected.length);
      }

      expect(result).toEqual(expected);
    } finally {
      if (path.dirname(root) === parent) {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });
});

describe("generated route types in an app's program", () => {
  const typecheck =
    "next typegen && node ../../tooling/quality/typecheck.mts --noEmit";

  const generated = ".next/types/**/*.ts";
  const unread = "apps/web/tsconfig.json: the type check must read";
  const read = ["apps/web/package.json"];
  const configFolder = ["$", "{configDir}"].join("");

  it.each([
    [
      "a config with a comment and a trailing comma",
      {
        "tsconfig.json": `{ // route types\n "include": ["**/*.ts", "${generated}",], }`,
      },
      read,
    ],
    [
      "an include list inherited from the config it extends",
      {
        "tsconfig.json": JSON.stringify({ extends: "./tsconfig.base.json" }),
        "tsconfig.base.json": JSON.stringify({ include: [generated] }),
      },
      read,
    ],
    [
      "an exclude list that names other folders",
      {
        "tsconfig.json": JSON.stringify({
          include: [generated],
          exclude: ["node_modules", ".next/cache", ".next/dev"],
        }),
      },
      read,
    ],
    [
      "an exclude list that removes the generated folder",
      {
        "tsconfig.json": JSON.stringify({
          include: [generated],
          exclude: [".next/types/**"],
        }),
      },
      unread,
    ],
    [
      "an exclude list that removes the build folder",
      {
        "tsconfig.json": JSON.stringify({
          include: [generated],
          exclude: ["node_modules", ".next"],
        }),
      },
      unread,
    ],
    [
      "an exclude list inherited from the config it extends",
      {
        "tsconfig.json": JSON.stringify({
          extends: "./tsconfig.base.json",
          include: [generated],
        }),
        "tsconfig.base.json": JSON.stringify({ exclude: ["**/types"] }),
      },
      unread,
    ],
    [
      "an exclude of the app's build folder written with the config folder in a preset elsewhere",
      {
        "tsconfig.json": JSON.stringify({
          extends: "../../presets/next.json",
          include: [generated],
        }),
        "../../presets/next.json": JSON.stringify({
          exclude: [`${configFolder}/.next`],
        }),
      },
      unread,
    ],
    [
      "an output folder that is the build folder, which the compiler excludes by default",
      {
        "tsconfig.json": JSON.stringify({
          compilerOptions: { outDir: ".next" },
          include: ["**/*.ts", generated],
        }),
      },
      unread,
    ],
    [
      "an include list written with the config folder in a preset elsewhere",
      {
        "tsconfig.json": JSON.stringify({
          extends: "../../presets/next.json",
        }),
        "../../presets/next.json": JSON.stringify({
          include: [`${configFolder}/**/*.ts`, `${configFolder}/${generated}`],
        }),
      },
      read,
    ],
    [
      "a glob without the folders below the generated one, which Next does not write into",
      { "tsconfig.json": JSON.stringify({ include: [".next/types/*.ts"] }) },
      read,
    ],
    ...[
      "**/routes.d.ts",
      ".next/types/validator.ts",
      "**/cache-life.d.ts",
      "**/root-params.d.ts",
    ].map((name): [string, Record<string, string>, string] => [
      `an exclude of the generated file ${name} by name`,
      {
        "tsconfig.json": JSON.stringify({
          include: [generated],
          exclude: [name],
        }),
      },
      unread,
    ]),
    [
      "an exclude of the build folder written from the folder above the app",
      {
        "tsconfig.json": JSON.stringify({
          include: [generated],
          exclude: ["../web/.next"],
        }),
      },
      unread,
    ],
    [
      "an exclude of every app's build folder in a preset elsewhere",
      {
        "tsconfig.json": JSON.stringify({
          extends: "../../presets/next.json",
          include: [generated],
        }),
        "../../presets/next.json": JSON.stringify({
          exclude: ["../apps/*/.next"],
        }),
      },
      unread,
    ],
    [
      "an exclude of the folder above the app, written with the config folder",
      {
        "tsconfig.json": JSON.stringify({
          include: [generated],
          exclude: [`${configFolder}/../**/.next`],
        }),
      },
      unread,
    ],
    [
      "an include list written from the folder above the app",
      {
        "tsconfig.json": JSON.stringify({
          include: ["../web/.next/types/**/*.ts"],
        }),
      },
      read,
    ],
    [
      "a glob that reads only the generated declarations",
      {
        "tsconfig.json": JSON.stringify({ include: [".next/types/**/*.d.ts"] }),
      },
      unread,
    ],
    [
      "a config that is not a configuration file",
      { "tsconfig.json": "{ include: [" },
      "apps/web/tsconfig.json: ']' expected.",
    ],
    [
      "a config that extends a file that is not there",
      {
        "tsconfig.json": JSON.stringify({
          extends: "./missing.json",
          include: [generated],
        }),
      },
      "apps/web/tsconfig.json: Cannot read file",
    ],
  ])("checks %s", (_variant, configs, expected) => {
    const parent = os.tmpdir();
    const root = mkdtempSync(path.join(parent, "quality-route-program-"));
    const app = path.join(root, "apps/web");

    try {
      mkdirSync(app, { recursive: true });
      writeFileSync(path.join(app, "next.config.ts"), "");
      writeFileSync(
        path.join(app, "package.json"),
        JSON.stringify({ scripts: { typecheck } }),
      );

      for (const [file, text] of Object.entries(configs)) {
        const destination = path.join(app, file);
        mkdirSync(path.dirname(destination), { recursive: true });
        writeFileSync(destination, text);
      }

      const scratch = path.join(root, "scratch");
      mkdirSync(scratch);
      vi.stubEnv("TMPDIR", scratch);
      vi.stubEnv("TEMP", scratch);
      vi.stubEnv("TMP", scratch);

      let result: string[] | string;

      try {
        result = z
          .array(z.string())
          .parse(verifyRouteTypes(root, ["apps/web/package.json"]));
      } catch (error) {
        if (!(error instanceof Error)) {
          throw error;
        }

        result = error.message.slice(0, expected.length);
      }

      expect(result).toEqual(expected);
      expect(readdirSync(scratch)).toEqual([]);
      expect(readdirSync(app).toSorted()).toEqual(
        [
          "next.config.ts",
          "package.json",
          ...Object.keys(configs).filter((file) => !file.startsWith("..")),
        ].toSorted(),
      );
    } finally {
      vi.unstubAllEnvs();

      if (path.dirname(root) === parent) {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });
});

describe("product compiler and JavaScript API boundary", () => {
  const toolchain = z.looseObject({
    api: z.looseObject({
      declared: z.string(),
      installed: z.string(),
      hasEditorSdk: z.boolean(),
    }),
    native: z.looseObject({
      alias: z.string(),
      installed: z.string(),
      rootCommandMatches: z.boolean(),
    }),
    parser: z.looseObject({ version: z.string() }),
    tsrsTypescript: z.string(),
    workspaces: z.array(
      z.looseObject({
        path: z.string(),
        declared: z.string().optional(),
        installed: z.string(),
      }),
    ),
  });

  let verified: unknown;
  beforeAll(() => {
    verified = verifyCompilerToolchain();
  });

  it.each([
    ["TSRS_BINARY", "wrong-compiler"],
    ["tsrs_fast", "1"],
    ["OXLINT_TSGOLINT_PATH", "wrong-backend"],
  ])(
    "reports an inherited %s override without printing its value",
    (name, value) => {
      vi.stubEnv(name, value);

      try {
        expect(() => {
          verifyCompilerToolchain();
        }).toThrow(`Unexpected compiler override: ${name}`);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("resolves every product compiler, root command, parser API and editor SDK to its owned context", () => {
    const snapshot = toolchain.parse(verified);
    expect(snapshot.workspaces).toHaveLength(14);

    for (const app of ["admin", "factory-console"]) {
      expect(
        snapshot.workspaces.some(
          (workspace) => workspace.path === `apps/${app}/package.json`,
        ),
      ).toBe(true);
    }
  });

  it("requires generated route types before the type check of each of the four apps", () => {
    expect(
      z.looseObject({ routeTypedApps: z.array(z.string()) }).parse(verified)
        .routeTypedApps,
    ).toEqual([
      "apps/admin/package.json",
      "apps/donor/package.json",
      "apps/factory-console/package.json",
      "apps/missionary/package.json",
    ]);
  });

  it("types Admin image imports before Next generates its declarations", () => {
    const admin = path.resolve("apps/admin");
    const folder = mkdtempSync(path.join(admin, "node_modules", ".webp-"));

    try {
      const source = path.join(folder, "probe.ts");

      const declarations = listRoots("apps/admin/tsconfig.json").filter(
        (file) =>
          file.endsWith(".d.ts") &&
          !file.endsWith("/next-env.d.ts") &&
          !file.includes("/.next/"),
      );

      writeFileSync(
        source,
        [
          'import still from "../../app/(auth)/login/sign-in-still-wide.webp";',
          "export const url: string = still.src;",
          "export const invalid: number = still.src;",
        ].join("\n"),
      );

      const result = spawnSync(
        process.execPath,
        [
          path.join(admin, "node_modules/typescript/lib/tsc.js"),
          "--ignoreConfig",
          "--noEmit",
          "--skipLibCheck",
          "--pretty",
          "false",
          ...declarations,
          source,
        ],
        { encoding: "utf-8" },
      );

      expect(result.status).toBe(2);
      expect(result.stdout.match(/error TS\d+/g)).toEqual(["error TS2322"]);
      expect(result.stdout).toContain("probe.ts(3,");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it.each([
    "old product compiler",
    "stale workspace pin",
    "missing workspace pin",
    "nightly",
    "range",
    "wrong alias",
    "replaced classic root",
    "parser on native compiler",
    "missing editor SDK",
    "root binary shadowed",
    "tsrs on another TypeScript",
  ])("rejects %s instead of accepting installation drift", (failure) => {
    const snapshot = toolchain.parse(verified);
    const [first] = snapshot.workspaces;
    assert.isDefined(first);

    if (failure === "old product compiler") {
      first.installed = "6.0.3";
    }

    if (failure === "stale workspace pin") {
      first.declared = "7.0.1";
    }

    if (failure === "missing workspace pin") {
      delete first.declared;
    }

    if (failure === "nightly" || failure === "range") {
      const version =
        failure === "nightly" ? "7.1.0-dev.20261119" : "^7.1.0-beta";

      snapshot.native.alias = `npm:typescript@${version}`;
      snapshot.native.installed = version;

      for (const workspace of snapshot.workspaces) {
        workspace.declared = version;
        workspace.installed = version;
      }
    }

    if (failure === "wrong alias") {
      snapshot.native.alias = snapshot.native.installed;
    }

    if (failure === "replaced classic root") {
      snapshot.api.declared = "6.0.2";
      snapshot.api.installed = "6.0.2";
      snapshot.parser.version = "6.0.2";
    }

    if (failure === "parser on native compiler") {
      snapshot.parser.version = snapshot.native.installed;
    }

    if (failure === "missing editor SDK") {
      snapshot.api.hasEditorSdk = false;
    }

    if (failure === "root binary shadowed") {
      snapshot.native.rootCommandMatches = false;
    }

    if (failure === "tsrs on another TypeScript") {
      snapshot.tsrsTypescript = `${snapshot.native.installed}-other`;
    }

    const refusal =
      failure === "stale workspace pin" || failure === "missing workspace pin"
        ? `${first.path} must use the pinned TypeScript 7 product compiler`
        : /TypeScript/;

    expect(() => {
      validateCompilerToolchain(snapshot);
    }).toThrow(refusal);
  });

  it.each(["api", "eve-runtime"])(
    "exposes Intl.StringNumericLiteral in packages/%s",
    (workspace) => {
      const root = path.resolve("packages", workspace);
      const temporary = mkdtempSync(path.join(root, "node_modules", ".intl-"));

      try {
        writeFileSync(
          path.join(temporary, "intl.ts"),
          'export const value: Intl.StringNumericLiteral = "42";',
        );
        const config = path.join(temporary, "tsconfig.json");
        writeFileSync(
          config,
          JSON.stringify({
            extends: path.join(root, "tsconfig.json"),
            compilerOptions: { rootDir: ".", incremental: false },
            files: ["intl.ts"],
            include: [],
          }),
        );
        const compiler = path.join(root, "node_modules/typescript/lib/tsc.js");

        const result = spawnSync(
          process.execPath,
          [compiler, "--noEmit", "-p", config],
          { encoding: "utf-8" },
        );

        expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
      } finally {
        rmSync(temporary, { recursive: true, force: true });
      }
    },
  );

  it("parses JSONC aliases and modern TSX with both the JavaScript API and ESLint parser", () => {
    const parsed = ts.parseConfigFileTextToJson(
      "fixture.json",
      '{ // alias\n "compilerOptions": { "paths": { "@/*": ["./*"], }, }, }',
    );

    expect(parsed.error).toBeUndefined();
    expect(parsed.config).toHaveProperty(["compilerOptions", "paths"], {
      "@/*": ["./*"],
    });

    const source =
      "export const view = <button disabled={false} /> satisfies JSX.Element;";

    const file = ts.createSourceFile(
      "fixture.tsx",
      source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );

    expect(file.statements.some(ts.isVariableStatement)).toBe(true);

    const result = parser.parseForESLint(source, {
      filePath: "fixture.tsx",
      ecmaFeatures: { jsx: true },
    });

    expect(result.ast.body[0]?.type).toBe("ExportNamedDeclaration");
  });

  it.each(["bin/tsc", "lib/tsc.js", "missing platform"])(
    "verifies a separate workspace installation's %s executable",
    (changed) => {
      const repo = mkdtempSync(path.join(os.tmpdir(), "core-native-verifier-"));
      const workspace = path.join(repo, "packages/lib");
      const modules = path.join(workspace, "node_modules");
      const native = path.join(modules, "typescript");
      const installed = realpathSync("packages/lib/node_modules/typescript");

      try {
        symlinkSync(
          path.resolve("node_modules"),
          path.join(repo, "node_modules"),
          "junction",
        );

        for (const file of [
          "package.json",
          "packages/lib/package.json",
          "tooling/quality/typecheck.mts",
          "tooling/quality/program-inventory.json",
          "scripts/lib/invoked-directly.mjs",
        ]) {
          mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
          copyFileSync(file, path.join(repo, file));
        }

        for (const file of [
          "package.json",
          "bin/tsc",
          "lib/tsc.js",
          "lib/getExePath.js",
        ]) {
          mkdirSync(path.dirname(path.join(native, file)), { recursive: true });
          copyFileSync(path.join(installed, file), path.join(native, file));
        }

        const platforms = path.join(path.dirname(installed), "@typescript");

        if (changed === "missing platform") {
          const name = `typescript-${process.platform}-${process.arch}`;
          const folder = path.join(modules, "@typescript", name);
          mkdirSync(folder, { recursive: true });
          copyFileSync(
            path.join(platforms, name, "package.json"),
            path.join(folder, "package.json"),
          );
        } else {
          symlinkSync(platforms, path.join(modules, "@typescript"), "junction");
        }

        mkdirSync(path.join(modules, ".bin"));

        if (process.platform === "win32") {
          for (const file of ["tsc.exe", "tsc.bunx"]) {
            copyFileSync(
              path.join("packages/lib/node_modules/.bin", file),
              path.join(modules, ".bin", file),
            );
          }
        } else {
          symlinkSync("../typescript/bin/tsc", path.join(modules, ".bin/tsc"));
        }

        if (changed !== "missing platform") {
          writeFileSync(
            path.join(native, "bin/tsc"),
            '#!/usr/bin/env node\nconsole.log("Version 7.1.2");\n',
          );
          writeFileSync(
            path.join(native, changed),
            '#!/usr/bin/env node\nconsole.log("Version 6.0.3");\n',
          );
        }

        expect(() => {
          verifyCompilerToolchain(repo);
        }).toThrow(
          changed === "missing platform"
            ? /@typescript\/typescript-.*platform binary/
            : /packages[\\/]lib.*Version 7\.1\.2/,
        );
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    },
  );

  it.each([
    "node_modules/@typescript/native/bin/tsc",
    "tooling/quality/typecheck.mts",
  ])(
    "%s reads the product fixture and rejects the same broken contract",
    (compiler) => {
      const temporary = realpathSync(
        mkdtempSync(path.join(os.tmpdir(), "core-native-compiler-")),
      );

      try {
        const config = path.join(temporary, "tsconfig.json");
        const file = path.join(temporary, "fixture.ts");
        writeFileSync(
          config,
          JSON.stringify({
            compilerOptions: {
              strict: true,
              noEmit: true,
              types: [],
              target: "ES2022",
              module: "ESNext",
              moduleResolution: "bundler",
            },
            files: ["fixture.ts"],
          }),
        );
        writeFileSync(
          file,
          'const amount = { currency: "USD", minorUnits: 100 } satisfies { currency: string; minorUnits: number };\nexport { amount };\n',
        );

        const run = (...args: string[]) =>
          spawnSync(
            process.execPath,
            [compiler, "--project", config, ...args],
            {
              encoding: "utf-8",
              timeout: 30_000,
            },
          );

        const files = run("--listFilesOnly");
        expect(files.status, files.stderr).toBe(0);
        expect(
          files.stdout
            .trim()
            .split(/\r?\n/)
            .map((entry) => path.normalize(entry))
            .filter((entry) => path.dirname(entry) === temporary),
        ).toEqual([file]);

        const valid = run();
        expect(valid.status, valid.stdout + valid.stderr).toBe(0);
        writeFileSync(file, 'export const amount: number = "100";\n');
        const invalid = run();
        expect(invalid.status).not.toBe(0);
        expect(invalid.stdout.match(/error TS\d+/g)).toEqual(["error TS2322"]);
      } finally {
        rmSync(temporary, { recursive: true, force: true });
      }
    },
  );
});
