import { describe, expect, it } from "vitest";

import { claimVerifiedDomain } from "../../../../../packages/api/src/identity/domains";

function claimWithAnswer(data: unknown) {
  return claimVerifiedDomain(
    { attemptId: "attempt", observedAt: null, evidence: {} },
    { rpc: async () => ({ data, error: null }) },
  );
}

describe("the verified domain claim answer", () => {
  it("returns the database's tenantless UNKNOWN_ATTEMPT as an unclaimed host", async () => {
    const missing = { claimed: false, code: "UNKNOWN_ATTEMPT" };
    await expect(claimWithAnswer(missing)).resolves.toEqual(missing);
  });

  it("retains the tenant of a resolved attempt", async () => {
    const refused = {
      claimed: false,
      code: "HOST_UNAVAILABLE",
      tenant_id: "tenant",
    };

    const claimed = {
      claimed: true,
      tenant_id: "tenant",
      domain: { host: "example.test" },
    };

    await expect(claimWithAnswer(refused)).resolves.toEqual(refused);
    await expect(claimWithAnswer(claimed)).resolves.toEqual(claimed);
  });

  it.each([
    { claimed: true, domain: {} },
    { claimed: true, tenant_id: "tenant", domain: [] },
    { claimed: true, tenant_id: "tenant" },
    { claimed: false, code: "HOST_UNAVAILABLE" },
    { claimed: false, code: "UNKNOWN_ATTEMPT", tenant_id: 7 },
  ])("rejects the malformed answer %j", async (answer) => {
    await expect(claimWithAnswer(answer)).rejects.toThrow(
      "Invalid claim answer.",
    );
  });
});
