import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const root = new URL("../../../../../", import.meta.url);

function readRepoFile(path: string) {
  return readFileSync(new URL(path, root), "utf-8");
}

describe("donor billing portal boundary", () => {
  it("removes the privileged billing site from the allowlist and its ceiling", () => {
    for (const path of [
      "docs/security/service-role-client-allowlist.json",
      "scripts/verify/service-role-client-gate.mjs",
    ]) {
      expect(readRepoFile(path)).not.toContain(
        "packages/api/src/donor-portal/billing.ts",
      );
    }
  });
});
