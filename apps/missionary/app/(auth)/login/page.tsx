import { requireAnonymousVisitor } from "@asym/auth/auth-screen";
import { serverEnv } from "@asym/env";
import { LoginScreen } from "@asym/ui/components/auth/LoginScreen";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to the missionary portal.",
};

type LoginPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const { nextPath, endReason } = await requireAnonymousVisitor({
    appId: "missionary",
    searchParams: await searchParams,
  });

  return (
    <LoginScreen
      appId="missionary"
      nextPath={nextPath}
      endReason={endReason}
      demoOnly={Object.is(serverEnv.DEMO_ONLY_LOGIN, true)}
      title="Sign In"
      subtitle="Access the missionary portal"
      forgotPasswordHref="/forgot-password"
      showRegisterLink={false}
      accountNote="Missionary accounts are set up by invitation from your organization."
    />
  );
}
