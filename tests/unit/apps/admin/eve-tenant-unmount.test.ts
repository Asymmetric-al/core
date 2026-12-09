import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const source = (path: string) => readFileSync(path, "utf8");

describe("ADR-0241 / AL-2910: Eve is not mounted in tenant Mission Control", () => {
  it("mounts no Eve panel in the Mission Control shell", () => {
    const shell = source("apps/admin/app/mc-shell.tsx");
    expect(shell).not.toMatch(/EveGlobalPanel/);
    expect(shell).not.toMatch(/\/eve\/global-panel/);
  });

  it("lists no Eve destination in the Administration overview", () => {
    expect(source("apps/admin/app/(app)/settings/page-client.tsx")).not.toMatch(
      /\/settings\/eve/,
    );
  });

  it("opens the Eve page only after the verified operator session check", () => {
    const page = source("apps/admin/app/(app)/settings/eve/page.tsx");
    expect(page).toMatch(/confirmOperatorSession\(/);
    expect(page).toMatch(
      /canAccessEveOperationsWorkspace\(\s*auth,\s*await confirmOperatorSession\(/,
    );
  });
});
