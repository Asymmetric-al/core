import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { LIBRARY_CALLS } from "./resource-library-harness";

const ROOT = path.resolve(import.meta.dirname, "../../../..");

const LIBRARY = "packages/api/src/resource-library";

const read = (file: string) => readFileSync(path.resolve(ROOT, file), "utf-8");

const naming = (pattern: string, ...where: string[]) =>
  execFileSync("git", ["grep", "--untracked", "-lE", pattern, "--", ...where], {
    cwd: ROOT,
    encoding: "utf-8",
  })
    .trim()
    .split("\n")
    .toSorted();

describe("AL-2145: one way in to the resource library", () => {
  it("names the library's tables and commands in the service alone, besides the generated types", () => {
    expect(
      naming(
        [
          "workspace_resources\\b[^.]",
          "workspace_resource_[a-z]+s\\b",
          ...LIBRARY_CALLS,
        ].join("|"),
        "packages/api/src",
        "packages/database",
        "packages/missionary",
        "packages/ui",
        "apps",
      ),
    ).toStrictEqual([
      `${LIBRARY}/service.ts`,
      "packages/database/types/supabase.generated.ts",
    ]);
  });

  it("reaches the database only through the seven commands", () => {
    const service = read(`${LIBRARY}/service.ts`);
    expect(service).not.toMatch(/(?<!Buffer)\.from\(/u);
    expect(
      new Set(
        Array.from(
          service.matchAll(/\.rpc\(\s*"(?<name>[a-z_]+)"/gu),
          (match) => match.groups?.name,
        ),
      ),
    ).toStrictEqual(new Set(LIBRARY_CALLS));
  });

  it("never fetches, previews or fills in anything from the linked site (AC28-C38-05)", () => {
    for (const file of ["service", "link", "answer", "route-parts"]) {
      expect(read(`${LIBRARY}/${file}.ts`)).not.toMatch(
        /fetch\(|https?\.request|thumbnail/iu,
      );
    }
  });

  it("keeps every app route a re-export", () => {
    const missionary = "apps/missionary/app/api/missionary/resources";
    const staff = "apps/admin/app/api/admin/resource-library";

    for (const [file, line] of [
      [
        `${staff}/route.ts`,
        'export { GET_LIST as GET } from "@asym/api/admin/resource-library";',
      ],
      [
        `${staff}/[resourceId]/route.ts`,
        'export { GET, POST, PUT } from "@asym/api/admin/resource-library";',
      ],
      [
        `${missionary}/route.ts`,
        'export { GET } from "@asym/api/missionary-portal/resource-library";',
      ],
      [
        `${missionary}/entry/route.ts`,
        'export { GET_ENTRY as GET } from "@asym/api/missionary-portal/resource-library";',
      ],
      [
        `${missionary}/[resourceId]/route.ts`,
        'export { GET_ONE as GET } from "@asym/api/missionary-portal/resource-library";',
      ],
    ] as const) {
      expect(read(file).trim()).toBe(line);
    }
  });
});
