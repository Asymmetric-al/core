import { requireAnonymousVisitor } from "@asym/auth/auth-screen";
import { isSharedDonorAddress } from "@asym/auth/request-headers";
import { hasSignInAsk } from "@asym/auth/sign-in-ask";
import { readServerAccountTenantState } from "@asym/auth/tenant-server";
import { serverEnv } from "@asym/env";
import { EmailFirstScreen } from "@asym/ui/components/auth/EmailFirstScreen";
import { LoginScreen } from "@asym/ui/components/auth/LoginScreen";
import { cookies } from "next/headers";

import type { Metadata } from "next";

import { ACCOUNT_ADDRESS_PATH } from "@/lib/account-address";
import { readAddressOrganization } from "@/lib/auth/address-organization";
import { donorLoginCopy } from "@/lib/auth/login-copy";
import { hrefWithNext } from "@/lib/auth/next-href";
import { hostLeafMetadata } from "@/lib/core-metadata";

export async function generateMetadata(): Promise<Metadata> {
  return await hostLeafMetadata({
    title: "Sign in",
    description: "Sign in to the donor portal.",
  });
}

type LoginPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const { nextPath, endReason } = await requireAnonymousVisitor({
    appId: "donor",
    searchParams: await searchParams,
  });

  const account = await readServerAccountTenantState();
  const organization = await readAddressOrganization(account);
  const copy = donorLoginCopy(nextPath, organization);

  if (organization !== null) {
    return (
      <EmailFirstScreen
        organization={organization}
        title={copy.title}
        subtitle={copy.subtitle}
        nextPath={nextPath}
        codeAsked={hasSignInAsk(await cookies())}
        endReason={endReason}
      />
    );
  }

  return (
    <LoginScreen
      appId="donor"
      nextPath={nextPath}
      endReason={endReason}
      demoOnly={
        account.kind === "absent" && Object.is(serverEnv.DEMO_ONLY_LOGIN, true)
      }
      title={copy.title}
      subtitle={copy.subtitle}
      registerHref={hrefWithNext("/register", nextPath)}
      forgotPasswordHref="/forgot-password"
      accountAddressHref={
        isSharedDonorAddress(account) ? ACCOUNT_ADDRESS_PATH : null
      }
    />
  );
}
