import { execFileSync } from "node:child_process";

import ts from "typescript";
import { describe, expect, it } from "vitest";

function browserImports(entry: string) {
  const bundle = execFileSync(
    "bun",
    [
      "--no-env-file",
      "build",
      entry,
      "--target=browser",
      "--packages=external",
    ],
    { encoding: "utf-8" },
  );

  return ts
    .preProcessFile(bundle, true, true)
    .importedFiles.map(({ fileName }) => fileName);
}

describe("Mission Control chart dependencies", () => {
  it.each([
    "apps/admin/features/mission-control/components/navigation-search.tsx",
    "apps/admin/features/mission-control/components/organization-fund-shortcuts.tsx",
    "apps/admin/app/(app)/contributions/fund-filter.tsx",
    "apps/admin/app/(app)/reports/report-model.ts",
  ])("keeps the chart library out of the browser bundle for %s", (entry) => {
    const imports = browserImports(entry);

    expect(imports).not.toContain("@asym/ui/components/shadcn/chart");
    expect(imports).not.toContain("recharts");
  });

  it("detects the chart library in the giving trend card", () => {
    const imports = browserImports(
      "apps/admin/features/mission-control/components/giving-trend-card.tsx",
    );

    expect(imports).toContain("recharts");
  });
});
