import { afterEach, describe, expect, it, vi } from "vitest";

const TENANT = "00000000-0000-4000-8000-0000000000a1";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("AL-2683: the server's own client reads part of a stored file", () => {
  it("knows the reply, so a sound range is accepted", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response("bytes", {
          status: 206,
          headers: { "content-range": "bytes 10-14/20" },
        }),
    );

    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://storage.example.test");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "the-service-key");
    vi.resetModules();

    const { getAdminClient } =
      await import("../../../../packages/database/supabase/admin");

    const { createTenantExportStorage } =
      await import("../../../../packages/api/src/storage/tenant-export-store");

    const { client } = getAdminClient();

    if (!client) {
      throw new Error("The client was not made");
    }

    const body = await createTenantExportStorage(client).read(
      "gift-files",
      `${TENANT}/a.pdf`,
      TENANT,
      { from: 10, to: 15, size: 20 },
    );

    await expect(new Response(body).text()).resolves.toBe("bytes");
  });
});
