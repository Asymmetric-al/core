import type { FunctionComponent, ReactElement } from "react";
import { isAsyncFunction } from "node:util/types";
import { z } from "zod";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { isValidElement, Suspense } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  host: "",
  user: null as null | { id: string; email: string },
  userReads: 0,
  calls: [] as string[],
}));

const A_NAME = "www.hope-mission.org";
const CORE = "give.asymmetric.al";
const SITE_A = "a1a1a1a1-0000-4000-8000-000000000001";
const FUND = "40000000-0000-4000-8000-000000000001";
const WORKER = "50000000-0000-4000-8000-000000000001";

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: state.host }),
}));

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => undefined,
}));

vi.mock("@asym/database/supabase/server", () => ({
  createAnonymousClient: () => ({
    rpc: async (fn: string, args: { p_host?: string; p_site_id?: string }) => {
      state.calls.push(fn);

      if (fn === "resolve_verified_host") {
        return {
          data:
            args.p_host === "www.hope-mission.org"
              ? [
                  {
                    site_id: "a1a1a1a1-0000-4000-8000-000000000001",
                    surfaces: ["website"],
                    state: "active",
                    is_home: false,
                  },
                ]
              : [],
          error: null,
        };
      }

      if (fn === "resolve_home_host") {
        return { data: [], error: null };
      }

      if (fn === "check_website_hand_off") {
        return {
          data:
            args.p_site_id === "a1a1a1a1-0000-4000-8000-000000000001"
              ? [
                  {
                    tenant_id: "00000000-0000-4000-8000-0000000000a1",
                    host_admitted: args.p_host === "www.hope-mission.org",
                  },
                ]
              : [],
          error: null,
        };
      }

      throw new Error(`unexpected call ${fn}`);
    },
  }),
  createClient: async () => ({
    auth: {
      getUser: async () => {
        state.userReads += 1;

        return { data: { user: state.user } };
      },
    },
  }),
}));

vi.mock("@asym/auth/tenant-server", async (original) => ({
  ...(await original<typeof import("@asym/auth/tenant-server")>()),
  readServerSessionSignal: async () => "session-signal",
}));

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
  state.host = host;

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
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
      vi.stubEnv("NEXT_PUBLIC_DONOR_URL", `https://${CORE}`);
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
      "a %s link: website, hand-off, sign-in and the signed-in checkout keep 25.00, monthly, the fee choice, the source Site and the public return",
      async (_kind, key, target) => {
        const website = await page(A_NAME, {
          [key]: target.id,
          amount: "25.00",
          frequency: "monthly",
          coverFees: "1",
        });

        expect(website.type).toBe(CheckoutPageClient);
        expect(website.props).toMatchObject({
          surface: "website",
          siteId: SITE_A,
          accountOrigin: `https://${CORE}`,
          websiteHost: A_NAME,
          signedInEmail: null,
          link: { target, amountCents: 2500, monthly: true, coverFees: true },
        });
        expect(state.userReads).toBe(0);

        const publicReturn = `https://${A_NAME}${checkoutPath({
          target,
          amountCents: 2500,
          monthly: true,
          coverFees: true,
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
          returnUrl: publicReturn,
        });

        expect(new URL(giveSignedIn).host).toBe(CORE);

        const handed = await handOffGET(
          new Request(giveSignedIn, { headers: { host: CORE } }),
        );

        const location = handed.headers.get("location");
        expect(location).toBe(
          `/checkout?${key}=${target.id}&amount=25.00&frequency=monthly&coverFees=1&sourceSiteId=${SITE_A}&return=${encodeURIComponent(publicReturn)}`,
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
