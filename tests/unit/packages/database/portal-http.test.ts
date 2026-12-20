import { afterEach, expect, test, vi } from "vitest";

import {
  fetchDonorWallet,
  openDonorBillingPortal,
} from "../../../../packages/database/hooks/donor-portal";
import { parseJsonResponse } from "../../../../packages/database/http/parse-json-response";
import { jsonValueSchema } from "../../../../packages/database/types/json";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("preserves the bank method, nullable expiry, optional extensions and the session URL", async () => {
  const wallet = {
    status: "linked",
    methods: [
      {
        id: "bank",
        kind: "bank",
        brand: "ACH",
        last4: "0000",
        expMonth: null,
        expYear: null,
        isDefault: false,
        recurringGiftIds: ["pledge"],
        extra: true,
      },
    ],
    requestId: "req",
  };

  const session = {
    url: "https://billing.example.test/account",
    stripeManaged: true,
    expires: 0,
  };

  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) =>
    Response.json(init.method === "GET" ? wallet : session),
  );
  await expect(fetchDonorWallet()).resolves.toStrictEqual(wallet);
  await expect(openDonorBillingPortal()).resolves.toStrictEqual(session);
});

test("keeps empty successes distinct from negative amounts, arrays and open objects", async () => {
  for (const value of [false, 0, "", null]) {
    await expect(
      parseJsonResponse(Response.json(value), jsonValueSchema),
    ).rejects.toThrow("Request returned an empty response.");
  }

  for (const value of [-1, [], { extra: { nested: null } }]) {
    await expect(
      parseJsonResponse(Response.json(value), jsonValueSchema),
    ).resolves.toStrictEqual(value);
  }
});

test("refuses an invalid linked wallet or a billing redirect with no URL", async () => {
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) =>
    Response.json(
      init.method === "GET"
        ? { status: "linked", methods: [null] }
        : { stripeManaged: true },
    ),
  );
  await expect(fetchDonorWallet()).rejects.toThrow(
    "Request returned an unexpected response.",
  );
  await expect(openDonorBillingPortal()).rejects.toThrow(
    "Request returned an unexpected response.",
  );
});
