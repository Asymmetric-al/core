import { z } from "zod";
import { readFileSync } from "node:fs";

import { globSync } from "glob";
import {
  ScriptKind,
  ScriptTarget,
  createSourceFile,
  forEachChild,
  isCallExpression,
  isIdentifier,
  isPropertyAccessExpression,
  isStringLiteralLike,
} from "typescript";
import { describe, expect, it } from "vitest";

import type { Node } from "typescript";

const root = new URL("../../../", import.meta.url);

function readRepoFile(path: string) {
  return readFileSync(new URL(path, root), "utf-8");
}

function sourceFiles() {
  return globSync("{apps,packages}/**/*.{ts,tsx}", {
    cwd: root,
    nodir: true,
    windowsPathsNoEscape: true,
    ignore: [
      "**/.next/**",
      "**/coverage/**",
      "**/dist/**",
      "**/node_modules/**",
    ],
  })
    .map((path) => path.replaceAll("\\", "/"))
    .sort();
}

function sourceComponentFiles() {
  return globSync("{apps,packages}/**/*.tsx", {
    cwd: root,
    nodir: true,
    windowsPathsNoEscape: true,
    ignore: [
      "**/.next/**",
      "**/coverage/**",
      "**/dist/**",
      "**/node_modules/**",
    ],
  })
    .map((path) => path.replaceAll("\\", "/"))
    .sort();
}

function blankWindowOpenCalls() {
  const calls: {
    features: string | null;
    line: number;
    path: string;
  }[] = [];

  for (const path of sourceFiles()) {
    const source = readRepoFile(path);

    if (!source.includes("_blank")) {
      continue;
    }

    const sourceFile = createSourceFile(
      path,
      source,
      ScriptTarget.Latest,
      true,
      path.endsWith(".tsx") ? ScriptKind.TSX : ScriptKind.TS,
    );

    const visit = (node: Node) => {
      if (
        isCallExpression(node) &&
        isPropertyAccessExpression(node.expression) &&
        isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "window" &&
        node.expression.name.text === "open"
      ) {
        const [, target, features] = node.arguments;

        if (target && isStringLiteralLike(target) && target.text === "_blank") {
          const { line } = sourceFile.getLineAndCharacterOfPosition(
            node.getStart(sourceFile),
          );

          calls.push({
            features:
              features && isStringLiteralLike(features) ? features.text : null,
            line: line + 1,
            path,
          });
        }
      }

      forEachChild(node, visit);
    };

    visit(sourceFile);
  }

  return calls;
}

const doctorConfig = z.object({
  ignore: z.object({ rules: z.array(z.string()).optional() }).optional(),
});

describe("React Doctor config contracts", () => {
  it("does not keep react/no-danger globally ignored when first-party source has no runtime dangerous HTML assignments", () => {
    const config = doctorConfig.parse(
      JSON.parse(readRepoFile("doctor.config.json")),
    );

    const dangerousHtmlAssignments = sourceFiles().filter((path) => {
      const source = readRepoFile(path);

      return /dangerouslySetInnerHTML\s*=/.test(source);
    });

    expect(dangerousHtmlAssignments).toEqual([]);
    expect(config.ignore?.rules ?? []).not.toContain("react/no-danger");
  });

  it("keeps the only raw img usage limited to the documented Tiptap NodeView exception", () => {
    const rawImgFiles = sourceComponentFiles().filter((path) => {
      const source = readRepoFile(path);

      return /<img\b/.test(source);
    });

    expect(rawImgFiles).toEqual([
      "packages/ui/components/shadcn/rich-text-editor/image-node-view.tsx",
    ]);

    const imageViewSource = readRepoFile(z.string().parse(rawImgFiles[0]));
    expect(imageViewSource).toContain(
      "Intentional raw img: TipTap needs a DOM ref",
    );
  });

  it("protects every first-party _blank window.open from opener access", () => {
    const calls = blankWindowOpenCalls();

    const unprotectedCalls = calls.filter(({ features }) => {
      const featureSet = new Set(
        (features ?? "").split(",").map((feature) => feature.trim()),
      );

      return !featureSet.has("noopener") || !featureSet.has("noreferrer");
    });

    expect(calls.length).toBeGreaterThan(0);
    expect(unprotectedCalls).toEqual([]);
  });

  it("keeps the rules that the first-party source passes out of the ignore list", () => {
    const config = doctorConfig.parse(
      JSON.parse(readRepoFile("doctor.config.json")),
    );

    expect(config.ignore?.rules ?? []).not.toContain(
      "react-doctor/no-high-complexity-react-function",
    );
    expect(config.ignore?.rules ?? []).not.toContain(
      "react-doctor/only-export-components",
    );
    expect(config.ignore?.rules ?? []).not.toContain(
      "react-doctor/duplicate-jsx-subtree",
    );
  });

  it("reads portal and task answers through the shared JSON helpers", () => {
    const remainingPortalFiles = [
      "packages/database/collections/admin-locations.ts",
      "packages/database/hooks/admin-locations.ts",
      "packages/database/hooks/donor-portal.ts",
      "packages/database/hooks/member-care.ts",
      "packages/database/hooks/missionary-portal.ts",
    ];

    for (const path of remainingPortalFiles) {
      const source = readRepoFile(path);
      expect(source).not.toMatch(/async function parseJsonResponse/);
      expect(source).toContain('from "../http/parse-json-response"');
    }

    const tasks = readRepoFile("packages/lib/hooks/use-tasks.ts");
    expect(tasks).not.toMatch(/async function parseJsonResponse/);
    expect(tasks).not.toContain("parseJsonResponse");
    expect(tasks).toContain("fetchJsonResult");
    expect(tasks).toContain('from "../http/fetch-result"');
  });

  it("does not let packages/database import @asym/lib", () => {
    const databaseLibImports = sourceFiles().filter((path) => {
      if (!path.startsWith("packages/database/")) {
        return false;
      }

      return /(?:from|import)\s*\(?\s*["']@asym\/lib/.test(readRepoFile(path));
    });

    expect(databaseLibImports).toEqual([]);
  });
});
