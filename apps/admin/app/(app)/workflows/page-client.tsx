"use client";

import { workflowSummariesAnswerSchema } from "@asym/api/admin/workflows/summaries-answers";
import {
  useRoutePathname as usePathname,
  useTenantRouter as useRouter,
} from "@asym/auth/tenant-navigation";
import { isTransientLoadFailure } from "@asym/database/load-failure";
import { ownApiFetch } from "@asym/database/own-api";
import {
  MetricCard,
  MetricGrid,
} from "@asym/ui/components/primitives/metric-card";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { AlertTriangle, CircleAlert, RotateCw } from "lucide-react";
import { useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";

import { runDetached } from "../_lib/route-guards";

import type { WorkflowSummariesAnswer } from "@asym/api/admin/workflows/summaries-answers";

import {
  parseWorkflowStatusFilter,
  summarizeWorkflowRuns,
  WorkflowSummariesTable,
} from "@/features/mission-control/components/WorkflowSummariesTable";
import type { WorkflowStatusFilter } from "@/features/mission-control/components/WorkflowSummariesTable";
import { readRoute } from "@/features/mission-control/route-answer";

const WORKFLOW_RUNS_UNAVAILABLE =
  "Workflow summaries are not available right now.";

const WORKFLOW_RUNS_UNREAD = "The workflow runs couldn’t be read.";

export default function WorkflowsPageClient() {
  const [data, setData] = useState<WorkflowSummariesAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const requestIdRef = useRef(0);
  const contentRef = useRef<HTMLDivElement>(null);
  const loadingRef = useRef<HTMLDivElement>(null);
  const summaryRef = useRef<HTMLParagraphElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const focusAfterRetry = useRef(false);
  const focusFilterOnUrgent = useRef(false);
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const status = parseWorkflowStatusFilter(searchParams.get("status"));

  const setStatus = (next: WorkflowStatusFilter) => {
    router.replace(next === "all" ? pathname : `${pathname}?status=${next}`, {
      scroll: false,
    });
  };

  const loadSummaries = useCallback(() => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;

    runDetached(
      (async () => {
        try {
          const payload = await readRoute(
            () => ownApiFetch("/api/admin/workflows/summaries?allowPartial=1"),
            workflowSummariesAnswerSchema,
            {
              refused: WORKFLOW_RUNS_UNAVAILABLE,
              unread: WORKFLOW_RUNS_UNREAD,
            },
            null,
          );

          if (requestIdRef.current === requestId) {
            setData(payload);
            setError(null);
            setRetrying(false);
          }
        } catch (error_) {
          if (requestIdRef.current === requestId) {
            const transient =
              error_ instanceof Error && isTransientLoadFailure(error_);

            setData((previous) =>
              previous?.routingUnavailable && transient ? previous : null,
            );
            setRetrying(false);
            setError(
              error_ instanceof Error
                ? error_.message
                : WORKFLOW_RUNS_UNAVAILABLE,
            );
          }
        }
      })(),
    );
  }, []);

  useEffect(() => {
    loadSummaries();

    return () => {
      requestIdRef.current += 1;
    };
  }, [loadSummaries]);

  // Retry swaps the alert for the loading state, then for the runs or a new
  // alert; each swap removes the focused element, so focus follows it unless
  // the person has already moved on. A layout effect runs in the commit that
  // made the swap: a passive one from the render that showed the alert can
  // still be pending when Retry is pressed, and would then take that alert
  // for the outcome of the retry.
  useLayoutEffect(() => {
    if (!focusAfterRetry.current) {
      return;
    }

    if (!retrying) {
      focusAfterRetry.current = false;
    }

    const active = document.activeElement;

    if (active && active !== document.body) {
      return;
    }

    let targetRef: React.RefObject<HTMLElement | null> = loadingRef;

    if (error || data?.routingUnavailable) {
      targetRef = retryRef;
    } else if (data) {
      targetRef = summaryRef;
    }

    targetRef.current?.focus();
  }, [data, error, retrying]);

  // Focus the filter only once it shows Urgent, so it is announced with the
  // new value rather than the old one.
  useEffect(() => {
    if (status !== "urgent" || !focusFilterOnUrgent.current) {
      return;
    }

    focusFilterOnUrgent.current = false;
    const active = document.activeElement;

    if (active && active !== document.body) {
      return;
    }

    contentRef.current
      ?.querySelector<HTMLElement>('[aria-label="Filter by status"]')
      ?.focus();
  }, [status]);

  const counts = summarizeWorkflowRuns(data?.summaries ?? []);

  function retry() {
    if (focusAfterRetry.current) {
      return;
    }

    focusAfterRetry.current = true;
    setRetrying(true);
    setError(null);
    loadSummaries();
  }

  const partial = data?.routingUnavailable;
  let notice: ReactNode = null;

  if (error || partial) {
    notice = (
      <Alert variant="warning">
        <AlertTriangle aria-hidden="true" />
        <AlertTitle>
          {partial ? "Incomplete results" : "Couldn't load workflow runs"}
        </AlertTitle>
        <AlertDescription>
          {partial ? (
            <p>
              Some inbound email routing details are unavailable. Runs that need
              those details are hidden. Counts cover only the runs shown before
              filters.
            </p>
          ) : null}
          {error ? (
            <p>
              {partial
                ? "Refresh failed. Showing the previous results."
                : error}
            </p>
          ) : null}
          <Button
            ref={retryRef}
            variant="outline"
            size="sm"
            onClick={retry}
            disabled={retrying}
            focusableWhenDisabled
          >
            <RotateCw aria-hidden="true" />
            {retrying ? "Retrying…" : "Retry"}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  let body: ReactNode;

  if (data && (!partial || data.summaries.length > 0)) {
    body = (
      <>
        {notice ?? (
          <p
            ref={summaryRef}
            tabIndex={-1}
            className="text-sm text-muted-foreground outline-none"
          >
            Showing the latest {data.summaries.length}{" "}
            {data.summaries.length === 1 ? "run" : "runs"}, up to 50. Figures
            cover these runs before list filters, not all workflow history.
          </p>
        )}
        {data.counts.urgent > 0 ? (
          <Alert variant="warning">
            <CircleAlert aria-hidden="true" />
            <AlertTitle>
              {data.counts.urgent === 1
                ? "1 urgent run"
                : `${data.counts.urgent} urgent runs`}
            </AlertTitle>
            <AlertDescription>
              <p>
                Failed payment workflows and runs that need staff review. They
                are listed first, each with its reason.
              </p>
              {status === "urgent" ? null : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    focusFilterOnUrgent.current = true;
                    setStatus("urgent");
                  }}
                >
                  Show urgent runs
                </Button>
              )}
            </AlertDescription>
          </Alert>
        ) : null}
        <MetricGrid label="Workflow summary">
          <MetricCard
            label="In progress"
            value={counts.inProgress}
            detail="Queued, running or retrying"
          />
          <MetricCard
            label="Held for routing review"
            value={counts.waitingOnStaff}
            detail="Inbound emails waiting to be routed"
            tone={counts.waitingOnStaff > 0 ? "attention" : "default"}
          />
          <MetricCard
            label="Handed off"
            value={counts.handedOff}
            detail="Started; no outcome is recorded here"
          />
          <MetricCard
            label="Completed"
            value={counts.completed}
            detail="Finished without errors"
          />
          <MetricCard
            label="Failed or stopped"
            value={counts.failedOrStopped}
            detail="Did not finish"
            tone={counts.failedOrStopped > 0 ? "critical" : "default"}
          />
          {counts.needsAttention > 0 ? (
            <MetricCard
              label="Needs attention"
              value={counts.needsAttention}
              detail="Review the results of these imports"
              tone="attention"
            />
          ) : null}
          {counts.notConfirmed > 0 ? (
            <MetricCard
              label="Not confirmed"
              value={counts.notConfirmed}
              detail="The outcome could not be confirmed"
              tone="attention"
            />
          ) : null}
          {counts.stateNotKnown > 0 ? (
            <MetricCard
              label="State not known"
              value={counts.stateNotKnown}
              detail="In a state this page doesn’t know"
              tone="attention"
            />
          ) : null}
        </MetricGrid>
        <WorkflowSummariesTable
          summaries={data.summaries}
          status={status}
          onStatusChange={setStatus}
        />
      </>
    );
  } else if (notice) {
    body = notice;
  } else {
    body = (
      <div
        ref={loadingRef}
        role="status"
        aria-label="Loading workflow summaries"
        tabIndex={-1}
        className="flex flex-col gap-3 outline-none"
      >
        <span className="sr-only">Loading workflow summaries…</span>
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-14 w-full rounded-xl" />
        ))}
      </div>
    );
  }

  return (
    <PageShell
      title="Workflow runs"
      density="compact"
      description="Background work for gifts, receipts and email. Urgent runs need staff attention."
    >
      <div ref={contentRef} className="flex flex-col gap-6">
        {body}
      </div>
    </PageShell>
  );
}
