/** @vitest-environment jsdom */

import { beforeEach, describe, expect, it, vi } from "vitest";

const answers = vi.hoisted(() => ({
  next: null as null | { status: number; body: unknown },
  paths: [] as string[],
}));

vi.mock("@asym/database/own-api", () => ({
  ownApiFetch: async (path: string) => {
    answers.paths.push(path);
    const answer = answers.next ?? { status: 500, body: {} };

    return new Response(JSON.stringify(answer.body), { status: answer.status });
  },
}));

const { fetchDonorWallet, openDonorBillingPortal } =
  await import("../../../../packages/database/hooks/donor-portal");

const UNAVAILABLE = {
  code: "billing_unavailable",
  error:
    "Saved payment methods and billing settings aren't available here yet.",
};

beforeEach(() => {
  answers.next = null;
  answers.paths = [];
});

describe("AL-2681 part C-3, ruling 4: the donor billing hooks turn billing_unavailable into a state, never an error", () => {
  it("the wallet read answers { status: 'unavailable' } for 503 billing_unavailable", async () => {
    answers.next = { status: 503, body: UNAVAILABLE };

    await expect(fetchDonorWallet()).resolves.toEqual({
      status: "unavailable",
      methods: [],
    });
    expect(answers.paths).toEqual(["/api/donor/payment-methods"]);
  });

  it("the billing portal answers { status: 'unavailable' } for 503 billing_unavailable", async () => {
    answers.next = { status: 503, body: UNAVAILABLE };

    await expect(openDonorBillingPortal()).resolves.toEqual({
      status: "unavailable",
    });
    expect(answers.paths).toEqual(["/api/donor/billing-portal"]);
  });

  it("any other 503 is still an error the page can retry", async () => {
    answers.next = { status: 503, body: { error: "Service unavailable" } };

    await expect(fetchDonorWallet()).rejects.toMatchObject({ status: 503 });
    await expect(openDonorBillingPortal()).rejects.toMatchObject({
      status: 503,
    });
  });

  it("a linked wallet and a portal session pass through unchanged", async () => {
    answers.next = { status: 200, body: { status: "linked", methods: [] } };
    await expect(fetchDonorWallet()).resolves.toEqual({
      status: "linked",
      methods: [],
    });

    answers.next = {
      status: 200,
      body: { url: "https://billing.stripe.com/p/s", stripeManaged: true },
    };
    await expect(openDonorBillingPortal()).resolves.toEqual({
      url: "https://billing.stripe.com/p/s",
      stripeManaged: true,
    });
  });
});
