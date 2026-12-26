"use client";

import { eveEngineeringMonitorsAnswerSchema } from "@asym/api/eve/engineering-monitors/answer";
import type { EveEngineeringMonitorsAnswer } from "@asym/api/eve/engineering-monitors/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Activity } from "lucide-react";
import { useState } from "react";

import { EveSectionEmpty, formatStatusLabel } from "./section-states";

import {
  readRoute,
  unreadAnswer,
} from "@/features/mission-control/route-answer";

const QUERY_KEY = ["admin", "eve", "engineering-monitors"] as const;

const FINDINGS_PAGE_SIZE = 50;

function loadMonitors(findingsOffset: number, fetcher = ownApiFetch) {
  const search = findingsOffset > 0 ? `?findingsOffset=${findingsOffset}` : "";

  return readRoute(
    () =>
      fetcher(`/api/admin/eve/engineering-monitors${search}`, {
        credentials: "same-origin",
        headers: { accept: "application/json" },
      }),
    eveEngineeringMonitorsAnswerSchema,
    {
      refused: "Could not load engineering monitors.",
      unread: unreadAnswer("Engineering monitors"),
    },
  );
}

function label(value: string): string {
  return value
    .split("_")
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join(" ");
}

function monitorStatusLabel(enabled: boolean, paused: boolean): string {
  if (!enabled) {
    return "Disabled";
  }

  return paused ? "Paused" : "Enabled";
}

function findingsRangeLabel({
  findings,
  findingsOffset = 0,
  findingsTotal,
}: EveEngineeringMonitorsAnswer): string {
  if (findingsTotal === undefined) {
    return `Showing the ${findings.length} most recently observed findings.`;
  }

  return findings.length > 0
    ? `Showing findings ${findingsOffset + 1}–${findingsOffset + findings.length} of ${findingsTotal}, most recently observed first.`
    : `No findings on this page. ${findingsTotal} findings in all.`;
}

export function EveEngineeringMonitorsPanel() {
  const { formatDateTime } = useLocaleFormat();
  const [findingsOffset, setFindingsOffset] = useState(0);

  const query = useQuery({
    queryKey: [...QUERY_KEY, findingsOffset],
    queryFn: () => loadMonitors(findingsOffset),
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    refetchInterval: 30_000,
    retry: false,
  });

  const findings = query.data?.findings ?? [];
  const findingsTotal = query.data?.findingsTotal ?? findings.length;
  const shownThrough = (query.data?.findingsOffset ?? 0) + findings.length;

  return (
    <Card id="eve-engineering-monitors">
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          <span className="flex items-center gap-2">
            <Activity aria-hidden="true" className="size-5" />
            Engineering health monitors
          </span>
        </CardTitle>
        <CardDescription>
          Exact six-signal allowlist with safe evidence, stable dedupe, current
          run health, and app-owned pause state. Product scanning is
          unavailable.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {query.isError ? (
          <Alert variant="destructive">
            <AlertDescription>{query.error.message}</AlertDescription>
          </Alert>
        ) : null}
        {query.isLoading ? (
          <div
            role="status"
            className="grid gap-3 md:grid-cols-2 lg:grid-cols-3"
          >
            <span className="sr-only">Loading engineering monitors…</span>
            {Array.from({ length: 6 }, (_, index) => (
              <Skeleton key={index} className="h-24" />
            ))}
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {(query.data?.configs ?? []).map((config) => {
              const latest = config.lastRun;

              return (
                <div key={config.id} className="rounded-lg border p-4">
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-sm font-medium">{label(config.type)}</p>
                    <Badge
                      variant={
                        config.enabled && !config.paused
                          ? "default"
                          : "secondary"
                      }
                    >
                      {monitorStatusLabel(config.enabled, config.paused)}
                    </Badge>
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {latest
                      ? `Last run: ${label(latest.status)} · ${latest.findingCount} findings`
                      : "No run recorded."}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Destination: {label(config.destinationPolicy.kind)}
                  </p>
                </div>
              );
            })}
          </div>
        )}

        <section aria-labelledby="engineering-findings-heading">
          <h3 id="engineering-findings-heading" className="text-sm font-medium">
            Recently observed findings
          </h3>
          {findingsOffset > 0 || findingsTotal > findings.length ? (
            <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                {query.data ? findingsRangeLabel(query.data) : null}
              </p>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={query.isPlaceholderData || findingsOffset === 0}
                  onClick={() => {
                    setFindingsOffset(
                      Math.max(0, findingsOffset - FINDINGS_PAGE_SIZE),
                    );
                  }}
                >
                  Newer findings
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={
                    query.isPlaceholderData || shownThrough >= findingsTotal
                  }
                  onClick={() => {
                    setFindingsOffset(findingsOffset + FINDINGS_PAGE_SIZE);
                  }}
                >
                  Older findings
                </Button>
              </div>
            </div>
          ) : null}
          <ul className="mt-3 divide-y rounded-lg border px-4">
            {findings.map((finding) => (
              <li
                key={finding.id}
                className="flex flex-wrap items-start justify-between gap-3 py-3"
              >
                <div>
                  <p className="text-sm font-medium">
                    {label(finding.signalType)} · {finding.targetId}
                  </p>
                  <p className="mt-1 max-w-3xl text-xs text-muted-foreground">
                    {finding.decisionSummary}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Last observed {formatDateTime(finding.lastObservedAt)}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Badge variant="outline">
                    {formatStatusLabel(finding.severity)}
                  </Badge>
                  <Badge variant="secondary">
                    {formatStatusLabel(finding.status)}
                  </Badge>
                </div>
              </li>
            ))}
            {query.isSuccess && findingsTotal === 0 ? (
              <li className="py-4 text-sm text-muted-foreground">
                <EveSectionEmpty
                  title="No engineering-health findings."
                  description="New findings will appear here after a monitor run."
                />
              </li>
            ) : null}
          </ul>
        </section>
      </CardContent>
    </Card>
  );
}
