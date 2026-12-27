import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

const repoRoot = process.cwd();
const sourceExtensions = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs"]);

const bannedAppPatterns = [
  /@asym\/api\/crm\/client/,
  /packages\/api\/src\/crm\/client/,
  /TWENTY_API_KEY/,
  /TWENTY_WEBHOOK_SECRET/,
  /NEXT_PUBLIC_TWENTY_/,
];

function readRepoFile(relativePath: string) {
  return readFileSync(path.join(repoRoot, relativePath), "utf-8");
}

function collectSourceFiles(directoryPath: string): string[] {
  if (!statSync(directoryPath, { throwIfNoEntry: false })?.isDirectory()) {
    return [];
  }

  return readdirSync(directoryPath, { withFileTypes: true }).flatMap(
    (entry) => {
      const entryPath = path.join(directoryPath, entry.name);

      if (entry.isDirectory()) {
        if (entry.name === ".next" || entry.name === "node_modules") {
          return [];
        }

        return collectSourceFiles(entryPath);
      }

      if (!entry.isFile() || !sourceExtensions.has(path.extname(entry.name))) {
        return [];
      }

      return [entryPath];
    },
  );
}

describe("Twenty CRM package and app boundary", () => {
  it("exports Asym CRM notes and relationships without a raw CRM client", () => {
    const packageJson = z
      .object({ exports: z.record(z.string(), z.unknown()) })
      .parse(JSON.parse(readRepoFile("packages/api/package.json")));

    expect(packageJson.exports["./crm"]).toBe("./src/crm/index.ts");
    expect(packageJson.exports["./admin/crm/notes"]).toBe(
      "./src/admin/crm/notes/index.ts",
    );
    expect(packageJson.exports["./admin/crm/relationships"]).toBe(
      "./src/admin/crm/relationships/index.ts",
    );

    expect(
      Object.keys(packageJson.exports).filter((exportPath) =>
        exportPath.includes("crm/client"),
      ),
    ).toEqual([]);
  });

  it("keeps app source from importing raw Twenty clients or server-only secrets", () => {
    const violations = collectSourceFiles(path.join(repoRoot, "apps"))
      .flatMap((filePath) => {
        const source = readFileSync(filePath, "utf-8");

        return bannedAppPatterns.flatMap((pattern) =>
          pattern.test(source)
            ? [`${path.relative(repoRoot, filePath)} matched ${pattern.source}`]
            : [],
        );
      })
      .sort();

    expect(violations).toEqual([]);
  });

  it("keeps the Mission Control notes route as a thin API re-export", () => {
    expect(
      readRepoFile("apps/admin/app/api/admin/crm/notes/route.ts").trim(),
    ).toBe('export { GET, POST } from "@asym/api/admin/crm/notes";');
  });

  it("keeps the Mission Control relationships route as a thin API re-export", () => {
    expect(
      readRepoFile(
        "apps/admin/app/api/admin/crm/relationships/route.ts",
      ).trim(),
    ).toBe('export { GET } from "@asym/api/admin/crm/relationships";');
  });

  it("keeps CRM records as a thin API re-export", () => {
    expect(
      readRepoFile("apps/admin/app/api/admin/crm/records/route.ts").trim(),
    ).toBe('export { GET } from "@asym/api/admin/crm";');
  });

  it("enforces the raw Twenty client import boundary in Oxlint and the verifier", () => {
    const oxlintConfig = readRepoFile("oxlint.config.mts");
    expect(oxlintConfig).toMatch(/@asym\/api\/crm\/client/);
    expect(oxlintConfig).toMatch(/twentyClient/);
    expect(readRepoFile("scripts/verify/data-boundary-check.mjs")).toMatch(
      /TWENTY_API_KEY/,
    );
    expect(readRepoFile("scripts/verify/data-boundary-check.mjs")).toMatch(
      /NEXT_PUBLIC_TWENTY_/,
    );
    expect(readRepoFile("scripts/verify/data-boundary-check.mjs")).toContain(
      "collectRetiredTwentyRuntimeViolations",
    );
  });
});
