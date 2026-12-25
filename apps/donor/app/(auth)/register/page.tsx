import { readEntrySite } from "@asym/api/auth/website-hand-off";
import { requireAnonymousVisitor } from "@asym/auth/auth-screen";
import { serverEnv } from "@asym/env";
import { RegisterScreen } from "@asym/ui/components/auth/RegisterScreen";
import { headers } from "next/headers";

import type { Metadata } from "next";

import { hrefWithNext } from "@/lib/auth/next-href";
import { hostDefaultMetadata } from "@/lib/core-metadata";

export async function generateMetadata(): Promise<Metadata> {
  return await hostDefaultMetadata();
}

const START_FROM_WEBSITE =
  "To create an account, start from your organization’s website: follow its Donor Portal link, then choose Register.";

type RegisterPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function RegisterPage({
  searchParams,
}: RegisterPageProps) {
  const { nextPath } = await requireAnonymousVisitor({
    appId: "donor",
    searchParams: await searchParams,
  });

  const closed = Object.is(serverEnv.DEMO_ONLY_LOGIN, true);

  const entry = await readEntrySite(
    new Request("http://localhost/register", { headers: await headers() }),
  );

  const enabled = !closed && entry !== null;

  return (
    <RegisterScreen
      appId="donor"
      enabled={enabled}
      disabledNote={closed ? undefined : START_FROM_WEBSITE}
      title={closed ? "Registration unavailable" : "Create donor account"}
      subtitle={enabled ? "Request a link by email to set your password." : ""}
      loginHref={hrefWithNext("/login", nextPath)}
      nextPath={nextPath}
    />
  );
}
