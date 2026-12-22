import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const PACKAGE = "packages/ontology";

const Manifest = z.object({
  dependencies: z.record(z.string(), z.string()).optional(),
  optionalDependencies: z.record(z.string(), z.string()).optional(),
  peerDependencies: z.record(z.string(), z.string()).optional(),
});

function importsFromOutside(source: string): string[] {
  return ts
    .preProcessFile(source, true, true)
    .importedFiles.map(({ fileName }) => fileName)
    .filter((specifier) => !/^\.\/(?!.*\.\.)/.test(specifier));
}

const sources = execFileSync(
  "git",
  [
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    `${PACKAGE}/src`,
  ],
  { encoding: "utf-8" },
)
  .split("\n")
  .filter(Boolean);

describe("@asym/ontology stands alone", () => {
  it("depends on nothing at runtime", () => {
    const manifest = Manifest.parse(
      JSON.parse(readFileSync(`${PACKAGE}/package.json`, "utf-8")),
    );

    expect(manifest).toEqual({});
  });

  it("imports only its own files", () => {
    expect(sources).toContain(`${PACKAGE}/src/index.ts`);
    expect(
      sources.flatMap((file) =>
        importsFromOutside(readFileSync(file, "utf-8")),
      ),
    ).toEqual([]);
  });

  it.each([
    [
      "a workspace package",
      'import { x } from "@asym/api/crm";',
      "@asym/api/crm",
    ],
    ["Node", 'import { readFileSync } from "node:fs";', "node:fs"],
    [
      "a sibling package by path",
      'export * from "../../api/src";',
      "../../api/src",
    ],
    ["a package while it runs", 'export const x = import("zod");', "zod"],
  ])("notices an import of %s", (_name, source, specifier) => {
    expect(importsFromOutside(source)).toEqual([specifier]);
  });
});
