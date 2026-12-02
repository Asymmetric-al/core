import { type AuthenticatedContext } from "@asym/auth/context";
import { NextResponse } from "next/server";

import { resolveDonorPortalContext } from "./service";
import { listDonorWallet } from "./wallet";
import { ApiHttpError } from "../shared/http-errors";
import { withPlatformOperation } from "../shared/with-operation";
import { resolveTenantStripe } from "../stripe/tenant-client";

export const BILLING_UNAVAILABLE = {
  code: "billing_unavailable",
  error:
    "Saved payment methods and billing settings aren't available here yet.",
} as const;

/**
 * The donor's Stripe billing, as one operation:
 * - GET lists their saved payment methods (read only), for the wallet.
 * - POST opens Stripe's billing portal, where they add, remove or choose a
 *   default payment method.
 */
const donorBilling = withPlatformOperation(
  async ({ supabaseAdmin, auth, request }) => {
    const ctx = auth as AuthenticatedContext;
    const { donor } = await resolveDonorPortalContext(
      supabaseAdmin,
      ctx.profileId,
      ctx.tenantId,
    );

    const tenantStripe = await resolveTenantStripe({
      supabaseAdmin,
      tenantId: ctx.tenantId,
    });
    if (!tenantStripe.ok) {
      if (tenantStripe.reason === "stripe_unconfigured") {
        return NextResponse.json(BILLING_UNAVAILABLE, { status: 503 });
      }
      if (tenantStripe.reason === "lookup_failed") {
        throw new ApiHttpError(
          500,
          "Failed to load organization billing settings",
        );
      }
      return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
    }

    if (request.method === "GET" && !donor.stripe_customer_id) {
      return NextResponse.json({ status: "not_linked", methods: [] });
    }

    if (!donor.stripe_customer_id) {
      return NextResponse.json(
        { error: "No Stripe customer is linked to this donor account" },
        { status: 409 },
      );
    }

    const { stripe } = tenantStripe;

    if (request.method === "GET") {
      const wallet = await listDonorWallet({
        stripe,
        supabaseAdmin,
        donor,
        tenantId: ctx.tenantId,
      });
      return NextResponse.json(wallet);
    }

    const session = await stripe.billingPortal.sessions.create({
      customer: donor.stripe_customer_id,
      return_url: new URL("/donor-dashboard/wallet", request.url).toString(),
    });

    return NextResponse.json({
      url: session.url,
      stripeManaged: true,
    });
  },
  { roleClasses: ["donor"] },
);

export const GET = donorBilling;
export const POST = donorBilling;
