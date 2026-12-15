import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { storedTenantEmailKeys } from "../../../../../packages/api/src/email/sender-secrets";

const { getAdminClientMock } = vi.hoisted(() => ({
  getAdminClientMock: vi.fn(),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: getAdminClientMock,
}));

type Call = [string, ...unknown[]];

function fakeClient(response: { data: unknown; error: unknown }) {
  const calls: Call[] = [];

  const query = Promise.resolve(response);

  const record =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);

      return query;
    };

  const builder = Object.assign(query, {
    select: record("select"),
    update: record("update"),
    eq: record("eq"),
    not: record("not"),
    gt: record("gt"),
    order: record("order"),
    limit: record("limit"),
  });

  const client = {
    from: (table: string) => {
      calls.push(["from", table]);

      return builder;
    },
  };

  return { client, calls };
}

describe("issue 2760: the settings store's reads and compare-and-set writes of stored keys", () => {
  beforeEach(() => {
    getAdminClientMock.mockReset();
  });

  it("lists the rows that hold a key, in tenant order, after a tenant", async () => {
    const { client, calls } = fakeClient({
      data: [{ tenant_id: "t-2", resend_api_key_encrypted: "v2:k:i:t:p" }],
      error: null,
    });

    getAdminClientMock.mockReturnValue({ client, error: null });

    const rows = await storedTenantEmailKeys.list("t-1", 50);

    expect(rows).toEqual([{ tenantId: "t-2", encryptedApiKey: "v2:k:i:t:p" }]);
    expect(calls).toEqual([
      ["from", "tenant_email_settings"],
      ["select", "tenant_id, resend_api_key_encrypted"],
      ["not", "resend_api_key_encrypted", "is", null],
      ["gt", "tenant_id", "t-1"],
      ["order", "tenant_id", { ascending: true }],
      ["limit", 50],
    ]);
  });

  it("PR 2959 review: a row whose key reads null, outside what the read asks for, is refused, naming no stored value, and never handed to the rotation as a key; it is not skipped, since a page shortened by a skipped row would end the rotation's walk early", async () => {
    const { client } = fakeClient({
      data: [
        { tenant_id: "t-2", resend_api_key_encrypted: "v2:k:i:t:p" },
        { tenant_id: "t-3", resend_api_key_encrypted: null },
      ],
      error: null,
    });

    getAdminClientMock.mockReturnValue({ client, error: null });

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
    const { client, calls } = fakeClient({
      data: [{ tenant_id: "t-1" }],
      error: null,
    });

    getAdminClientMock.mockReturnValue({ client, error: null });

    await expect(
      storedTenantEmailKeys.replace("t-1", "v1:old", "v2:new"),
    ).resolves.toBe(true);
    expect(calls).toEqual([
      ["from", "tenant_email_settings"],
      ["update", { resend_api_key_encrypted: "v2:new" }],
      ["eq", "tenant_id", "t-1"],
      ["eq", "resend_api_key_encrypted", "v1:old"],
      ["select", "tenant_id"],
    ]);
  });

  it("reports a lost race when the row changed since it was read", async () => {
    const { client } = fakeClient({ data: [], error: null });
    getAdminClientMock.mockReturnValue({ client, error: null });

    await expect(
      storedTenantEmailKeys.replace("t-1", "v1:old", "v2:new"),
    ).resolves.toBe(false);
  });

  it("throws a database error with its code, naming no stored value", async () => {
    const { client } = fakeClient({
      data: null,
      error: { message: "boom", code: "57014" },
    });

    getAdminClientMock.mockReturnValue({ client, error: null });

    await expect(
      storedTenantEmailKeys.replace("t-1", "v1:old", "v2:new"),
    ).rejects.toMatchObject({ status: 500, code: "57014", message: "boom" });
    await expect(storedTenantEmailKeys.list(null, 10)).rejects.toMatchObject({
      status: 500,
      code: "57014",
    });
  });
});
