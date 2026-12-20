import { describe, expect, it } from "vitest";

import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../fixtures/fake-supabase-client";
import { resolveTenantSettlementCurrency } from "../../src/money/settlement";

import type { Json } from "@asym/database/types";

function fake(data: Json, error: { message: string } | null = null) {
  const requests: URL[] = [];

  const client = createFakeSupabaseClient(async (input) => {
    requests.push(postgrestRequestUrl(input));

    if (error) {
      return Response.json(error, { status: 500 });
    }

    return Response.json(data);
  });

  return { client, requests };
}

describe("independently server-resolved existing settlement context", () => {
  it("resolves USD only after the exact existing tenant identity is verified", async () => {
    const db = fake({ id: "tenant-1" });
    await expect(
      resolveTenantSettlementCurrency(db.client, "tenant-1"),
    ).resolves.toBe("USD");
    expect(db.requests).toHaveLength(1);
    const [requestUrl] = db.requests;
    expect(requestUrl?.pathname).toBe("/rest/v1/tenants");
    expect(requestUrl?.searchParams.get("select")).toBe("id");
    expect(requestUrl?.searchParams.get("id")).toBe("eq.tenant-1");
  });

  it.each([null, {}, { id: "other-tenant" }])(
    "fails closed on absent/mismatched tenant %j",
    async (data) => {
      await expect(
        resolveTenantSettlementCurrency(fake(data).client, "tenant-1"),
      ).resolves.toBeNull();
    },
  );

  it("fails closed on a lookup failure even if data accompanies it", async () => {
    await expect(
      resolveTenantSettlementCurrency(
        fake({ id: "tenant-1" }, { message: "unavailable" }).client,
        "tenant-1",
      ),
    ).resolves.toBeNull();
  });
});
