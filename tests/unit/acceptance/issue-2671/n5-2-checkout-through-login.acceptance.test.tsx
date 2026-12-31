import { withRequestStore } from "../../../../packages/api/tests/unit/next-request-store";
import { offlineFetch } from "../../../../packages/api/tests/unit/offline-supabase";
import { sessionCookiePolicyForRequest } from "@asym/database/session-cookie";
import { NextRequest } from "next/server";
import type { FunctionComponent, ReactElement } from "react";
import { isAsyncFunction } from "node:util/types";
import { z } from "zod";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { isValidElement, Suspense } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stubOpenGuestGiving } from "../../helpers/guest-giving-env";

type CheckoutState = {
  user: { id: string; email: string } | null;
  mailbox: string | null;
  userReads: number;
  calls: string[];
};

const state: CheckoutState = {
  user: null,
  mailbox: null,
  userReads: 0,
  calls: [],
};

const A_NAME = "www.hope-mission.org";
const CORE = "give.asymmetric.al";
const SITE_A = "a1a1a1a1-0000-4000-8000-000000000001";
const FUND = "40000000-0000-4000-8000-000000000001";
const WORKER = "50000000-0000-4000-8000-000000000001";

function checkoutTransport() {
  offlineFetch(async (url, request) => {
    expect(request.headers.get("apikey")).toBe("test-anon-key");

    if (url.pathname === "/auth/v1/user") {
      expect(request.method).toBe("GET");
      state.userReads += 1;

      if (!state.user) {
        throw new Error("Unexpected session read");
      }

      return Response.json(state.user);
    }

    if (url.pathname === "/rest/v1/rpc/own_login_mailbox") {
      expect(request.headers.get("authorization")).toMatch(/^Bearer offline\./);

      return Response.json(state.mailbox);
    }

    expect(request.headers.get("authorization")).toBe("Bearer test-anon-key");
    expect(request.method).toBe("POST");
    const fn = url.pathname.replace("/rest/v1/rpc/", "");

    const args = z
      .object({
        p_host: z.string().nullish(),
        p_site_id: z.string().optional(),
      })
      .parse(await request.json());

    state.calls.push(fn);

    switch (fn) {
      case "resolve_verified_host": {
        return Response.json(
          args.p_host === A_NAME
            ? [
                {
                  site_id: SITE_A,
                  surfaces: ["website"],
                  state: "active",
                  is_home: false,
                },
              ]
            : [],
        );
      }

      case "resolve_home_host": {
        return Response.json([]);
      }

      case "check_website_hand_off": {
        return Response.json(
          args.p_site_id === SITE_A
            ? [
                {
                  tenant_id: "00000000-0000-4000-8000-0000000000a1",
                  host_admitted: args.p_host === A_NAME,
                },
              ]
            : [],
        );
      }

      default: {
        throw new Error(`Unexpected checkout call ${fn}`);
      }
    }
  });
}

const { default: CheckoutPage } =
  await import("../../../../apps/donor/app/(public)/(solid)/checkout/page");

const { CheckoutPageClient } =
  await import("../../../../apps/donor/app/(public)/(solid)/checkout/checkout-client");

const { checkoutPath, giftHandOffHref } =
  await import("../../../../apps/donor/app/(public)/(solid)/checkout/checkout-targets");

const { handOffGET } =
  await import("../../../../packages/api/src/auth/website-hand-off");

const { safeNextParam } = await import("../../../../packages/auth/demo-login");

const { SessionDocument } =
  await import("../../../../packages/database/document-scope");

const websiteDetails = z.object({
  accountOrigin: z.string(),
  siteId: z.string(),
  link: z.object({
    amountCents: z.number(),
    monthly: z.boolean(),
    coverFees: z.boolean(),
    anonymous: z.boolean(),
  }),
});

function findSuspense(
  node: unknown,
): ReturnType<typeof readElement> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findSuspense(child);

      if (found) {
        return found;
      }
    }

    return undefined;
  }

  if (!isValidElement(node)) {
    return undefined;
  }

  if (!isRecord(node.props)) {
    return undefined;
  }

  if (node.type === Suspense) {
    return { type: node.type, props: node.props };
  }

  return findSuspense(node.props.children);
}

function readElement(node: unknown) {
  if (!isValidElement(node) || !isRecord(node.props)) {
    throw new TypeError("Expected a checkout element with props");
  }

  return { type: node.type, props: node.props };
}

function suspenseIn(node: unknown) {
  const found = findSuspense(node);

  if (!found) {
    throw new Error("no Suspense element");
  }

  return found;
}

function isComponent(
  value: ReactElement["type"],
): value is Extract<ReactElement["type"], FunctionComponent<never>> {
  return isAsyncFunction(value);
}

async function page(host: string, params: Record<string, string>) {
  const incoming = new NextRequest(`https://${host}/checkout`, {
    headers: { host, "x-forwarded-proto": "https" },
  });

  if (state.user) {
    const policy = sessionCookiePolicyForRequest(incoming);

    if (!policy) {
      throw new Error("Missing cookie policy");
    }

    const claims = Buffer.from(
      JSON.stringify({ session_id: "checkout-session" }),
    ).toString("base64url");

    const session = {
      access_token: `offline.${claims}.fixture`,
      refresh_token: "offline-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      token_type: "bearer",
      user: state.user,
    };

    incoming.cookies.set(
      policy.name,
      `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`,
    );
  }

  return await withRequestStore(incoming, async () => {
    const body = readElement(
      suspenseIn(CheckoutPage({ searchParams: Promise.resolve(params) })).props
        .children,
    );

    if (!isComponent(body.type)) {
      throw new TypeError("Expected the checkout request component");
    }

    const request = body.type;
    const rendered = await request(body.props);

    return readElement(rendered);
  });
}

const paramsOf = (location: string) =>
  Object.fromEntries(new URL(location, `https://${CORE}`).searchParams);

describe.each([
  ["unset", ""],
  ["set", "1"],
])(
  "AL-2671 N5 part 2 PR 2, test 1: the gift is carried from an organization's website through sign-in to Core's checkout, with no domain row for Core (CORE_SERVE_UNDER_PATHS %s)",
  (_mode, value) => {
    beforeEach(() => {
      stubOpenGuestGiving();
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
      vi.stubEnv("NEXT_PUBLIC_DONOR_URL", `https://${CORE}`);
      checkoutTransport();
      state.user = null;
      state.userReads = 0;
      state.calls = [];
    });
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it.each([
      ["fund", "fund_id", { kind: "fund" as const, id: FUND }],
      ["worker", "missionary_id", { kind: "missionary" as const, id: WORKER }],
    ])(
      "a %s link: website, hand-off, sign-in and the signed-in checkout keep 25.00, monthly, the fee choice, the choice to give without a name, the source Site and the public return",
      async (_kind, key, target) => {
        const website = await page(A_NAME, {
          [key]: target.id,
          amount: "25.00",
          frequency: "monthly",
          coverFees: "1",
          anonymous: "1",
        });

        expect(website.type).toBe(CheckoutPageClient);
        expect(website.props).toMatchObject({
          surface: "website",
          siteId: SITE_A,
          accountOrigin: `https://${CORE}`,
          websiteHost: A_NAME,
          signedInEmail: null,
          link: {
            target,
            amountCents: 2500,
            monthly: true,
            coverFees: true,
            anonymous: true,
          },
        });
        expect(state.userReads).toBe(0);

        const publicReturn = `https://${A_NAME}${checkoutPath({
          target,
          amountCents: 2500,
          monthly: true,
          coverFees: true,
          anonymous: true,
          sourceSiteId: null,
        })}`;

        const details = websiteDetails.parse(website.props);

        const giveSignedIn = giftHandOffHref({
          accountOrigin: details.accountOrigin,
          siteId: details.siteId,
          target,
          amountCents: details.link.amountCents,
          monthly: details.link.monthly,
          coverFees: details.link.coverFees,
          anonymous: details.link.anonymous,
          returnUrl: publicReturn,
        });

        expect(new URL(giveSignedIn).host).toBe(CORE);

        const handed = await handOffGET(
          new Request(giveSignedIn, { headers: { host: CORE } }),
        );

        const location = handed.headers.get("location");
        expect(location).toBe(
          `/checkout?${key}=${target.id}&amount=25.00&frequency=monthly&coverFees=1&anonymous=1&sourceSiteId=${SITE_A}&return=${encodeURIComponent(publicReturn)}`,
        );

        state.calls = [];

        const signedOut = await page(
          CORE,
          paramsOf(z.string().parse(location)),
        );

        expect(signedOut.type).toBe(CheckoutPageClient);

        const carried = {
          target,
          amountCents: 2500,
          monthly: true,
          coverFees: true,
          anonymous: true,
          sourceSiteId: SITE_A,
          returnUrl: publicReturn,
        };

        expect(signedOut.props).toMatchObject({
          surface: "donor_account",
          accountLinks: true,
          signedInEmail: null,
          link: carried,
        });
        expect(state.calls).not.toContain("resolve_verified_host");

        const next = checkoutPath(carried);
        expect(next).toBe(location);
        expect(safeNextParam(next)).toBe(next);

        state.user = { id: "user-dana", email: "dana@example.test" };
        const signedIn = await page(CORE, paramsOf(next));
        expect(signedIn.type).toBe(SessionDocument);
        const checkout = readElement(signedIn.props.children);
        expect(checkout.type).toBe(CheckoutPageClient);
        expect(checkout.props).toMatchObject({
          surface: "donor_account",
          signedInEmail: "dana@example.test",
          signedInUserId: "user-dana",
          link: carried,
        });
        expect(state.calls).not.toContain("resolve_verified_host");
      },
    );
  },
);

describe("a donor whose login is separate at each organization, at checkout (AL-2671)", () => {
  beforeEach(() => {
    stubOpenGuestGiving();
    vi.stubEnv("NEXT_PUBLIC_DONOR_URL", `https://${CORE}`);
    state.user = {
      id: "user-dana",
      email: `${"a1".repeat(16)}@donor-login.invalid`,
    };
    checkoutTransport();
  });

  afterEach(() => {
    state.user = null;
    state.mailbox = null;
    vi.unstubAllEnvs();
  });

  it("gives as the mailbox, never as the generated address", async () => {
    state.mailbox = "dana@example.test";
    const signedIn = await page(CORE, { fund_id: FUND, amount: "25.00" });

    expect(readElement(signedIn.props.children).props).toMatchObject({
      signedInEmail: "dana@example.test",
      signedInUserId: "user-dana",
    });
  });

  it("shows no address while the mailbox cannot be read", async () => {
    const checkout = await page(CORE, { fund_id: FUND, amount: "25.00" });

    expect(checkout.type).toBe(CheckoutPageClient);
    expect(checkout.props).toMatchObject({
      signedInEmail: null,
      signedInUserId: null,
    });
  });
});
