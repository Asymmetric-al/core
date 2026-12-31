"use client";

import { TenantLink } from "@asym/auth/tenant-navigation";
import { useCrmDuplicatePair } from "@asym/database/hooks";
import { readErrorStatus, readRefusalKind } from "@asym/database/load-failure";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { cn } from "@asym/ui/lib/utils";
import { AlertCircle, ArrowLeft, Users } from "lucide-react";
import { useParams } from "next/navigation";
import { parseAsStringLiteral, useQueryStates } from "nuqs";
import type { ReactNode } from "react";
import { CRM_DUPLICATES_PAGE_META } from "@/components/table-page-meta";
import { runDetached } from "../../../_lib/route-guards";
import { crmPanelError, crmRefreshNotice } from "../../crm-display";
import { DuplicatePairComparison } from "../duplicate-pair-comparison";
import {
  buildDuplicatesListHref,
  CONFIDENCE_PARAM_VALUES,
  DuplicateComparisonSkeleton,
  KIND_PARAM_VALUES,
} from "../duplicates-shared";

const duplicateFilterParsers = {
  confidence: parseAsStringLiteral(CONFIDENCE_PARAM_VALUES),
  kind: parseAsStringLiteral(KIND_PARAM_VALUES),
};

export default function CrmDuplicatePairPageClient() {
  const params = useParams<{ pairId?: string }>();
  const [filters] = useQueryStates(duplicateFilterParsers);
  const pairId = params.pairId ?? null;
  const query = useCrmDuplicatePair(pairId);
  const backHref = buildDuplicatesListHref(filters);

  const isUnavailable =
    query.error !== null &&
    (readRefusalKind(query.error) === "unavailable" ||
      readErrorStatus(query.error) === 404 ||
      readErrorStatus(query.error) === 400);

  const onRetry = () => {
    runDetached(query.refetch());
  };

  const notice = query.data
    ? crmRefreshNotice(query.error, { resource: "comparison", onRetry })
    : crmPanelError(query.error, {
        resource: "this duplicate comparison",
        onRetry,
      });

  const title = query.data
    ? `${query.data.left.displayName} and ${query.data.right.displayName}`
    : "Compare possible duplicates";

  let bodyContent: ReactNode;

  if (query.isPending) {
    bodyContent = <DuplicateComparisonSkeleton />;
  } else if (isUnavailable || (!query.data && !notice)) {
    bodyContent = (
      <div className="rounded-lg border bg-card">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Users aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>
              This possible duplicate pair isn&apos;t available.
            </EmptyTitle>
            <EmptyDescription>
              Check the list of possible duplicates and choose another pair.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  } else {
    bodyContent = (
      <div className="flex flex-col gap-4">
        {notice ? (
          <Alert variant={query.data ? "warning" : "destructive"}>
            <AlertCircle aria-hidden="true" />
            <AlertTitle>{notice.title}</AlertTitle>
            <AlertDescription>
              <p>{notice.message}</p>
              {notice.onRetry ? (
                <Button size="sm" variant="outline" onClick={notice.onRetry}>
                  Retry
                </Button>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}
        {query.data ? <DuplicatePairComparison pair={query.data} /> : null}
      </div>
    );
  }

  return (
    <PageShell
      title={title}
      description="Review both records side by side."
      density={CRM_DUPLICATES_PAGE_META.density}
      actions={
        <TenantLink
          href={backHref}
          className={cn(
            buttonVariants({ variant: "outline", size: "sm" }),
            "min-h-9 gap-1.5",
          )}
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          Back to possible duplicates
        </TenantLink>
      }
    >
      {bodyContent}
    </PageShell>
  );
}
