import {
  coreDonorOrigin,
  publicReturnUrl,
  readEntrySite,
  readWebsiteSiteId,
} from "@asym/api/auth/website-hand-off";
import { isCoreName } from "@asym/auth/core-names";
import { bindSignedInDocument } from "@asym/auth/session-document";
import { createClient } from "@asym/database/supabase/server";
import { clientEnv } from "@asym/env";
import { pageMetadata } from "@asym/lib/seo";
import { headers } from "next/headers";
import { connection } from "next/server";
import { Suspense } from "react";

import { CheckoutPageClient } from "./checkout-client";
import {
  checkoutSurface,
  readCheckoutLink,
  type CheckoutSearchParams,
} from "./checkout-targets";
import CheckoutLoading from "./loading";
import { SiteChromeSync } from "../../site-chrome";

import type { Metadata } from "next";

export const metadata: Metadata = {
  ...pageMetadata.checkout,
  referrer: "no-referrer",
};

async function signedInEmail(): Promise<string | null> {
  await connection();
  try {
    const supabase = await createClient(null);
    const {
      data: { user },
    } = await supabase.auth.getUser();
    return user?.email ?? null;
  } catch {
    return null;
  }
}

type CheckoutPageProps = { searchParams: Promise<CheckoutSearchParams> };

export default function CheckoutPage({ searchParams }: CheckoutPageProps) {
  return (
    <>
      <Suspense fallback={<CheckoutLoading />}>
        <CheckoutRequest searchParams={searchParams} />
      </Suspense>
      <Suspense fallback={null}>
        <SiteChromeSync />
      </Suspense>
    </>
  );
}

async function CheckoutRequest({ searchParams }: CheckoutPageProps) {
  const [params, requestHeaders] = await Promise.all([searchParams, headers()]);
  const link = readCheckoutLink(params, publicReturnUrl);
  const host = requestHeaders.get("host")?.trim() ?? "";
  const coreName = isCoreName(host);
  const siteId = coreName ? null : await readWebsiteSiteId(host);
  const email = coreName ? await signedInEmail() : null;
  const entry = email
    ? await readEntrySite(
        new Request("http://localhost/checkout", { headers: requestHeaders }),
      )
    : null;
  const checkout = (
    <CheckoutPageClient
      link={link}
      surface={checkoutSurface({ coreName })}
      siteId={entry?.siteId ?? siteId}
      accountOrigin={siteId ? coreDonorOrigin() : null}
      websiteHost={coreName ? null : host}
      accountLinks={coreName}
      turnstileSiteKey={clientEnv.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? ""}
      signedInEmail={email}
    />
  );
  return email ? bindSignedInDocument(checkout) : checkout;
}
