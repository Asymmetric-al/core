// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type * as DocumentScope from "@asym/database/document-scope";
import type * as OwnApi from "@asym/database/own-api";

vi.mock("@asym/database/own-api", async (importOriginal) => ({
  ...(await importOriginal<typeof OwnApi>()),
  ownApiFetch: (path: string, init?: RequestInit) =>
    globalThis.fetch(path, init),
}));

vi.mock("@asym/database/document-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof DocumentScope>()),
  readDocumentScopeForSend: () => ({ kind: "unscoped" as const }),
}));

vi.mock("@stripe/stripe-js", () => ({
  loadStripe: () => Promise.race<unknown>([]),
}));

vi.mock(
  "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-turnstile",
  () => ({ CheckoutTurnstile: () => null }),
);

const { CheckoutPageClient } =
  await import("../../../../apps/donor/app/(public)/(solid)/checkout/checkout-client");

const FUND = "40000000-0000-4000-8000-000000000001";
const SITE = "50000000-0000-4000-8000-000000000001";

const OUTSIDE_THE_ANSWER = {
  designations: [{ fundId: FUND }],
  donorEmail: "someone@example.test",
  funds: [FUND],
  missionaries: [],
};

let read: Set<string>;
let answer: { status: number; fields: Record<string, unknown> };

function recorded(fields: Record<string, unknown>) {
  return new Proxy(fields, {
    get(target, key, receiver) {
      if (typeof key === "string" && key !== "then") {
        read.add(key);
      }

      return Reflect.get(target, key, receiver);
    },
  });
}

const page = (signedIn: boolean) => ({
  link: {
    target: { kind: "fund" as const, id: FUND },
    amountCents: 2500,
    monthly: false,
    coverFees: false,
    sourceSiteId: SITE,
    returnUrl: null,
  },
  surface: signedIn ? ("donor_account" as const) : ("website" as const),
  ...(signedIn
    ? {
        signedInEmail: "dana@example.test",
        signedInUserId: "60000000-0000-4000-8000-000000000001",
      }
    : {}),
  siteId: null,
  accountOrigin: null,
  websiteHost: null,
  accountLinks: true,
  turnstileSiteKey: "1x00000000000000000000AA",
});

beforeEach(() => {
  read = new Set();
  window.sessionStorage.clear();
  window.localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url === "/api/checkout/config"
        ? {
            ok: answer.status >= 200 && answer.status < 300,
            status: answer.status,
            json: async () => recorded(answer.fields),
          }
        : new Response("{}", { status: 404 }),
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("#2364 criterion 6: the checkout config read takes only the publishable key, the connected account, the way back and the recipient's public name (AL-2681 part C item 48), and from a refusal only its code and the organization's website for the guest link (AL-2671)", async () => {
  answer = {
    status: 200,
    fields: {
      publishableKey: "pk_test_1",
      connectedAccountId: "acct_1",
      wayBackHost: "ministry.example.test",
      recipientName: "Hope Missions",
      ...OUTSIDE_THE_ANSWER,
    },
  };
  render(<CheckoutPageClient {...page(false)} />);
  await waitFor(() => expect(read.size).toBeGreaterThan(0));
  await new Promise((resolve) => {
    setTimeout(resolve, 50);
  });
  expect([...read].sort()).toEqual([
    "connectedAccountId",
    "publishableKey",
    "recipientName",
    "wayBackHost",
  ]);

  cleanup();
  read = new Set();
  answer = {
    status: 403,
    fields: {
      error: "no_donor_account",
      guestGivingHost: "ministry.example.test",
      ...OUTSIDE_THE_ANSWER,
    },
  };
  render(<CheckoutPageClient {...page(true)} />);
  await waitFor(() => expect(read.size).toBeGreaterThan(0));
  await new Promise((resolve) => {
    setTimeout(resolve, 50);
  });
  expect([...read].sort()).toEqual(["error", "guestGivingHost"]);
});
