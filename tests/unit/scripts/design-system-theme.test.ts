import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import tailwindPostcss from "@tailwindcss/postcss";
import { ESLint } from "eslint";
import { assert, describe, expect, it } from "vitest";
import { z } from "zod";
import postcss from "../../../apps/admin/node_modules/postcss";

function compareRuleIds(a: string | null, b: string | null) {
  const left = String(a);
  const right = String(b);

  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}

const root = process.cwd();
const uiConfig = path.join(root, "tooling/quality/eslint-ui.config.mjs");
const rootRequire = createRequire(path.join(root, "package.json"));

// PostCSS is owned by the declared Tailwind PostCSS plugin, not a new root dependency.
const pluginRequire = createRequire(
  rootRequire.resolve("@tailwindcss/postcss"),
);

assert.strictEqual(pluginRequire("postcss"), postcss);

const toolingRequire = createRequire(
  path.join(root, "tooling/eslint-config/package.json"),
);

// Diagnostic-only use of the documented experimental API. Pin its shape to the
// vetted package; normal lint execution uses ESLint and never imports `project`.
const { project } =
  await import("../../../tooling/eslint-config/node_modules/@shadcn/lint");

const workspaces = [
  "apps/admin",
  "apps/donor",
  "apps/missionary",
  "apps/factory-console",
  "packages/ui",
  "packages/missionary",
];

// The operator Console keeps its App Router under src/app.
const appRouterRoot = (workspace: string) =>
  workspace === "apps/factory-console" ? "src/app" : "app";

function fixturePath(workspace: string) {
  return path.join(
    root,
    workspace,
    workspace.startsWith("apps/")
      ? `${appRouterRoot(workspace)}/design-system-theme-probe.tsx`
      : "components/design-system-theme-probe.tsx",
  );
}

async function compileStylesheet(
  filename: string,
  css: string,
): Promise<string> {
  const result = await postcss([
    tailwindPostcss({ base: root, optimize: false }),
  ]).process(css, { from: filename });

  return result.css;
}

describe("Core shared theme discovery", () => {
  it("pins the diagnostic API to the vetted release", () => {
    expect(
      z
        .object({ version: z.string() })
        .parse(toolingRequire("@shadcn/lint/package.json")).version,
    ).toBe("0.2.3");
  });

  it.each(workspaces)("discovers shared semantic tokens in %s", (workspace) => {
    const filename = fixturePath(workspace);
    expect(project.themeFileFor(filename)).not.toBeNull();
    const tokens = project.colorTokensFor(filename);

    assert.isNotNull(tokens);
    expect(tokens).toHaveProperty("has", expect.any(Function));
    const expectedTokens = new Set<string>();

    const theme = postcss.parse(
      readFileSync(path.join(root, "packages/ui/styles/globals.css"), "utf-8"),
    );

    theme.walkAtRules(
      "theme",
      (rule: {
        walkDecls: (
          visit: (declaration: { prop: string; value: string }) => void,
        ) => void;
      }) => {
        rule.walkDecls(({ prop, value }) => {
          if (
            prop.startsWith("--color-") &&
            value !== "initial" &&
            !prop.includes("*")
          ) {
            expectedTokens.add(prop.slice("--color-".length));
          }
        });
      },
    );
    expect(expectedTokens.has("primary")).toBe(true);

    for (const token of expectedTokens) {
      expect(tokens.has(token), `${workspace}: missing ${token}`).toBe(true);
    }

    expect(tokens.has("zinc-500")).toBe(false);
  });

  it.each(workspaces)(
    "uses the real Tailwind theme in %s",
    async (workspace) => {
      const eslint = new ESLint({
        cwd: root,
        overrideConfigFile: uiConfig,
        overrideConfig: {
          languageOptions: { parserOptions: { projectService: false } },
        },
      });

      const [valid] = await eslint.lintText(
        'export const Probe = () => <div className="bg-primary text-muted-foreground prose press-feedback animate-accordion-down data-open:flex rounded-lg font-sans" />;',
        { filePath: fixturePath(workspace) },
      );

      assert.isDefined(valid);

      expect(
        valid.messages.filter((message) =>
          message.ruleId?.startsWith("shadcn/"),
        ),
      ).toEqual([]);

      const [invalid] = await eslint.lintText(
        'export const Probe = () => <div className="bg-missing-core-token hovr:flex" />;',
        { filePath: fixturePath(workspace) },
      );

      assert.isDefined(invalid);

      expect(
        invalid.messages
          .filter((message) => message.ruleId?.startsWith("shadcn/"))
          .map((message) => message.ruleId)
          .sort(compareRuleIds),
      ).toEqual(["shadcn/no-raw-colors", "shadcn/no-unknown-classes"]);
    },
  );

  it("reads Core radius values instead of silently falling back to Tailwind defaults", async () => {
    const eslint = new ESLint({
      cwd: root,
      overrideConfigFile: uiConfig,
      overrideConfig: {
        languageOptions: { parserOptions: { projectService: false } },
      },
    });

    const [result] = await eslint.lintText(
      'export const Probe = () => <div className="rounded-[16px] rounded-[12px] text-[14px]" />;',
      { filePath: fixturePath("apps/donor") },
    );

    assert.isDefined(result);

    const messages = result.messages
      .filter((message) => message.ruleId === "shadcn/no-arbitrary-values")
      .map((message) => message.message);

    expect(messages).toEqual([
      expect.stringContaining('Use "rounded-lg" instead (same value'),
      expect.stringContaining('Use "rounded-sm" instead (same value'),
      expect.stringContaining('Use "text-sm" instead (same value'),
    ]);
  });

  it("preserves generated CSS when moving source directives or re-exporting the shared theme", async () => {
    const sharedFile = path.join(root, "packages/ui/styles/globals.css");
    const shared = readFileSync(sharedFile, "utf-8");

    const sourceLines = shared
      .split("\n")
      .filter((line) => line.startsWith("@source "));

    const beforeRelocation = shared
      .split("\n")
      .filter((line) => !line.startsWith("@source "))
      .join("\n")
      .replace(
        "@custom-variant dark",
        `${sourceLines.join("\n")}\n@custom-variant dark`,
      );

    await expect(compileStylesheet(sharedFile, shared)).resolves.toBe(
      await compileStylesheet(sharedFile, beforeRelocation),
    );

    const missionaryFile = path.join(root, "apps/missionary/app/globals.css");
    const missionary = readFileSync(missionaryFile, "utf-8");

    const directImport = missionary.replace(
      "@asym/missionary/styles.css",
      "@asym/ui/styles/globals.css",
    );

    await expect(compileStylesheet(missionaryFile, missionary)).resolves.toBe(
      await compileStylesheet(missionaryFile, directImport),
    );
  }, 60_000);

  it("keeps the missionary stylesheet as a re-export of the actual shared theme", () => {
    const css = readFileSync(
      path.join(root, "packages/missionary/styles.css"),
      "utf-8",
    );

    expect(css.replaceAll(/\/\*[\s\S]*?\*\//g, "").trim()).toBe(
      '@import "@asym/ui/styles/globals.css";',
    );

    const app = readFileSync(
      path.join(root, "apps/missionary/app/globals.css"),
      "utf-8",
    );

    expect(app).toContain('@import "@asym/missionary/styles.css";');
    expect(app).not.toContain('@import "@asym/ui/styles/globals.css";');
  });
});
