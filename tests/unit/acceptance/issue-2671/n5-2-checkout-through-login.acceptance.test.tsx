import { isValidElement, Suspense } from "react";
import type { ReactElement } from "react";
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
const TENANT_A = "00000000-0000-4000-8000-0000000000a1";
const FUND = "40000000-0000-4000-8000-000000000001";
const WORKER = "50000000-0000-4000-8000-000000000001";

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: state.host }),
}));

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  connection: async () => undefined,
}));

vi.mock("@asym/database/supabase/server", () => ({
  createAnonymousClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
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
  ...(await original<Record<string, unknown>>()),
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

type Props = Record<string, unknown> & {
  link: Record<string, unknown>;
  children?: unknown;
};

function findSuspense(
  node: unknown,
): ReactElement<{ children: unknown }> | undefined {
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

  const element = node as ReactElement<{ children: unknown }>;

  if (element.type === Suspense) {
    return element;
  }

  return findSuspense(element.props.children);
}

function suspenseIn(node: unknown): ReactElement<{ children: unknown }> {
  const found = findSuspense(node);

  if (!found) {
    throw new Error("no Suspense element");
  }

  return found;
}

async function page(host: string, params: Record<string, string>) {
  state.host = host;

  const body = suspenseIn(
    CheckoutPage({ searchParams: Promise.resolve(params) }),
  ).props.children as ReactElement<object>;

  const request = body.type as (props: object) => Promise<unknown>;

  return (await request(body.props)) as ReactElement<Props>;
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

        const giveSignedIn = giftHandOffHref({
          accountOrigin: website.props.accountOrigin as string,
          siteId: website.props.siteId as string,
          target,
          amountCents: website.props.link.amountCents as number,
          monthly: website.props.link.monthly as boolean,
          coverFees: website.props.link.coverFees as boolean,
          returnUrl: publicReturn,
        });

        expect(new URL(giveSignedIn).host).toBe(CORE);

        const handed = await handOffGET(
          new Request(giveSignedIn, { headers: { host: CORE } }),
        );

        const location = handed.headers.get("location")!;
        expect(location).toBe(
          `/checkout?${key}=${target.id}&amount=25.00&frequency=monthly&coverFees=1&sourceSiteId=${SITE_A}&return=${encodeURIComponent(publicReturn)}`,
        );

        state.calls = [];
        const signedOut = await page(CORE, paramsOf(location));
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
        const checkout = signedIn.props.children as ReactElement<Props>;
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
