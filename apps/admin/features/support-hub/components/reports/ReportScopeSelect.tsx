"use client";

import { SearchableSelect } from "@asym/ui/components/shadcn/searchable-select";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SelectControlLabel,
} from "@asym/ui/components/shadcn/select";
import * as React from "react";

import { useReportScope } from "../../hooks/use-report-scope";
import { useSupportReportRouteState } from "../../lib/report-state";

import type { SupportReportScopeKind } from "../../types";

interface ReportScopeSelectProps {
  lockKind?: SupportReportScopeKind;
  kinds?: SupportReportScopeKind[];
}

const DEFAULT_KINDS: SupportReportScopeKind[] = [
  "all",
  "inbox",
  "agent",
  "team",
  "label",
];

export function ReportScopeSelect({
  lockKind,
  kinds = DEFAULT_KINDS,
}: ReportScopeSelectProps) {
  const { state, setState } = useSupportReportRouteState(
    lockKind ? undefined : kinds,
  );

  const activeKind = lockKind ?? state.scopeKind;

  const kindLabel = (kind: string) =>
    kind.charAt(0).toUpperCase() + kind.slice(1);

  const { source } = useReportScope(activeKind);
  const options = source?.data ?? [];

  const linkedId =
    state.scopeKind === activeKind || state.scopeKind === "all"
      ? state.scopeId
      : "";

  const selectedScopeId = linkedId || options[0]?.id || "";

  React.useEffect(() => {
    if (
      lockKind &&
      source?.isReady &&
      !selectedScopeId &&
      state.scopeKind !== "all"
    ) {
      setState({ scopeKind: "all", scopeId: "" });
    } else if (
      selectedScopeId &&
      (state.scopeKind !== activeKind || state.scopeId !== selectedScopeId)
    ) {
      setState({ scopeKind: activeKind, scopeId: selectedScopeId });
    }
  }, [
    activeKind,
    lockKind,
    selectedScopeId,
    setState,
    source?.isReady,
    state.scopeKind,
    state.scopeId,
  ]);

  const plural = activeKind === "inbox" ? "inboxes" : `${activeKind}s`;
  let status: string | undefined;

  if (source?.isError && !source.isStale) {
    status = `${kindLabel(plural)} unavailable.`;
  } else if (source?.isLoading) {
    status = `Loading ${plural}…`;
  } else if (
    source?.isReady &&
    linkedId &&
    !options.some((row) => row.id === linkedId)
  ) {
    status = `The selected ${activeKind} is unavailable. Choose another ${activeKind} or reset the report.`;
  } else if (source?.isReady && options.length === 0 && !lockKind) {
    status =
      activeKind === "team"
        ? "No teams yet. Create a team in Support settings."
        : `No ${plural} available.`;
  }

  return (
    <div className="flex max-w-full flex-wrap items-end gap-2">
      {lockKind ? null : (
        <div className="flex w-28 flex-col gap-1.5 sm:w-35">
          <Select<SupportReportScopeKind>
            items={kinds.map((kind) => ({
              value: kind,
              label: kindLabel(kind),
            }))}
            value={activeKind}
            onValueChange={(value) => {
              if (value === null) {
                return;
              }

              setState({
                scopeKind: value,
                scopeId: "",
              });
            }}
          >
            <SelectControlLabel>Scope</SelectControlLabel>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {kinds.map((kind) => (
                <SelectItem key={kind} value={kind}>
                  {kindLabel(kind)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {lockKind === "inbox" &&
      source?.isReady &&
      !options.length &&
      !linkedId ? (
        <p className="text-sm text-muted-foreground">All inboxes</p>
      ) : null}
      {status ? (
        <p role="status" className="text-sm text-muted-foreground">
          {status}
        </p>
      ) : null}
      {options.length > 0 ? (
        <div className="flex min-w-36 flex-col gap-1.5 text-sm font-medium leading-none max-sm:flex-1 sm:min-w-45">
          <SearchableSelect
            items={options.map((option) => ({
              value: option.id,
              label: option.name,
            }))}
            value={selectedScopeId}
            onValueChange={(value) => {
              if (value === null) {
                return;
              }

              setState({ scopeKind: activeKind, scopeId: value });
            }}
            label={kindLabel(activeKind)}
            labelClassName="text-sm font-medium"
          />
        </div>
      ) : null}
    </div>
  );
}
