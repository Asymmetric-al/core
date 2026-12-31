"use client";

import { TenantLink } from "@asym/auth/tenant-navigation";
import {
  useCrmDuplicatePairs,
  useRunCrmDuplicateScan,
} from "@asym/database/hooks";
import type { DuplicateScanOutcome } from "@asym/database/hooks";
import type {
  DuplicateConfidence,
  DuplicateKindFilter,
  DuplicatePairSummary,
} from "@asym/database/types";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@asym/ui/components/shadcn/toggle-group";
import { cn } from "@asym/ui/lib/utils";
import { AlertCircle, ArrowRight, Search, Users } from "lucide-react";
import { parseAsStringLiteral, useQueryStates } from "nuqs";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { CRM_DUPLICATES_PAGE_META } from "@/components/table-page-meta";
import { runDetached } from "../../_lib/route-guards";
import { organizationType, partyKind } from "../columns";
import {
  CrmRefreshButton,
  crmPanelError,
  crmRefreshNotice,
  formatCrmDate,
  isCrmPermissionError,
} from "../crm-display";
import {
  buildDuplicatePairHref,
  CONFIDENCE_PARAM_VALUES,
  DuplicateConfidenceBadge,
  DuplicatesListSkeleton,
  KIND_PARAM_VALUES,
} from "./duplicates-shared";
import type {
  ConfidenceOption,
  DuplicateListFilters,
  KindOption,
} from "./duplicates-shared";

const duplicateFilterParsers = {
  confidence: parseAsStringLiteral(CONFIDENCE_PARAM_VALUES),
  kind: parseAsStringLiteral(KIND_PARAM_VALUES),
};

const CONFIDENCE_OPTIONS: readonly {
  value: ConfidenceOption;
  label: string;
}[] = [
  { value: "all", label: "All" },
  { value: "high", label: "High" },
  { value: "possible", label: "Possible" },
  { value: "low", label: "Low" },
];

const KIND_OPTIONS: readonly { value: KindOption; label: string }[] = [
  { value: "all", label: "All kinds" },
  { value: "person", label: "People" },
  { value: "org", label: "Organizations" },
  { value: "unknown", label: "Kind not known" },
];

function formatScanMessage(outcome: DuplicateScanOutcome): string {
  if (outcome.status === "busy") {
    return "A duplicate search is already running. Try again in a moment.";
  }

  if (outcome.status === "unavailable") {
    return "Duplicate search is currently turned off.";
  }

  const total = outcome.filed.high + outcome.filed.possible + outcome.filed.low;
  const parts: string[] = [];

  if (total === 0) {
    parts.push(
      outcome.more
        ? "No new possible duplicates found yet. More records are still being checked."
        : "No new possible duplicates found.",
    );
  } else {
    parts.push(
      `Found ${total} possible ${total === 1 ? "duplicate" : "duplicates"} (${outcome.filed.high} high, ${outcome.filed.possible} possible, ${outcome.filed.low} low).`,
    );

    if (outcome.more) {
      parts.push("More records are still being checked.");
    }
  }

  if (outcome.crowded > 0) {
    parts.push(
      outcome.crowded === 1
        ? "1 contact detail shared by more than 50 people was left out."
        : `${outcome.crowded} contact details shared by more than 50 people were left out.`,
    );
  }

  return parts.join(" ");
}

function formatSideKind(side: DuplicatePairSummary["left"]): string {
  const kindLabel = partyKind(side.kind);

  if (side.kind === "org" && side.orgType) {
    return `${kindLabel} · ${organizationType(side.orgType)}`;
  }

  return kindLabel;
}

function DuplicatePairCard({
  row,
  filters,
}: {
  row: DuplicatePairSummary;
  filters: DuplicateListFilters;
}) {
  const foundOn = formatCrmDate(row.foundAt);

  return (
    <li className="flex flex-col gap-3 rounded-lg border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <DuplicateConfidenceBadge confidence={row.confidence} />
          {foundOn ? (
            <span className="text-xs text-muted-foreground tabular-nums">
              Found {foundOn}
            </span>
          ) : null}
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="min-w-0">
            <p className="wrap-anywhere font-medium text-foreground">
              {row.left.displayName}
            </p>
            <p className="wrap-anywhere text-xs text-muted-foreground">
              {formatSideKind(row.left)}
            </p>
          </div>
          <div className="min-w-0">
            <p className="wrap-anywhere font-medium text-foreground">
              {row.right.displayName}
            </p>
            <p className="wrap-anywhere text-xs text-muted-foreground">
              {formatSideKind(row.right)}
            </p>
          </div>
        </div>
        {row.reasons.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {row.reasons.map((reason) => (
              <Badge key={reason} variant="outline">
                {reason}
              </Badge>
            ))}
          </div>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center sm:self-center">
        <TenantLink
          href={buildDuplicatePairHref(row.pairId, filters)}
          className={cn(
            buttonVariants({ variant: "outline", size: "sm" }),
            "min-h-9 w-full justify-center gap-1.5 sm:w-auto",
          )}
        >
          Compare{" "}
          <span className="sr-only">
            {row.left.displayName} and {row.right.displayName}
          </span>
          <ArrowRight aria-hidden="true" className="size-3.5" />
        </TenantLink>
      </div>
    </li>
  );
}

export default function CrmDuplicatesPageClient() {
  const [params, setParams] = useQueryStates(duplicateFilterParsers);
  const [scanMessage, setScanMessage] = useState<string | null>(null);

  const [scanError, setScanError] = useState<{
    title: string;
    message: string;
  } | null>(null);

  const announceStatus = useStatusAnnouncer();

  const probingInitialConfidence = params.confidence === null;
  const activeConfidence: ConfidenceOption = params.confidence ?? "high";
  const activeKind: KindOption = params.kind ?? "all";

  const confidenceFilter = useMemo<DuplicateConfidence[] | null>(() => {
    if (probingInitialConfidence) {
      return ["high"];
    }

    if (activeConfidence === "all") {
      return null;
    }

    return [activeConfidence];
  }, [activeConfidence, probingInitialConfidence]);

  const kindFilter = useMemo<DuplicateKindFilter[] | null>(() => {
    if (activeKind === "all") {
      return null;
    }

    return [activeKind];
  }, [activeKind]);

  const list = useCrmDuplicatePairs({
    confidence: confidenceFilter,
    kinds: kindFilter,
  });

  const scan = useRunCrmDuplicateScan();

  const confidencePressed = useRef(false);
  const allConfidenceRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!probingInitialConfidence) {
      confidencePressed.current = false;

      return;
    }

    if (confidencePressed.current || list.isLoading || list.loadError) {
      return;
    }

    const nextConfidence: ConfidenceOption =
      list.rows.length > 0 ? "high" : "all";

    runDetached(
      setParams({ confidence: nextConfidence }, { history: "replace" }),
    );
  }, [
    list.isLoading,
    list.loadError,
    list.rows.length,
    probingInitialConfidence,
    setParams,
  ]);

  const handleConfidenceChange = (values: string[]) => {
    const selected = values[0];

    if (
      selected === "all" ||
      selected === "high" ||
      selected === "possible" ||
      selected === "low"
    ) {
      confidencePressed.current = true;
      runDetached(setParams({ confidence: selected }, { history: "push" }));
    }
  };

  const handleKindChange = (values: string[]) => {
    const selected = values[0];

    if (
      selected === "all" ||
      selected === "person" ||
      selected === "org" ||
      selected === "unknown"
    ) {
      runDetached(
        setParams(
          { kind: selected === "all" ? null : selected },
          { history: "push" },
        ),
      );
    }
  };

  const runScan = async () => {
    setScanError(null);

    try {
      const outcome = await scan.mutateAsync();
      const message = formatScanMessage(outcome);
      setScanMessage(message);
      announceStatus(message);
    } catch (error) {
      const failure =
        error instanceof Error && isCrmPermissionError(error)
          ? {
              title: "Access required",
              message:
                "Your account doesn't have staff access to this organization's CRM. Ask an administrator for access.",
            }
          : {
              title: "Duplicate search failed",
              message: "Couldn't run duplicate search. Try again.",
            };

      setScanMessage(null);
      setScanError(failure);
      announceStatus(failure.message);
    }
  };

  const handleSearchNow = () => {
    runDetached(runScan());
  };

  const panelError = crmPanelError(list.loadError, {
    resource: "possible duplicates",
    onRetry: list.onRetry,
  });

  const refreshNotice = crmRefreshNotice(list.refreshError, {
    resource: "possible duplicates",
    onRetry: list.onRetry,
  });

  const showSkeleton =
    (probingInitialConfidence && !list.loadError) ||
    (list.isLoading && list.rows.length === 0 && !list.loadError);

  const hasActiveFilter = activeConfidence !== "all" || activeKind !== "all";

  const currentFilters: DuplicateListFilters = {
    confidence: activeConfidence,
    kind: activeKind,
  };

  let listContent: ReactNode;

  if (panelError) {
    listContent = (
      <Alert variant="destructive">
        <AlertCircle aria-hidden="true" />
        <AlertTitle>{panelError.title}</AlertTitle>
        <AlertDescription>
          <p>{panelError.message}</p>
          {panelError.onRetry ? (
            <Button size="sm" variant="outline" onClick={panelError.onRetry}>
              Retry
            </Button>
          ) : null}
        </AlertDescription>
      </Alert>
    );
  } else if (showSkeleton) {
    listContent = <DuplicatesListSkeleton />;
  } else if (list.rows.length === 0) {
    listContent = (
      <div className="rounded-lg border bg-card">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Users aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>
              {hasActiveFilter
                ? "No pairs match these filters."
                : "No possible duplicates."}
            </EmptyTitle>
            <EmptyDescription>
              {hasActiveFilter
                ? "Clear the filters to see all open duplicate pairs."
                : "Open duplicate pairs will appear here when found."}
            </EmptyDescription>
          </EmptyHeader>
          {hasActiveFilter ? (
            <EmptyContent>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  allConfidenceRef.current?.focus();
                  runDetached(
                    setParams(
                      { confidence: "all", kind: null },
                      { history: "push" },
                    ),
                  );
                }}
              >
                Clear filters
              </Button>
            </EmptyContent>
          ) : null}
        </Empty>
      </div>
    );
  } else {
    listContent = (
      <section
        aria-label="Possible duplicate pairs"
        className="flex flex-col gap-4"
      >
        <ul className="flex flex-col gap-3">
          {list.rows.map((row) => (
            <DuplicatePairCard
              key={row.pairId}
              row={row}
              filters={currentFilters}
            />
          ))}
        </ul>
        {list.hasMore ? (
          <div className="flex justify-center">
            <Button
              variant="outline"
              size="sm"
              disabled={list.isFetchingMore}
              onClick={list.loadMore}
            >
              {list.isFetchingMore ? <Spinner /> : null}
              Show more
            </Button>
          </div>
        ) : null}
      </section>
    );
  }

  return (
    <PageShell
      title={CRM_DUPLICATES_PAGE_META.title}
      description={CRM_DUPLICATES_PAGE_META.description}
      density={CRM_DUPLICATES_PAGE_META.density}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <CrmRefreshButton
            refreshing={list.isUpdating}
            onRefresh={list.onRefresh}
          />
          <Button size="sm" disabled={scan.isPending} onClick={handleSearchNow}>
            {scan.isPending ? (
              <Spinner />
            ) : (
              <Search aria-hidden="true" className="size-4" />
            )}
            Search now
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-3 rounded-lg border bg-card p-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              Confidence
            </span>
            <ToggleGroup
              aria-label="Filter by confidence"
              variant="outline"
              size="sm"
              spacing={1}
              value={[activeConfidence]}
              onValueChange={handleConfidenceChange}
              className="flex-wrap"
            >
              {CONFIDENCE_OPTIONS.map((option) => (
                <ToggleGroupItem
                  key={option.value}
                  value={option.value}
                  ref={option.value === "all" ? allConfidenceRef : undefined}
                >
                  {option.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              Record kind
            </span>
            <ToggleGroup
              aria-label="Filter by record kind"
              variant="outline"
              size="sm"
              spacing={1}
              value={[activeKind]}
              onValueChange={handleKindChange}
              className="flex-wrap"
            >
              {KIND_OPTIONS.map((option) => (
                <ToggleGroupItem key={option.value} value={option.value}>
                  {option.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        </div>

        {scanMessage ? (
          <div className="flex items-start gap-3 rounded-lg border border-info/25 bg-info/10 px-4 py-3 text-sm text-foreground">
            <Search
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-info"
            />
            <div className="flex flex-col gap-0.5">
              <p className="font-medium">Duplicate search</p>
              <p>{scanMessage}</p>
            </div>
          </div>
        ) : null}

        {scanError ? (
          <Alert variant="destructive">
            <AlertCircle aria-hidden="true" />
            <AlertTitle>{scanError.title}</AlertTitle>
            <AlertDescription>{scanError.message}</AlertDescription>
          </Alert>
        ) : null}

        {refreshNotice ? (
          <Alert variant="warning">
            <AlertCircle aria-hidden="true" />
            <AlertTitle>{refreshNotice.title}</AlertTitle>
            <AlertDescription>
              <p>{refreshNotice.message}</p>
              <Button
                size="sm"
                variant="outline"
                onClick={refreshNotice.onRetry}
              >
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        {listContent}
      </div>
    </PageShell>
  );
}
