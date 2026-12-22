import path from "node:path";

import { ESLint } from "eslint";
import { assert, describe, expect, it } from "vitest";

import {
  primitiveFiles,
  uiWorkspaces,
} from "../../../tooling/eslint-config/design-system.mjs";

const root = process.cwd();
const uiConfig = path.join(root, "tooling/quality/eslint-ui.config.mjs");

async function lint(eslint: ESLint, source: string, filePath: string) {
  const [result] = await eslint.lintText(source, { filePath });
  assert.isDefined(result, filePath);
  expect(result.fatalErrorCount).toBe(0);

  return result;
}

function compareRuleIds(a: string | null, b: string | null) {
  const left = String(a);
  const right = String(b);

  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}

describe("Core design-system lint", () => {
  it("excludes the generated Payload import map without exempting authored CMS modules", async () => {
    const generated = path.join(
      root,
      "apps/admin/app/(payload)/web-studio/importMap.js",
    );

    const authored = path.join(
      root,
      "apps/admin/src/cms-ui/web-studio/generated-boundary-probe.tsx",
    );

    for (const cwd of [root, path.join(root, "apps/admin")]) {
      const eslint = new ESLint({ cwd, overrideConfigFile: uiConfig });
      await expect(eslint.isPathIgnored(generated)).resolves.toBe(true);
      const config: unknown = await eslint.calculateConfigForFile(authored);
      expect(config).toHaveProperty("rules.shadcn/no-restyle[0]", 2);
    }
  });

  it("accepts existing motion token references and the pinned-table border seam only in its implementation", async () => {
    const eslint = new ESLint({
      cwd: root,
      overrideConfigFile: uiConfig,
      overrideConfig: {
        languageOptions: { parserOptions: { projectService: false } },
      },
    });

    const code =
      'export const Example = () => <div className="ease-[var(--ease-out-soft)] shadow-[1px_0_0_0_var(--color-border)] shadow-[-1px_0_0_0_var(--color-border)]" />;';

    const table = await lint(
      eslint,
      code,
      "packages/ui/components/shadcn/data-table/data-table-responsive-chrome.tsx",
    );

    expect(
      table.messages.filter((message) => message.ruleId?.startsWith("shadcn/")),
    ).toEqual([]);

    const consumer = await lint(
      eslint,
      code,
      "apps/donor/components/new-consumer.tsx",
    );

    expect(
      consumer.messages.filter(
        (message) => message.ruleId === "shadcn/no-arbitrary-values",
      ),
    ).toHaveLength(2);
  });

  it.each(uiWorkspaces)(
    "keeps root and %s workspace decisions equivalent without erasing the parser or import boundary",
    async (workspace) => {
      const filePath = path.join(
        root,
        workspace,
        "components/new-consumer.tsx",
      );

      const source =
        'import { Button } from "@asym/ui/components/shadcn/button"; import forbidden from "../../apps/admin/private"; export const Example = () => <Button className="p-8 bg-zinc-500" />;';

      const decisions = [];

      for (const cwd of [root, path.join(root, workspace)]) {
        const eslint = new ESLint({
          cwd,
          overrideConfigFile: uiConfig,
          overrideConfig: {
            languageOptions: { parserOptions: { projectService: false } },
          },
        });

        const config: unknown = await eslint.calculateConfigForFile(filePath);
        expect(config).toHaveProperty(
          "languageOptions.parser.meta.name",
          expect.stringContaining("typescript-eslint"),
        );
        const result = await lint(eslint, source, filePath);
        decisions.push(
          result.messages
            .filter((message) => message.ruleId?.startsWith("shadcn/"))
            .map(({ ruleId, severity, line, column }) => ({
              ruleId,
              severity,
              line,
              column,
            })),
        );
      }

      assert.isDefined(decisions[0]);
      expect(decisions[0]).toEqual(decisions[1]);
      expect(decisions[0].length).toBeGreaterThan(0);
    },
  );

  it("enforces the shared design system on the operator Console from the root and lint-staged config", async () => {
    expect(uiWorkspaces).toContain("apps/factory-console");
    const eslint = new ESLint({ cwd: root, overrideConfigFile: uiConfig });

    const config: unknown = await eslint.calculateConfigForFile(
      path.join(root, "apps/factory-console/src/components/console.tsx"),
    );

    for (const name of [
      "no-restyle",
      "no-raw-colors",
      "no-arbitrary-values",
      "no-inline-styles",
      "no-unknown-classes",
      "require-static-classes",
    ]) {
      expect(config).toHaveProperty(`rules.shadcn/${name}[0]`, 2);
    }
  });

  it("does not grant new shared feature files primitive authoring privileges", async () => {
    const eslint = new ESLint({ cwd: root, overrideConfigFile: uiConfig });

    for (const file of [
      "components/dashboard/new-card.tsx",
      "components/shadcn/new-feature.tsx",
      "components/studio/ReactEmailEditor.tsx",
    ]) {
      const config: unknown = await eslint.calculateConfigForFile(
        path.join(root, "packages/ui", file),
      );

      for (const name of [
        "no-restyle",
        "require-static-classes",
        "no-inline-styles",
      ]) {
        expect(config).toHaveProperty(`rules.shadcn/${name}[0]`, 2);
      }
    }

    for (const file of primitiveFiles) {
      const config: unknown = await eslint.calculateConfigForFile(
        path.join(root, "packages/ui", file),
      );

      expect(config).toHaveProperty("rules.shadcn/no-restyle[0]", 0);

      for (const name of [
        "no-raw-colors",
        "no-arbitrary-values",
        "no-inline-styles",
        "no-unknown-classes",
      ]) {
        expect(config).toHaveProperty(`rules.shadcn/${name}[0]`, 2);
      }
    }
  });

  it("does not apply web styling to backend and email output", async () => {
    const eslint = new ESLint({ cwd: root, overrideConfigFile: uiConfig });

    for (const file of [
      "packages/api/src/example.ts",
      "packages/email/templates/example.tsx",
      "packages/lib/cms/public-page-renderer.tsx",
    ]) {
      const config: unknown = await eslint.calculateConfigForFile(
        path.join(root, file),
      );

      expect(config).not.toHaveProperty("rules.shadcn/no-inline-styles");
    }
  });

  it("distinguishes component placement, container composition, and owned controls", async () => {
    const eslint = new ESLint({
      cwd: root,
      overrideConfigFile: uiConfig,
      overrideConfig: {
        languageOptions: { parserOptions: { projectService: false } },
      },
    });

    const result = await lint(
      eslint,
      `
      import { Button } from "@asym/ui/components/shadcn/button";
      import { CardContent, CardTitle } from "@asym/ui/components/shadcn/card";
      import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
      export const Example = () => <>
        <CardContent className="p-4 gap-2 flex h-full" />
        <CardTitle className="text-sm font-medium" />
        <Skeleton className="size-8 rounded-full" />
        <Button className="w-full mt-4" size="sm" />
        <Button className="h-8 active:scale-95 focus-visible:ring-0" />
      </>;
    `,
      "apps/donor/app/design-system-probe.tsx",
    );

    const messages = result.messages.filter((m) =>
      m.ruleId?.startsWith("shadcn/"),
    );

    expect(messages).toHaveLength(3);
    expect(
      messages.every(
        (m) =>
          m.ruleId === "shadcn/no-restyle" && m.message.includes("<Button>"),
      ),
    ).toBe(true);
  });

  it("keeps token and class checks inside explicit primitive authoring files", async () => {
    const eslint = new ESLint({
      cwd: root,
      overrideConfigFile: uiConfig,
      overrideConfig: {
        languageOptions: { parserOptions: { projectService: false } },
      },
    });

    const result = await lint(
      eslint,
      `
      import { Button } from "@asym/ui/components/shadcn/button";
      export const Example = () => <Button className={buttonVariants()} />;
      export const Invalid = () => <div className="bg-zinc-500 hovr:flex p-[13px]" />;
      export const Focus = () => <div className="focus-visible:ring-[3px] press-feedback" />;
    `,
      "packages/ui/components/shadcn/button-component.tsx",
    );

    expect(
      result.messages
        .filter((m) => m.ruleId?.startsWith("shadcn/"))
        .map((m) => m.ruleId)
        .sort(compareRuleIds),
    ).toEqual([
      "shadcn/no-arbitrary-values",
      "shadcn/no-raw-colors",
      "shadcn/no-unknown-classes",
    ]);
  });

  it("checks all six rules with the real theme, while accepting semantic classes", async () => {
    const eslint = new ESLint({
      cwd: root,
      overrideConfigFile: uiConfig,
      overrideConfig: {
        languageOptions: { parserOptions: { projectService: false } },
      },
    });

    const result = await lint(
      eslint,
      `
      import { Button } from "@asym/ui/components/shadcn/button";
      const opaque = getClasses();
      export const Example = () => <>
        <Button className="p-8" />
        <Button className={opaque} />
        <div className="bg-not-a-core-token p-[13px] hovr:flex" style={{ width: 13 }} />
      </>;
    `,
      path.join(root, "apps/donor/app/design-system-probe.tsx"),
    );

    expect(
      [
        ...new Set(
          result.messages
            .filter((m) => m.ruleId?.startsWith("shadcn/"))
            .map((m) => m.ruleId),
        ),
      ].sort(compareRuleIds),
    ).toEqual([
      "shadcn/no-arbitrary-values",
      "shadcn/no-inline-styles",
      "shadcn/no-raw-colors",
      "shadcn/no-restyle",
      "shadcn/no-unknown-classes",
      "shadcn/require-static-classes",
    ]);

    const positive = await lint(
      eslint,
      `
      import { Button } from "@asym/ui/components/shadcn/button";
      export const Example = () => <div className="bg-background text-muted-foreground prose press-feedback animate-accordion-down data-open:flex">
        <Button variant="outline" size="icon-xs" className="mt-4" />
      </div>;
    `,
      path.join(root, "apps/donor/app/design-system-probe.tsx"),
    );

    expect(
      positive.messages.filter((m) => m.ruleId?.startsWith("shadcn/")),
    ).toEqual([]);
  });

  it("protects the real shared Button in the donor workspace", async () => {
    const eslint = new ESLint({
      cwd: root,
      overrideConfigFile: uiConfig,
      overrideConfig: {
        languageOptions: { parserOptions: { projectService: false } },
      },
    });

    const result = await lint(
      eslint,
      'import { Button } from "@asym/ui/components/shadcn/button"; export const Example = () => <Button className="p-8" />;',
      path.join(root, "apps/donor/app/design-system-probe.tsx"),
    );

    expect(
      result.messages.filter((m) => m.ruleId === "shadcn/no-restyle"),
    ).toEqual([expect.objectContaining({ severity: 2 })]);
  });
});
