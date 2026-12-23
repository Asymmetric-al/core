import { isSuspendedMember } from "@asym/auth/suspended-member";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { SwitchAccountButton } from "@asym/ui/components/auth/SwitchAccountButton";
import { buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import { Suspense } from "react";

import type { Metadata } from "next";

const NO_PERMISSION =
  "Your account does not have permission to view this portal.";

const ORGANIZATION_SUSPENDED =
  "Your organization is suspended or closed, so this workspace is not available to it.";

export const metadata: Metadata = {
  title: "No access",
  description: NO_PERMISSION,
};

async function RefusalReason() {
  return (await isSuspendedMember("missionary"))
    ? ORGANIZATION_SUSPENDED
    : NO_PERMISSION;
}

export default function NoAccessPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-muted px-4 py-8">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>
            <h1 className="text-xl font-semibold tracking-tight">No access</h1>
          </CardTitle>
          <CardDescription>
            <Suspense fallback={NO_PERMISSION}>
              <RefusalReason />
            </Suspense>
          </CardDescription>
        </CardHeader>
        <CardFooter className="flex-wrap gap-2">
          <Link href="/" className={buttonVariants()}>
            Go to home
          </Link>
          <SwitchAccountButton variant="outline" />
        </CardFooter>
      </Card>
    </main>
  );
}
