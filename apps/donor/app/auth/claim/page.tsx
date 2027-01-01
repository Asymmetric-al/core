import { readClaimPageState } from "@asym/api/auth/account-claim";
import { donorPortalLinkRedirect } from "@asym/api/auth/donor-portal-admission";
import { readEntryGiving } from "@asym/api/auth/website-hand-off";
import { getAuthContext } from "@asym/auth/context";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { readPortalDocumentScope } from "@asym/auth/tenant-server";
import { appBasePath } from "@asym/database/app-base-path";
import { SignedInNotice } from "@asym/ui/components/auth/SignedInNotice";
import { SwitchAccountButton } from "@asym/ui/components/auth/SwitchAccountButton";
import { buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { ClaimRequest } from "./claim-request";

import type { Metadata } from "next";

import { readRequestOrganization } from "@/lib/auth/address-organization";
import { hostLeafMetadata } from "@/lib/core-metadata";

export async function generateMetadata(): Promise<Metadata> {
  return {
    ...(await hostLeafMetadata({
      title: "Add your giving history",
      description:
        "Add an organization’s record of your giving to the account you sign in with.",
    })),
    robots: { index: false, follow: false },
  };
}

function ClaimStateSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-hidden="true">
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-2/3" />
      <Skeleton className="h-9 w-40" />
    </div>
  );
}

async function ClaimState() {
  await connection();
  const requestHeaders = await headers();
  const organization = await readRequestOrganization();
  const state = await readClaimPageState(requestHeaders);

  if (state === "unavailable") {
    return (
      <div className="flex flex-col items-start gap-4">
        <p role="alert" className="text-sm text-muted-foreground">
          We can’t check your account right now. Wait a few minutes, then try
          again.
        </p>
        <a
          href={`${appBasePath()}/auth/claim`}
          className={buttonVariants({ variant: "default" })}
        >
          Try again
        </a>
      </div>
    );
  }

  if (state === "signed_out") {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          {organization === null
            ? "Sign in with the email address you used to give."
            : `Sign in with the email address you used to give to ${organization}.`}
        </p>
        <div>
          <Link
            href="/login?next=%2Fauth%2Fclaim"
            className={buttonVariants({ variant: "default" })}
          >
            Sign in
          </Link>
        </div>
      </div>
    );
  }

  if (state === "no_site") {
    return (
      <div className="flex flex-col items-start gap-4">
        <p className="text-sm text-muted-foreground">
          Open this page from your organization’s website. At the bottom of the
          site, select Donor Portal under Giving. If you can’t find it, ask the
          organization for its portal link.
        </p>
        <SwitchAccountButton />
      </div>
    );
  }

  if (state === "linked") {
    const auth = await getAuthContext(undefined, { roleClass: "donor" });
    const scope = await readPortalDocumentScope(auth);

    if (!scope || (await donorPortalLinkRedirect(scope))) {
      redirect("/no-access");
    }

    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          {organization === null
            ? "Your giving history is already on your account."
            : `Your giving history with ${organization} is already on your account.`}
        </p>
        <div>
          <Link
            href="/donor-dashboard"
            className={buttonVariants({ variant: "default" })}
          >
            Go to your giving
          </Link>
        </div>
      </div>
    );
  }

  state satisfies "claim";

  const giving = await readEntryGiving(
    new Request("http://localhost/auth/claim", { headers: requestHeaders }),
  );

  return (
    <div className="flex flex-col gap-4">
      <ClaimRequest organization={organization} />
      {giving ? (
        <div className="flex flex-col items-start gap-3 border-t border-border pt-4">
          <p className="text-sm text-muted-foreground">
            You can give without adding your history or using an account.
          </p>
          <a
            href={giving.href}
            className={buttonVariants({ variant: "outline" })}
          >
            {`Give on ${giving.host}`}
          </a>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
        <p className="text-sm text-muted-foreground">
          Not the account you give with?
        </p>
        <SwitchAccountButton />
      </div>
    </div>
  );
}

export default function AccountClaimPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-muted px-4 py-8">
      <SignedInNotice />
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>
            <h1 className="text-xl font-semibold tracking-tight">
              Add your giving history
            </h1>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Suspense fallback={<ClaimStateSkeleton />}>
            <ClaimState />
          </Suspense>
        </CardContent>
      </Card>
    </main>
  );
}
