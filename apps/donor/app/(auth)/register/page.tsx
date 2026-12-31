import { readOrganizationName } from "@asym/api/auth/organization-name";
import { readRegistrationSite } from "@asym/api/auth/website-hand-off";
import { requireAnonymousVisitor } from "@asym/auth/auth-screen";
import { readServerAccountTenantState } from "@asym/auth/tenant-server";
import { serverEnv } from "@asym/env";
import { RegisterScreen } from "@asym/ui/components/auth/RegisterScreen";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import type { Metadata } from "next";

import { hrefWithNext } from "@/lib/auth/next-href";
import { hostDefaultMetadata } from "@/lib/core-metadata";

export async function generateMetadata(): Promise<Metadata> {
  return await hostDefaultMetadata();
}

const START_FROM_WEBSITE =
  "To create an account, start from your organization’s website: follow its Donor Portal link, then choose Register.";

const TRY_AGAIN =
  "We can’t start a registration right now. Try again in a few minutes.";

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

  if ((await readServerAccountTenantState()).kind === "valid") {
    redirect(hrefWithNext("/login", nextPath));
  }

  const closed = Object.is(serverEnv.DEMO_ONLY_LOGIN, true);

  const site = await readRegistrationSite(
    new Request("http://localhost/register", { headers: await headers() }),
  );

  const name =
    closed || site === null ? null : await readOrganizationName(site.tenantId);

  const note = site === null ? START_FROM_WEBSITE : TRY_AGAIN;

  return (
    <RegisterScreen
      appId="donor"
      enabled={name !== null}
      disabledNote={closed ? undefined : note}
      title={closed ? "Registration unavailable" : "Create donor account"}
      subtitle={
        name === null
          ? ""
          : `Request a link by email to set your password. Finishing it creates your account with ${name} and adds any giving history ${name} can match to you by that address.`
      }
      loginHref={hrefWithNext("/login", nextPath)}
      nextPath={nextPath}
    />
  );
}
