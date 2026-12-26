"use client";

import { useSupportAgents, useSupportTeams } from "./use-support-agents";
import { useSupportInboxes } from "./use-support-inbox-settings";
import { useSupportLabels } from "./use-support-labels";

import type { SupportReportScopeKind } from "../types";

type ScopeSource = ReturnType<
  | typeof useSupportAgents
  | typeof useSupportInboxes
  | typeof useSupportLabels
  | typeof useSupportTeams
>;

interface ReportScopeSources {
  labels: ReturnType<typeof useSupportLabels>;
  source: ScopeSource | null;
}

export function useReportScope(
  kind: SupportReportScopeKind,
): ReportScopeSources {
  const agents = useSupportAgents({ enabled: kind === "agent" });
  const inboxes = useSupportInboxes({ enabled: kind === "inbox" });
  const labels = useSupportLabels();
  const teams = useSupportTeams({ enabled: kind === "team" });

  const source = {
    all: null,
    agent: agents,
    inbox: inboxes,
    label: labels,
    team: teams,
  }[kind];

  return { labels, source };
}
