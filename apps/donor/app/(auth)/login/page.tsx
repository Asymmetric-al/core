import { requireAnonymousVisitor } from "@asym/auth/auth-screen";
import { serverEnv } from "@asym/env";
import { LoginScreen } from "@asym/ui/components/auth/LoginScreen";

import type { Metadata } from "next";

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

  const copy = donorLoginCopy(nextPath);

  return (
    <LoginScreen
      appId="donor"
      nextPath={nextPath}
      endReason={endReason}
      demoOnly={Object.is(serverEnv.DEMO_ONLY_LOGIN, true)}
      title={copy.title}
      subtitle={copy.subtitle}
      registerHref={hrefWithNext("/register", nextPath)}
      forgotPasswordHref="/forgot-password"
    />
  );
}
