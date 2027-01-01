// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { isText } from "../../../../packages/auth/guards";

const FUND = "40000000-0000-4000-8000-000000000001";
const SITE = "50000000-0000-4000-8000-000000000001";

const OUTSIDE_THE_ANSWER = {
  designations: [{ fundId: FUND }],
  donorEmail: "someone@example.test",
  funds: [FUND],
  missionaries: [],
};

let read: Set<string>;

type ConfigFields = typeof OUTSIDE_THE_ANSWER &
  (
    | {
        publishableKey: string;
        connectedAccountId: string;
        wayBackHost: string;
        recipientName: string;
      }
    | { error: string; guestGivingHost: string }
  );

type ConfigAnswer = { status: number; fields: ConfigFields };

let answer: ConfigAnswer;

function recorded(fields: ConfigFields) {
  const values = new Map<
    PropertyKey,
    ConfigFields[keyof ConfigFields] | string
  >(Object.entries(fields));

  return new Proxy(fields, {
    get(_target, key) {
      if (isText(key) && key !== "then") {
        read.add(key);
      }

      return values.get(key);
    },
  });
}

const page = (signedIn: boolean) => {
  const common = {
    link: {
      target: { kind: "fund" as const, id: FUND },
      amountCents: 2500,
      monthly: false,
      coverFees: false,
      sourceSiteId: SITE,
      returnUrl: null,
    },
    siteId: null,
    accountOrigin: null,
    websiteHost: null,
    websiteHomeName: null,
    accountLinks: true,
    turnstileSiteKey: "1x00000000000000000000AA",
  };

  return signedIn
    ? {
        ...common,
        surface: "donor_account" as const,
        signedInEmail: "dana@example.test",
        signedInUserId: "60000000-0000-4000-8000-000000000001",
      }
    : { ...common, surface: "website" as const };
};

beforeEach(() => {
  vi.stubGlobal("Stripe", () => Promise.race<never>([]));
  vi.stubGlobal("turnstile", {
    render: () => "test-widget",
    reset: vi.fn(),
    remove: vi.fn(),
  });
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

test("#2364 criterion 6: the checkout config read takes only the publishable key, the connected account, the way back, the recipient's public name (AL-2681 part C item 48), the public words of its funds (AL-695), where the name of a signed-in donor starts (AL-2671) and the organization's choice about the card fee (AL-705), and from a refusal only its code and the organization's website for the guest link (AL-2671)", async () => {
  const { CheckoutPageClient } =
    await import("../../../../apps/donor/app/(public)/(solid)/checkout/checkout-client");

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
    "cardFee",
    "connectedAccountId",
    "fundTerms",
    "nameStart",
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
