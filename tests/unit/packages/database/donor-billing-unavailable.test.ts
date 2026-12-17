// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.fn<typeof fetch>();

function answer(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "content-type": "text/plain;charset=UTF-8" },
  });
}

const { fetchDonorWallet, openDonorBillingPortal } =
  await import("../../../../packages/database/hooks/donor-portal");

const UNAVAILABLE = {
  code: "billing_unavailable",
  error:
    "Saved payment methods and billing settings aren't available here yet.",
};

beforeEach(() => {
  vi.stubGlobal("fetch", send.mockReset());
});

afterEach(() => vi.unstubAllGlobals());

describe("AL-2681 part C-3, ruling 4: the donor billing hooks turn billing_unavailable into a state, never an error", () => {
  it("the wallet read answers { status: 'unavailable' } for 503 billing_unavailable", async () => {
    send.mockResolvedValueOnce(answer(UNAVAILABLE, 503));

    await expect(fetchDonorWallet()).resolves.toEqual({
      status: "unavailable",
      methods: [],
    });
    expect(send).toHaveBeenCalledExactlyOnceWith(
      "/api/donor/payment-methods",
      expect.objectContaining({ method: "GET", cache: "no-store" }),
    );
  });

  it("the billing portal answers { status: 'unavailable' } for 503 billing_unavailable", async () => {
    send.mockResolvedValueOnce(answer(UNAVAILABLE, 503));

    await expect(openDonorBillingPortal()).resolves.toEqual({
      status: "unavailable",
    });
    expect(send).toHaveBeenCalledExactlyOnceWith(
      "/api/donor/billing-portal",
      expect.objectContaining({ method: "POST", cache: "no-store" }),
    );
  });

  it("any other 503 is still an error the page can retry", async () => {
    send.mockImplementation(async () =>
      answer({ error: "Service unavailable" }, 503),
    );

    await expect(fetchDonorWallet()).rejects.toMatchObject({ status: 503 });
    await expect(openDonorBillingPortal()).rejects.toMatchObject({
      status: 503,
    });
  });

  it("a linked wallet and a portal session pass through unchanged", async () => {
    send.mockResolvedValueOnce(answer({ status: "linked", methods: [] }));
    await expect(fetchDonorWallet()).resolves.toEqual({
      status: "linked",
      methods: [],
    });

    send.mockResolvedValueOnce(
      answer({ url: "https://billing.stripe.com/p/s", stripeManaged: true }),
    );
    await expect(openDonorBillingPortal()).resolves.toEqual({
      url: "https://billing.stripe.com/p/s",
      stripeManaged: true,
    });
  });
});
