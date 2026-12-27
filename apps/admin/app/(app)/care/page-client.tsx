"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { readKeptLoad } from "@asym/database/load-failure";
import { useMC } from "@asym/lib/mission-control/context";
import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import { AlertCircle, Users } from "lucide-react";

import { CareOverviewPlaceholders } from "./overview-skeleton";
import { runDetached } from "../_lib/route-guards";

import { CareContactTrend } from "@/features/mission-control/care/components/care-contact-trend";
import {
  CareNoAccessState,
  isCareAccessDeniedError,
} from "@/features/mission-control/care/components/care-no-access-state";
import { CareOverview } from "@/features/mission-control/care/components/CareDashboard";
import { EmergencyReviews } from "@/features/mission-control/care/components/sealed-care/emergency-access";
import {
  SupportIntakes,
  SupportIntakeShortcut,
} from "@/features/mission-control/care/components/sealed-care/support-intakes";
import {
  useCareDashboard,
  useSealedCareIntakes,
} from "@/features/mission-control/care/hooks/use-care";

const OVERVIEW_DESCRIPTION =
  "See how workers are doing and follow up on care needs.";

function CareOverviewSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <CareOverviewPlaceholders
        trend={<CareContactTrend activities={[]} isLoading />}
      />
    </div>
  );
}

function CareOverviewShell({ children }: { children: React.ReactNode }) {
  const intakes = useSealedCareIntakes(false);

  return (
    <PageShell
      title="Member Care"
      description={OVERVIEW_DESCRIPTION}
      density="compact"
      actions={
        <>
          <Link
            href="/care/directory"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <Users aria-hidden="true" />
            Open directory
          </Link>
          <SupportIntakeShortcut query={intakes} />
        </>
      }
    >
      <div className="flex flex-col gap-6">
        <EmergencyReviews />
        {children}
        <SupportIntakes query={intakes} />
      </div>
    </PageShell>
  );
}

function MemberCareDashboardContent() {
  const dashboard = useCareDashboard();
  const kept = readKeptLoad(dashboard);

  if (kept.loadError && isCareAccessDeniedError(kept.loadError)) {
    return <CareNoAccessState title="Member Care" />;
  }

  let content: React.ReactNode;

  if (kept.loadError) {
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
  } else if (kept.data) {
    content = (
      <>
        {kept.refreshError ? (
          <DataGridRefreshNotice
            className="px-0"
            error={{
              title: "Couldn’t refresh Member Care",
              message:
                "This is the last loaded overview. It may be out of date.",
              onRetry: () => {
                runDetached(dashboard.refetch());
              },
            }}
          />
        ) : null}
        <CareOverview
          personnel={kept.data.personnel}
          personnelTotal={kept.data.personnelTotal}
          activities={kept.data.activities}
          requirements={kept.data.requirements}
          lastContacts={kept.data.lastContacts}
        />
      </>
    );
  } else {
    content = <CareOverviewSkeleton />;
  }

  return <CareOverviewShell>{content}</CareOverviewShell>;
}

export default function MemberCareDashboardPage() {
  const { capabilities } = useMC();

  if (!capabilities.includes("care.access")) {
    return <CareNoAccessState title="Member Care" />;
  }

  return <MemberCareDashboardContent />;
}
