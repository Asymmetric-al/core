import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";

import * as monitoring from "../../../../packages/lib/monitoring";

describe("@asym/lib/monitoring", () => {
  it("removes the unused audit-scanner module and its barrel exports", () => {
    expect(
      existsSync(
        new URL(
          "../../../../packages/lib/monitoring/audit-scanner.ts",
          import.meta.url,
        ),
      ),
    ).toBe(false);
    expect("scanAuditLogs" in monitoring).toBe(false);
    expect("recordAnomaly" in monitoring).toBe(false);
  });
});
