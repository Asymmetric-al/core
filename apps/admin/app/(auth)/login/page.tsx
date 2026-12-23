import { requireAnonymousVisitor } from "@asym/auth/auth-screen";
import { OPERATOR_AREA_ROOT } from "@asym/auth/operator-area";
import { readOperationsSignIn } from "@asym/auth/operator-area-server";
import { serverEnv } from "@asym/env";
import { LoginScreen } from "@asym/ui/components/auth/LoginScreen";

import type { Metadata } from "next";

import { PayloadClipboardReset } from "@/src/cms-ui/web-studio/shell/payload-clipboard";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to the admin portal.",
};

type LoginPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const appId = "admin";
  const operations = await readOperationsSignIn();
  const params = await searchParams;

  const { nextPath, endReason } = await requireAnonymousVisitor({
    appId,
    searchParams: operations
      ? { next: OPERATOR_AREA_ROOT, reason: params.reason }
      : params,
  });

  return (
    <>
      <PayloadClipboardReset />
      <LoginScreen
        appId={appId}
        nextPath={nextPath}
        endReason={endReason}
        demoOnly={!operations && serverEnv.DEMO_ONLY_LOGIN}
        title="Sign in"
        subtitle="Access is by invitation. Ask your Mission Control administrator for an account."
        showRegisterLink={false}
        forgotPasswordHref={operations ? null : undefined}
      />
    </>
  );
}
