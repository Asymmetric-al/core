import { SignedInNotice } from "@asym/ui/components/auth/SignedInNotice";
import { unassignedDonorRedirect } from "@asym/api/auth/donor-portal-admission";
import { readEntryGiving } from "@asym/api/auth/website-hand-off";
import { getAuthContext } from "@asym/auth/context";
import { isSharedDonorAddress } from "@asym/auth/request-headers";
import { isSuspendedMember } from "@asym/auth/suspended-member";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { readServerAccountTenantState } from "@asym/auth/tenant-server";
import { SwitchAccountButton } from "@asym/ui/components/auth/SwitchAccountButton";
import { buttonVariants } from "@asym/ui/components/shadcn/button";
import { headers } from "next/headers";
import { Suspense } from "react";

import { RequestHostMetadata } from "../request-host-metadata";

import type { Metadata } from "next";
import type { ReactNode } from "react";

import { ACCOUNT_ADDRESS_PATH } from "@/lib/account-address";
import { readAddressOrganization } from "@/lib/auth/address-organization";
import { hostLeafMetadata } from "@/lib/core-metadata";

const NO_PERMISSION =
  "Your account does not have permission to view this page.";

const ORGANIZATION_SUSPENDED =
  "Your organization is suspended, so its donor portal is not available right now.";

const OPEN_FROM_ORGANIZATION =
  "Open your donor account from your organization’s website, or from an email it sent you.";

export async function generateMetadata(): Promise<Metadata> {
  return await hostLeafMetadata({
    title: "No access",
    description: NO_PERMISSION,
  });
}

interface Refusal {
  heading: string;
  reason: ReactNode;
  extra?: ReactNode;
}

const GENERAL: Refusal = { heading: "No access", reason: NO_PERMISSION };

async function noGivingHistory(organization: string): Promise<Refusal | null> {
  const { email } = await getAuthContext(undefined, { roleClass: "donor" });

  if (!email || (await unassignedDonorRedirect()) !== "/auth/claim") {
    return null;
  }

  const giving = await readEntryGiving(
    new Request("http://localhost/no-access", { headers: await headers() }),
  );

  return {
    heading: "No giving history yet",
    reason: `${organization} has no giving history to show for ${email} yet. If you have given before, ask ${organization} to check the email address on your record.`,
    extra: giving ? (
      <a href={giving.href} className={buttonVariants({ variant: "outline" })}>
        {`Give on ${giving.host}`}
      </a>
    ) : (
      `To give, go to ${organization}’s website.`
    ),
  };
}

async function readRefusal(): Promise<Refusal> {
  const account = await readServerAccountTenantState();

  if (isSharedDonorAddress(account)) {
    return {
      heading: GENERAL.heading,
      reason: (
        <>
          {OPEN_FROM_ORGANIZATION}{" "}
          <Link
            href={ACCOUNT_ADDRESS_PATH}
            className="font-medium text-foreground underline underline-offset-4"
          >
            Email me the address of my account
          </Link>
        </>
      ),
    };
  }

  const organization = await readAddressOrganization(account);

  const refusal = (await isSuspendedMember("donor"))
    ? { heading: GENERAL.heading, reason: ORGANIZATION_SUSPENDED }
    : GENERAL;

  if (organization === null) {
    return refusal;
  }

  const noHistory =
    refusal === GENERAL ? await noGivingHistory(organization) : null;

  return (
    noHistory ?? { ...refusal, extra: `Questions? Contact ${organization}.` }
  );
}

function RefusalText({ heading, reason, extra }: Refusal) {
  return (
    <>
      <h1 className="text-xl font-semibold tracking-tight">{heading}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{reason}</p>
      {extra === undefined ? null : (
        <div className="mt-3 text-sm text-muted-foreground">{extra}</div>
      )}
    </>
  );
}

async function RequestRefusal() {
  return <RefusalText {...await readRefusal()} />;
}

export default function NoAccessPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-muted px-4 py-8">
      <SignedInNotice />
      <div className="w-full max-w-md rounded-2xl border border-border bg-card p-6 text-card-foreground shadow-sm">
        <Suspense fallback={<RefusalText {...GENERAL} />}>
          <RequestRefusal />
        </Suspense>
        <div className="mt-6 flex flex-wrap gap-3">
          {/* The portal sends the people it refuses here, so the way out is
              never back to the portal (AL-2675) but another account, which
              needs this one signed out first: the sign-in screen sends a
              signed-in person straight on (BR8). */}
          <SwitchAccountButton />
        </div>
        <RequestHostMetadata />
      </div>
    </main>
  );
}
