import { SignedInNotice } from "@asym/ui/components/auth/SignedInNotice";
import {
  coreDonorOrigin,
  readEntrySite,
  readWebsiteAccount,
  servedReturnUrl,
  websiteHomeName,
} from "@asym/api/auth/website-hand-off";
import { isCoreName } from "@asym/auth/core-names";
import { loginMailbox } from "@asym/auth/login-mailbox";
import { bindSignedInDocument } from "@asym/auth/session-document";
import { createClient } from "@asym/database/supabase/server";
import { clientEnv } from "@asym/env";
import { headers } from "next/headers";
import { connection } from "next/server";
import { Suspense } from "react";

import { CheckoutPageClient } from "./checkout-client";
import { checkoutSurface, readCheckoutLink } from "./checkout-targets";
import type { CheckoutSearchParams } from "./checkout-targets";
import CheckoutLoading from "./loading";
import { publicLeafMetadata, SiteChromeSync } from "../../site-chrome";

import type { Metadata } from "next";

export async function generateMetadata(): Promise<Metadata> {
  return {
    ...(await publicLeafMetadata("checkout")),
    referrer: "no-referrer",
  };
}

type SessionRead =
  | { state: "signed_in"; email: string; userId: string }
  | { state: "signed_out" }
  | { state: "unavailable" };

const SIGNED_OUT: SessionRead = { state: "signed_out" };

function serviceFailed(error: { name?: string; status?: number } | null) {
  if (!error) {
    return false;
  }

  if (error.name === "AuthRetryableFetchError") {
    return true;
  }

  if (error.name === "AuthUnknownError") {
    return true;
  }

  return (
    error.status === undefined ||
    error.status === 429 ||
    error.status === 0 ||
    error.status >= 500
  );
}

async function readSession(): Promise<SessionRead> {
  await connection();

  try {
    const supabase = await createClient(null);

    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();

    const email = user ? await loginMailbox(supabase, user) : null;

    if (user?.id && email) {
      return { state: "signed_in", email, userId: user.id };
    }

    return serviceFailed(error) ? { state: "unavailable" } : SIGNED_OUT;
  } catch {
    return { state: "unavailable" };
  }
}

type CheckoutPageProps = { searchParams: Promise<CheckoutSearchParams> };

async function CheckoutRequest({ searchParams }: CheckoutPageProps) {
  const [params, requestHeaders] = await Promise.all([searchParams, headers()]);
  const link = readCheckoutLink(params, servedReturnUrl);
  const host = requestHeaders.get("host")?.trim() ?? "";
  const coreName = isCoreName(host);

  const website = coreName ? null : await readWebsiteAccount(host);
  const session = coreName ? await readSession() : SIGNED_OUT;
  const email = session.state === "signed_in" ? session.email : null;

  const entry = email
    ? await readEntrySite(
        new Request("http://localhost/checkout", { headers: requestHeaders }),
      )
    : null;

  const accountOrigin =
    website?.accountOrigin ??
    (website && !link.restart ? coreDonorOrigin() : null);

  const checkout = (
    <CheckoutPageClient
      link={link}
      surface={checkoutSurface({ coreName })}
      siteId={entry?.siteId ?? website?.siteId ?? null}
      accountOrigin={accountOrigin}
      websiteHost={coreName ? null : host}
      websiteHomeName={coreName ? null : websiteHomeName(host)}
      accountLinks={coreName}
      turnstileSiteKey={clientEnv.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? ""}
      signedInEmail={email}
      signedInUserId={session.state === "signed_in" ? session.userId : null}
      sessionUnavailable={session.state === "unavailable"}
    />
  );

  return email ? await bindSignedInDocument(checkout) : checkout;
}

async function CheckoutSignInNotice() {
  const host = (await headers()).get("host")?.trim() ?? "";
  const coreName = isCoreName(host);

  return coreName ? <SignedInNotice /> : null;
}

export default function CheckoutPage({ searchParams }: CheckoutPageProps) {
  return (
    <>
      <Suspense fallback={<CheckoutLoading />}>
        <CheckoutRequest searchParams={searchParams} />
      </Suspense>
      <Suspense fallback={null}>
        <SiteChromeSync />
        <CheckoutSignInNotice />
      </Suspense>
    </>
  );
}
