import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import tailwindPostcss from "@tailwindcss/postcss";
import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import { firstNonCommentLine } from "../../../../scripts/verify/shadcn-config-guardrails.mjs";

// UI SDK (`@ui-sdk/*`) complements Base UI. These checks hold the integration
// contract in packages/ui/AGENTS.md: exact pins owned by @asym/ui, one shared
// runtime, apps consuming narrow @asym/ui wrappers, no optional `web.css`, and
// the SDK's injected `ui-sdk` cascade layer ranked below Core's styles.

const repoRoot = path.resolve(import.meta.dirname, "../../../..");
const uiManifestPath = path.join(repoRoot, "packages/ui/package.json");
const uiRequire = createRequire(uiManifestPath);
const dashboards = ["apps/admin", "apps/donor", "apps/missionary"] as const;
const sdkPackages = ["@ui-sdk/core", "@ui-sdk/react"] as const;

const dependencies = z.record(z.string(), z.string());

const workspaceManifest = z.object({
  dependencies: dependencies.optional(),
  devDependencies: dependencies.optional(),
  peerDependencies: dependencies.optional(),
  optionalDependencies: dependencies.optional(),
});

const readJson = (file: string) =>
  z
    .json()
    .parse(JSON.parse(readFileSync(path.resolve(repoRoot, file), "utf-8")));

// Tracked plus untracked, not ignored: a new file is checked before staging.
const trackedFiles = (...pathspecs: string[]) =>
  execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ...pathspecs,
    ],
    { cwd: repoRoot, encoding: "utf-8" },
  )
    .split("\0")
    .filter((file) => file !== "" && existsSync(path.join(repoRoot, file)));

const importsSdk = (source: string) =>
  /from\s+["']@ui-sdk\/|import\s*\(\s*["']@ui-sdk\/|require\(\s*["']@ui-sdk\//.test(
    source,
  );

describe("UI SDK integration in @asym/ui", () => {
  it("is declared only by packages/ui, exactly pinned to one installed release", () => {
    const manifest = workspaceManifest
      .required({ dependencies: true, peerDependencies: true })
      .parse(readJson("packages/ui/package.json"));

    const pins = sdkPackages.map((name) => manifest.dependencies[name]);
    expect(pins[0]).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/);
    expect(pins[1]).toBe(pins[0]);

    for (const name of sdkPackages) {
      expect(
        z
          .object({ version: z.string() })
          .parse(readJson(uiRequire.resolve(`${name}/package.json`))).version,
      ).toBe(pins[0]);
    }

    const declaringWorkspaces = trackedFiles(
      "package.json",
      "apps/*/package.json",
      "packages/*/package.json",
      "tooling/*/package.json",
    ).filter((file) => {
      const workspace = workspaceManifest.parse(readJson(file));

      const fields: (keyof typeof workspace)[] = [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies",
      ];

      return sdkPackages.some((name) =>
        fields.some((field) => workspace[field]?.[name] !== undefined),
      );
    });

    expect(declaringWorkspaces).toEqual(["packages/ui/package.json"]);

    // UI SDK requires React 19; the shared package must not advertise 18.
    expect(manifest.peerDependencies.react).toBe("^19.0.0");
    expect(manifest.peerDependencies["react-dom"]).toBe("^19.0.0");
  });

  it("shares one physical SDK core and one React with every dashboard", () => {
    const reactAdapter = uiRequire.resolve("@ui-sdk/react/package.json");

    const coreFromUi = realpathSync(
      uiRequire.resolve("@ui-sdk/core/package.json"),
    );

    const coreFromAdapter = realpathSync(
      createRequire(reactAdapter).resolve("@ui-sdk/core/package.json"),
    );

    expect(coreFromAdapter).toBe(coreFromUi);

    const reactFromAdapter = realpathSync(
      createRequire(reactAdapter).resolve("react/package.json"),
    );

    for (const app of dashboards) {
      const appRequire = createRequire(
        path.join(repoRoot, app, "package.json"),
      );

      expect(realpathSync(appRequire.resolve("react/package.json")), app).toBe(
        reactFromAdapter,
      );
    }
  });

  it("reaches every dashboard through the narrow @asym/ui primitive export", () => {
    const ratingWrapper = realpathSync(
      path.join(repoRoot, "packages/ui/components/primitives/rating.tsx"),
    );

    for (const app of dashboards) {
      const appRequire = createRequire(
        path.join(repoRoot, app, "package.json"),
      );

      expect(
        realpathSync(
          appRequire.resolve("@asym/ui/components/primitives/rating"),
        ),
        app,
      ).toBe(ratingWrapper);
    }

    // Every SDK wrapper is a primitive with its own export, never re-exported
    // by a barrel, so `optimizePackageImports` barrel imports stay SDK-free.
    const wrappers = trackedFiles("packages/ui")
      .filter((file) =>
        importsSdk(readFileSync(path.join(repoRoot, file), "utf-8")),
      )
      .filter((file) => /\.(?:[cm]?[jt]sx?)$/.test(file));

    expect(wrappers).toContain("packages/ui/components/primitives/rating.tsx");

    for (const wrapper of wrappers) {
      expect(wrapper).toMatch(
        /^packages\/ui\/components\/primitives\/[^/]+\.tsx$/,
      );
    }

    for (const barrel of [
      "packages/ui/index.ts",
      "packages/ui/components/primitives/index.ts",
      "packages/ui/components/shadcn/index.ts",
      "packages/ui/hooks/index.ts",
      "packages/ui/lib/index.ts",
    ]) {
      const source = readFileSync(path.join(repoRoot, barrel), "utf-8");
      expect(importsSdk(source), barrel).toBe(false);

      for (const wrapper of wrappers) {
        const name = path.basename(wrapper, ".tsx");
        expect(source, `${barrel} re-exports ${name}`).not.toMatch(
          new RegExp(`["'](?:\\./|.*/primitives/)${name}["']`),
        );
      }
    }
  });

  it("loads the agent bridge's SDK entry only on demand, and mounts it once per Mission Control document", () => {
    const bridge = readFileSync(
      path.join(repoRoot, "packages/ui/components/primitives/agent-bridge.tsx"),
      "utf-8",
    );

    // A static value import would put the agent entry in every shell bundle.
    const staticImports = [
      ...bridge.matchAll(
        /^import\s+(?!type\b)[^;]*?from\s+["'](@ui-sdk\/[^"']+)["']/gms,
      ),
    ].map((match) => match[1]);

    expect(staticImports).toEqual([]);
    expect(bridge).toMatch(/import\(\s*["']@ui-sdk\/react\/agent["']\s*\)/);

    // Only Mission Control renders UI SDK-backed controls, so only it mounts
    // the bridge; a bridge elsewhere would offer agents tools that see nothing.
    // Each of its documents mounts one: the shell for the (app) routes, and
    // the Payload layout for Web Studio, which renders outside that shell.
    const mounts = trackedFiles("apps")
      .filter((file) => /\.(?:[cm]?[jt]sx?)$/.test(file))
      .filter((file) =>
        /<AgentBridge\b/.test(readFileSync(path.join(repoRoot, file), "utf-8")),
      );

    expect(mounts).toEqual([
      "apps/admin/app/(payload)/layout.tsx",
      "apps/admin/app/mc-shell.tsx",
    ]);

    // Web Studio's bridge sits in the layout every Web Studio page renders,
    // not in a branch that depends on its database.
    const payloadLayout = readFileSync(
      path.join(repoRoot, "apps/admin/app/(payload)/layout.tsx"),
      "utf-8",
    );

    const layoutBody = payloadLayout.slice(
      payloadLayout.indexOf("export default async function PayloadLayout"),
      payloadLayout.indexOf("async function PayloadEmbeddedLayout"),
    );

    expect(layoutBody).toContain(
      "<AgentBridge allow={WEB_STUDIO_AGENT_PERMISSIONS} />",
    );
  });

  it("keeps SDK imports inside packages/ui and never loads the optional stylesheet", () => {
    const sourceFiles = trackedFiles("apps", "packages").filter((file) =>
      /\.(?:[cm]?[jt]sx?|css)$/.test(file),
    );

    const appImports = sourceFiles.filter(
      (file) =>
        file.startsWith("apps/") &&
        importsSdk(readFileSync(path.join(repoRoot, file), "utf-8")),
    );

    expect(appImports).toEqual([]);

    const optionalStylesheet = sourceFiles.filter((file) =>
      /@ui-sdk\/core\/(?:dist\/)?web\.css/.test(
        readFileSync(path.join(repoRoot, file), "utf-8"),
      ),
    );

    expect(optionalStylesheet).toEqual([]);
  });
});

describe("UI SDK cascade layer", () => {
  it("is named before Tailwind in the shared global stylesheet", () => {
    const globals = readFileSync(
      path.join(repoRoot, "packages/ui/styles/globals.css"),
      "utf-8",
    );

    const firstLine = z
      .function({ input: [z.string()], output: z.string() })
      .parse(firstNonCommentLine);

    expect(firstLine(globals)).toBe("@layer ui-sdk;");

    const statements = globals
      .replaceAll(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

    expect(statements.slice(0, 2)).toEqual([
      "@layer ui-sdk;",
      '@import "tailwindcss";',
    ]);
  });

  it("ranks below Tailwind's layers in admin's explicit layer order", () => {
    const order = readFileSync(
      path.join(repoRoot, "apps/admin/app/css-layer-order.css"),
      "utf-8",
    );

    const names = (/@layer\s+([^;]+);/.exec(order)?.[1] ?? "")
      .split(",")
      .map((name) => name.trim());

    const rank = (name: string) => names.indexOf(name);
    expect(rank("ui-sdk")).toBeGreaterThan(-1);

    for (const later of ["theme", "base", "components", "utilities"]) {
      expect(rank("ui-sdk"), later).toBeLessThan(rank(later));
    }
  });

  it("compiles to the lowest styled layer of the shared stylesheet", async () => {
    const rootRequire = createRequire(path.join(repoRoot, "package.json"));

    const loadPostcss = createRequire(
      rootRequire.resolve("@tailwindcss/postcss"),
    );

    const postcss = z
      .function({ input: [z.array(z.unknown())] })
      .parse(loadPostcss("postcss"));

    const stylesheet = path.join(repoRoot, "packages/ui/styles/globals.css");

    const processor = postcss([
      tailwindPostcss({ base: repoRoot, optimize: false }),
    ]);

    const { process: processCss } = z
      .object({
        process: z.function({
          input: [z.string(), z.strictObject({ from: z.string() })],
        }),
      })
      .parse(processor);

    const result: unknown = await processCss.call(
      processor,
      readFileSync(stylesheet, "utf-8"),
      { from: stylesheet },
    );

    const { css } = z.object({ css: z.string() }).parse(result);
    const declaredOrder: string[] = [];

    for (const match of css.matchAll(
      /@layer\s+([\w-]+(?:\s*,\s*[\w-]+)*)\s*;/g,
    )) {
      const layers = match[1];
      assert.isDefined(layers);

      for (const name of layers.split(",").map((part) => part.trim())) {
        if (!declaredOrder.includes(name)) {
          declaredOrder.push(name);
        }
      }
    }

    // Tailwind hoists only its `properties` fallback layer (custom-property
    // initial values) above the first statement.
    expect(declaredOrder.slice(0, 6)).toEqual([
      "properties",
      "ui-sdk",
      "theme",
      "base",
      "components",
      "utilities",
    ]);
  });
});
