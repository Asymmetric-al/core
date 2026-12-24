"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { MetricGrid } from "@asym/ui/components/primitives/metric-card";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { AlertCircle, Users } from "lucide-react";

import { runDetached } from "../_lib/route-guards";

import { CareContactTrend } from "@/features/mission-control/care/components/care-contact-trend";
import {
  CareNoAccessState,
  isCareAccessDeniedError,
} from "@/features/mission-control/care/components/care-no-access-state";
import { CareOverview } from "@/features/mission-control/care/components/CareDashboard";
import { EmergencyReviews } from "@/features/mission-control/care/components/sealed-care/emergency-access";
import { useCareDashboard } from "@/features/mission-control/care/hooks/use-care";

const OVERVIEW_DESCRIPTION =
  "See how workers are doing and follow up on care needs.";

function CareOverviewSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <MetricGrid>
        {["staff", "follow-up", "check-ins", "urgent"].map((key) => (
          <Skeleton key={key} className="h-24 rounded-xl" />
        ))}
      </MetricGrid>
      <div className="grid gap-6 xl:grid-cols-3">
        <Skeleton className="h-96 rounded-xl xl:col-span-2" />
        <Skeleton className="h-96 rounded-xl" />
      </div>
      <CareContactTrend activities={[]} isLoading />
    </div>
  );
}

function MemberCareDashboardContent() {
  const dashboard = useCareDashboard();

  if (dashboard.isError && isCareAccessDeniedError(dashboard.error)) {
    return (
      <CareNoAccessState
        title="Member Care"
        description={OVERVIEW_DESCRIPTION}
      />
    );
  }

  let content: React.ReactNode;

  if (dashboard.isError) {
    content = (
      <Alert variant="destructive">
        <AlertCircle aria-hidden="true" />
        <AlertTitle>Member Care could not load</AlertTitle>
        <AlertDescription>
          <p>Check your connection and try again.</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => runDetached(dashboard.refetch())}
          >
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  } else if (dashboard.isLoading || !dashboard.data) {
    content = <CareOverviewSkeleton />;
  } else {
    content = (
      <CareOverview
        personnel={dashboard.data.personnel}
        personnelTotal={dashboard.data.personnelTotal}
        activities={dashboard.data.activities}
        requirements={dashboard.data.requirements}
        lastContacts={dashboard.data.lastContacts}
      />
    );
  }

  return (
    <PageShell
      title="Member Care"
      description={OVERVIEW_DESCRIPTION}
      density="compact"
      actions={
        <Link
          href="/care/directory"
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          <Users aria-hidden="true" />
          Open directory
        </Link>
      }
    >
      <div className="flex flex-col gap-6">
        <EmergencyReviews />
        {content}
      </div>
    </PageShell>
  );
}

export default function MemberCareDashboardPage() {
  const { capabilities } = useMC();

  if (!capabilities.includes("care.access")) {
    return (
      <CareNoAccessState
        title="Member Care"
        description={OVERVIEW_DESCRIPTION}
      />
    );
  }

  return <MemberCareDashboardContent />;
}
