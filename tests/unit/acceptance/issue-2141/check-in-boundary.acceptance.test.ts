import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../../..");

const read = (file: string) => readFileSync(path.resolve(ROOT, file), "utf-8");

const naming = (pattern: string) =>
  execFileSync(
    "git",
    ["grep", "--untracked", "-lE", pattern, "--", "apps", "packages"],
    { cwd: ROOT, encoding: "utf-8" },
  )
    .trim()
    .split("\n")
    .toSorted();

describe("AL-2141: one way in to a private check-in", () => {
  it("names its table and commands in its own service and the daily deletion, besides the generated types", () => {
    expect(
      naming("check_in_draft|check_ins_offered|private\\.check_in"),
    ).toStrictEqual([
      "packages/api/src/check-in/service.ts",
      "packages/api/src/workflows/functions/check-in-cleanup.ts",
      "packages/database/types/supabase.generated.ts",
    ]);
  });

  it("keeps both reads and the save in the database hook", () => {
    expect(naming("/api/missionary/check-in")).toStrictEqual([
      "packages/database/hooks/check-in.ts",
    ]);
  });

  it("is imported by its own routes and the missionary app, never by staff, donors or agents", () => {
    expect(
      naming(
        '(check-in/(answer|service)|missionary-portal/check-in|hooks/check-in|/check-in-data)"',
      ),
    ).toStrictEqual([
      "apps/missionary/app/api/missionary/check-in/entry/route.ts",
      "apps/missionary/app/api/missionary/check-in/route.ts",
      "apps/missionary/app/check-in/check-in-editor.tsx",
      "apps/missionary/app/check-in/page-client.tsx",
      "apps/missionary/app/check-in/use-check-in-writing.ts",
      "apps/missionary/components/app-sidebar.tsx",
      "apps/missionary/components/navigation-search.tsx",
      "packages/api/package.json",
      "packages/api/src/check-in/service.ts",
      "packages/api/src/missionary-portal/check-in.ts",
      "packages/database/hooks/check-in.ts",
      "packages/database/package.json",
    ]);
  });

  it("keeps each app route a re-export", () => {
    for (const [file, line] of [
      [
        "apps/missionary/app/api/missionary/check-in/route.ts",
        'export { GET, PUT } from "@asym/api/missionary-portal/check-in";',
      ],
      [
        "apps/missionary/app/api/missionary/check-in/entry/route.ts",
        'export { GET_ENTRY as GET } from "@asym/api/missionary-portal/check-in";',
      ],
    ] as const) {
      expect(read(file).trim()).toBe(line);
    }
  });

  it("puts the text on the page as text, never as HTML (AC28-C33-04)", () => {
    for (const file of [
      "apps/missionary/app/check-in/check-in-editor.tsx",
      "apps/missionary/app/check-in/page-client.tsx",
    ]) {
      expect(read(file)).not.toContain("dangerouslySetInnerHTML");
    }
  });
});
