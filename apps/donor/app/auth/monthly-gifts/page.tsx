import { getAuthContext } from "@asym/auth/context";
import { readPortalDocumentScope } from "@asym/auth/tenant-server";
import { PageHeader } from "@asym/ui/components/page-header";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { SuspendedMonthlyGifts } from "./suspended-monthly-gifts";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Your monthly gifts",
  description: "Stop a monthly gift while this organization is suspended.",
  robots: { index: false, follow: false },
};

function MonthlyGiftsSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-hidden="true">
      <Skeleton className="h-32 w-full" />
      <Skeleton className="h-32 w-full" />
    </div>
  );
}

async function SuspendedMonthlyGiftsGate() {
  await connection();

  const auth = await getAuthContext(undefined, {
    roleClass: "donor",
    tenantStatus: "suspended",
  });

  if (!auth.userId) {
    redirect("/login?next=%2Fauth%2Fmonthly-gifts");
  }

  const scope = await readPortalDocumentScope(auth);

  if (!scope) {
    redirect("/no-access");
  }

  return <SuspendedMonthlyGifts scope={scope} />;
}

export default function MonthlyGiftsPage() {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-3xl flex-col gap-6 px-4 py-8">
      <PageHeader
        title="Your monthly gifts"
        description="This organization is suspended, so only your monthly gifts are available here. You can stop a gift. Payments may continue until the payment provider confirms the stop."
      />
      <Suspense fallback={<MonthlyGiftsSkeleton />}>
        <SuspendedMonthlyGiftsGate />
      </Suspense>
    </main>
  );
}
