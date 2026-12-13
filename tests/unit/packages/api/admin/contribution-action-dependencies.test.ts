import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { createContributionActionDependencies } from "../../../../../packages/api/src/admin/contribution-operations/dependencies";

describe("contribution action dependency factory", () => {
  it("does not wire retired CRM posting operations", () => {
    const client = createClient("https://example.test", "unit-test", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async () => {
          throw new Error("Unexpected database request");
        },
      },
    });

    const deps = createContributionActionDependencies(client);

    expect(deps.approveStagedGift).toBeUndefined();
  });
});
