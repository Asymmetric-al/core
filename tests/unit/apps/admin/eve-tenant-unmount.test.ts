import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const source = (path: string) => readFileSync(path, "utf-8");

describe("ADR-0241 / AL-2910: Eve is not mounted in tenant Mission Control", () => {
  it("mounts no Eve panel in the Mission Control shell", () => {
    const shell = source("apps/admin/app/mc-shell.tsx");
    expect(shell).not.toMatch(/EveGlobalPanel/);
    expect(shell).not.toMatch(/\/eve\/global-panel/);
  });

  it("keeps no Eve panel module for any Mission Control surface to mount (ADR-0241:21)", () => {
    for (const file of [
      "apps/admin/app/eve/global-panel.tsx",
      "apps/admin/app/eve/page-context.ts",
      "apps/admin/app/eve/request-scope.ts",
    ]) {
      expect(existsSync(file), file).toBe(false);
    }
  });

  it("lists no Eve destination in the Administration overview", () => {
    expect(source("apps/admin/app/(app)/settings/page-client.tsx")).not.toMatch(
      /\/settings\/eve/,
    );
  });
});
