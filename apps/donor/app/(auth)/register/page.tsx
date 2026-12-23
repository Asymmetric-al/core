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

  return (
    <RegisterScreen
      appId="donor"
      enabled={!closed && entry !== null}
      disabledNote={closed ? undefined : START_FROM_WEBSITE}
      title="Create Donor Account"
      subtitle="Create your donor account to access the portal"
      loginHref={hrefWithNext("/login", nextPath)}
      nextPath={nextPath}
    />
  );
}
