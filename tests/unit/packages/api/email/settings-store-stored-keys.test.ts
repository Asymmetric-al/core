import { assert, beforeEach, describe, expect, it, vi } from "vitest";

const transport = vi.fn<typeof fetch>();

function fakeClient(response: { data: unknown; error: unknown }) {
  const calls: { method: string; query: [string, string][]; body: unknown }[] =
    [];

  transport.mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

    if (
      url.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL ||
      url.pathname !== "/rest/v1/tenant_email_settings" ||
      request.headers.get("authorization") !== "Bearer offline-admin" ||
      !["GET", "PATCH"].includes(request.method)
    ) {
      throw new Error("Unexpected sender settings request");
    }

    calls.push({
      method: request.method,
      query: [...url.searchParams],
      body: request.method === "PATCH" ? await request.json() : null,
    });

    return Response.json(response.error ?? response.data, {
      status: response.error === null ? 200 : 400,
    });
  });

  return calls;
}

describe("issue 2760: the settings store's reads and compare-and-set writes of stored keys", () => {
  beforeEach(() => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-admin");
    vi.stubGlobal("fetch", transport);

    return () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();

      for (const result of transport.mock.settledResults) {
        if (result.type === "rejected") {
          throw new Error("Unexpected offline request", {
            cause: result.value,
          });
        }
      }
    };
  });

  it("lists the rows that hold a key, in tenant order, after a tenant", async () => {
    const calls = fakeClient({
      data: [{ tenant_id: "t-2", resend_api_key_encrypted: "v2:k:i:t:p" }],
      error: null,
    });

    const { storedTenantEmailKeys } =
      await import("../../../../../packages/api/src/email/sender-secrets");

    const rows = await storedTenantEmailKeys.list("t-1", 50);

    expect(rows).toEqual([{ tenantId: "t-2", encryptedApiKey: "v2:k:i:t:p" }]);
    expect(calls).toEqual([
      {
        method: "GET",
        body: null,
        query: [
          ["select", "tenant_id,resend_api_key_encrypted"],
          ["resend_api_key_encrypted", "not.is.null"],
          ["tenant_id", "gt.t-1"],
          ["order", "tenant_id.asc"],
          ["limit", "50"],
        ],
      },
    ]);
  });

  it("PR 2959 review: a row whose key reads null, outside what the read asks for, is refused, naming no stored value, and never handed to the rotation as a key; it is not skipped, since a page shortened by a skipped row would end the rotation's walk early", async () => {
    fakeClient({
      data: [
        { tenant_id: "t-2", resend_api_key_encrypted: "v2:k:i:t:p" },
        { tenant_id: "t-3", resend_api_key_encrypted: null },
      ],
      error: null,
    });

    const { storedTenantEmailKeys } =
      await import("../../../../../packages/api/src/email/sender-secrets");

    const refused = await storedTenantEmailKeys
      .list(null, 2)
      .then((rows) => ({ rows }))
      .catch((error: unknown) => ({ error }));

    expect(refused).toMatchObject({ error: { status: 500 } });
    expect(JSON.stringify(refused)).not.toContain("v2:k:i:t:p");
    assert("error" in refused);
    expect(String(refused.error)).not.toContain("v2:k:i:t:p");
  });

  it("replaces a stored key only where it still holds the value read, and changes nothing else", async () => {
    const calls = fakeClient({
      data: [{ tenant_id: "t-1" }],
      error: null,
    });

    const { storedTenantEmailKeys } =
      await import("../../../../../packages/api/src/email/sender-secrets");

    await expect(
      storedTenantEmailKeys.replace("t-1", "v1:old", "v2:new"),
    ).resolves.toBe(true);
    expect(calls).toEqual([
      {
        method: "PATCH",
        body: { resend_api_key_encrypted: "v2:new" },
        query: [
          ["tenant_id", "eq.t-1"],
          ["resend_api_key_encrypted", "eq.v1:old"],
          ["select", "tenant_id"],
        ],
      },
    ]);
  });

  it("reports a lost race when the row changed since it was read", async () => {
    fakeClient({ data: [], error: null });

    const { storedTenantEmailKeys } =
      await import("../../../../../packages/api/src/email/sender-secrets");

    await expect(
      storedTenantEmailKeys.replace("t-1", "v1:old", "v2:new"),
    ).resolves.toBe(false);
  });

  it("throws a database error with its code, naming no stored value", async () => {
    fakeClient({
      data: null,
      error: { message: "boom", code: "57014" },
    });

    const { storedTenantEmailKeys } =
      await import("../../../../../packages/api/src/email/sender-secrets");

    await expect(
      storedTenantEmailKeys.replace("t-1", "v1:old", "v2:new"),
    ).rejects.toMatchObject({ status: 500, code: "57014", message: "boom" });
    await expect(storedTenantEmailKeys.list(null, 10)).rejects.toMatchObject({
      status: 500,
      code: "57014",
    });
  });
});
