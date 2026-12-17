import { getAdminClient } from "@asym/database/supabase/admin";
import { AuthClient } from "@supabase/supabase-js";
import { assert, expect, vi } from "vitest";

export function expectUnusedAdminClient() {
  const registrations = vi.spyOn(AuthClient.prototype, "onAuthStateChange");

  try {
    const { client, error } = getAdminClient();
    expect(error).toBeNull();
    assert.isNotNull(client);
    expect(
      registrations.mock.contexts.includes(client.auth),
      "The first admin client acquisition must be this check, after all session reads",
    ).toBe(true);
  } finally {
    registrations.mockRestore();
  }
}
