import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory())
      return ["node_modules", "dist", "tests", ".turbo"].includes(entry.name)
        ? []
        : sources(file);
    return /(?<!\.test)\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

it("reads inbound bearer headers in one shared module", () => {
  const readers = ["packages/auth", "packages/api/src"]
    .flatMap(sources)
    .filter(
      (file) =>
        !file.endsWith("api/src/auth/auth-links.ts") &&
        /\.get\s*\(\s*["']authorization["']\s*\)/i.test(
          readFileSync(file, "utf8"),
        ),
    );
  expect(readers.map((file) => file.split(path.sep).join("/")).sort()).toEqual([
    "packages/auth/bearer.ts",
  ]);
});
