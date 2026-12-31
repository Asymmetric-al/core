import { foldForSearch } from "@asym/lib/search-text";

import { isPastDue, minutesBetween, toDate } from "./time";
import { SUPPORT_CONVERSATION_STATUSES } from "../types/conversation";

import type {
  SupportConversation,
  SupportConversationStatus,
  SupportInboxStats,
  SupportInboxStatusBucket,
  SupportInboxView,
  SupportLabel,
} from "../types";

export function matchesLabel(label: SupportLabel, query: string) {
  const search = query.trim().toLocaleLowerCase();

  return (
    label.name.toLocaleLowerCase().includes(search) ||
    label.slug.toLocaleLowerCase().includes(search)
  );
}

/**
 * Drops labels named like a badge already shown beside them (a priority of
 * "Urgent" next to an "Urgent" label), so the same word is not shown twice.
 */
export function labelsWithoutName(
  labels: SupportLabel[],
  name: string | null | undefined,
): SupportLabel[] {
  if (!name) {
    return labels;
  }

  const shown = name.trim().toLowerCase();

  return labels.filter((label) => label.name.trim().toLowerCase() !== shown);
}

const ACTIVE_STATUSES: ReadonlySet<SupportConversationStatus> = new Set([
  "open",
  "pending",
]);

function isActiveStatus(status: SupportConversationStatus): boolean {
  return ACTIVE_STATUSES.has(status);
}

export function selectByStatus(
  rows: SupportConversation[],
  status: SupportConversationStatus | "all",
): SupportConversation[] {
  if (status === "all") {
    return rows;
  }

  return rows.filter((row) => row.status === status);
}

export function selectMine(
  rows: SupportConversation[],
  agentId: string | null | undefined,
): SupportConversation[] {
  if (!agentId) {
    return [];
  }

  return rows.filter((row) => row.assignee?.id === agentId);
}

export function selectUnassigned(
  rows: SupportConversation[],
): SupportConversation[] {
  return rows.filter(
    (row) => row.assignee === null && row.status !== "resolved",
  );
}

export function selectPastDue(
  rows: SupportConversation[],
  now: Date | string = new Date(),
): SupportConversation[] {
  return rows.filter((row) => {
    if (!isActiveStatus(row.status)) {
      return false;
    }

    if (row.firstRespondedAt === null) {
      return isPastDue(row.firstResponseDueAt, now);
    }

    return isPastDue(row.nextResponseDueAt, now);
  });
}

export function selectEscalated(
  rows: SupportConversation[],
): SupportConversation[] {
  return rows.filter(
    (row) => row.escalatedAt !== null && isActiveStatus(row.status),
  );
}

export function selectWaitingOnAgent(
  rows: SupportConversation[],
): SupportConversation[] {
  return rows.filter(
    (row) =>
      isActiveStatus(row.status) && row.lastMessageDirection === "inbound",
  );
}

export function selectWaitingOnDonor(
  rows: SupportConversation[],
): SupportConversation[] {
  return rows.filter(
    (row) =>
      isActiveStatus(row.status) && row.lastMessageDirection === "outbound",
  );
}

/**
 * Drives the `?view=` tabs (`ViewTabs`). Falls through to the input
 * rows when `view === "all"` so consumers can use this as the single entry
 * point without branching.
 */
export function selectByView(
  rows: SupportConversation[],
  view: SupportInboxView,
  agentId: string | null | undefined,
  now: Date | string = new Date(),
): SupportConversation[] {
  switch (view) {
    case "all": {
      return rows;
    }

    case "mine": {
      return selectMine(rows, agentId);
    }

    case "unassigned": {
      return selectUnassigned(rows);
    }

    case "past-due": {
      return selectPastDue(rows, now);
    }

    case "escalated": {
      return selectEscalated(rows);
    }

    default: {
      view satisfies never;

      return rows;
    }
  }
}

/**
 * Route-state filters that `selectConversations` applies for the board,
 * the table and the view-tab counts.
 */
export interface SupportConversationFilter {
  view: SupportInboxView;
  status: SupportConversationStatus | "all";
  inboxId?: string;
  q: string;
  labelSlugs: string[];
  assignee: string;
  agentId: string | null;
  now?: Date | string;
}

function filterByAssignee(
  rows: SupportConversation[],
  assignee: string,
  agentId: string | null,
): SupportConversation[] {
  if (assignee.length === 0) {
    return rows;
  }

  if (assignee === "unassigned") {
    return rows.filter((row) => row.assignee === null);
  }

  if (assignee === "me") {
    if (!agentId) {
      return [];
    }

    return rows.filter((row) => row.assignee?.id === agentId);
  }

  return rows.filter((row) => row.assignee?.id === assignee);
}

function filterByLabelSlugs(
  rows: SupportConversation[],
  labelSlugs: string[],
): SupportConversation[] {
  if (labelSlugs.length === 0) {
    return rows;
  }

  const wanted = new Set(labelSlugs);

  return rows.filter((row) =>
    row.labels.some((label) => wanted.has(label.slug)),
  );
}

function filterByQuery(
  rows: SupportConversation[],
  q: string,
): SupportConversation[] {
  const term = foldForSearch(q.trim());

  if (term.length === 0) {
    return rows;
  }

  return rows.filter((row) => {
    const haystack = [
      row.subject,
      row.externalContactEmail ?? "",
      row.externalContactName ?? "",
      row.requestCallback ?? "",
    ].join(" ");

    return foldForSearch(haystack).includes(term);
  });
}

export function asksForOwnWork({
  view,
  assignee,
}: Pick<SupportConversationFilter, "assignee" | "view">): boolean {
  return view === "mine" || assignee === "me";
}

export function isForOwnWork({
  view,
  assignee,
  agentId,
}: Pick<SupportConversationFilter, "agentId" | "assignee" | "view">): boolean {
  return (
    agentId !== null &&
    (asksForOwnWork({ view, assignee }) || assignee === agentId)
  );
}

export function selectConversations(
  rows: SupportConversation[],
  filter: SupportConversationFilter,
  restOfMine: SupportConversation[] = [],
): SupportConversation[] {
  const now = filter.now ?? new Date();
  const all = isForOwnWork(filter) ? [...rows, ...restOfMine] : rows;
  const byView = selectByView(all, filter.view, filter.agentId, now);

  const byInbox = filter.inboxId
    ? byView.filter((row) => row.inboxId === filter.inboxId)
    : byView;

  const byStatus = selectByStatus(byInbox, filter.status);

  const byAssignee = filterByAssignee(
    byStatus,
    filter.assignee,
    filter.agentId,
  );

  const byLabel = filterByLabelSlugs(byAssignee, filter.labelSlugs);

  return filterByQuery(byLabel, filter.q);
}

/**
 * Average wall-clock minutes from `firstMessageAt` to `firstRespondedAt`
 * across the conversations that have been responded to. Returns 0
 * when no row qualifies so the stat-card never renders `NaN`.
 */
export function computeAverageFirstResponseMinutes(
  rows: SupportConversation[],
): number {
  const minutes: number[] = [];

  for (const row of rows) {
    if (row.firstRespondedAt === null) {
      continue;
    }

    const delta = minutesBetween(row.firstMessageAt, row.firstRespondedAt);

    if (delta === null) {
      continue;
    }

    if (!Number.isFinite(delta) || delta < 0) {
      continue;
    }

    minutes.push(delta);
  }

  if (minutes.length === 0) {
    return 0;
  }

  const sum = minutes.reduce((acc, value) => acc + value, 0);

  return Math.round(sum / minutes.length);
}

/**
 * Count of conversations whose `resolvedAt` is on or after `sinceIso`.
 * The stat-card uses local-midnight as the cutoff for "resolved today".
 */
export function countResolvedSince(
  rows: SupportConversation[],
  sinceIso: string,
): number {
  const cutoff = toDate(sinceIso).getTime();
  let count = 0;

  for (const row of rows) {
    if (row.resolvedAt === null) {
      continue;
    }

    if (toDate(row.resolvedAt).getTime() >= cutoff) {
      count += 1;
    }
  }

  return count;
}

export function computeInboxStats(
  rows: SupportConversation[],
  now: Date | string = new Date(),
  inboxId: string | null = null,
): SupportInboxStats {
  const filteredRows = inboxId
    ? rows.filter((row) => row.inboxId === inboxId)
    : rows;

  const buckets: SupportInboxStatusBucket[] = SUPPORT_CONVERSATION_STATUSES.map(
    (status) => {
      const count = filteredRows.filter((row) => row.status === status).length;

      return {
        status,
        count,
        deltaPercent: null,
      };
    },
  );

  const generatedAt = toDate(now);

  const startOfDay = new Date(
    generatedAt.getFullYear(),
    generatedAt.getMonth(),
    generatedAt.getDate(),
  ).toISOString();

  return {
    inboxId,
    generatedAt: generatedAt.toISOString(),
    total: filteredRows.length,
    totalDelta: null,
    buckets,
    pastDueCount: selectPastDue(filteredRows, now).length,
    escalatedCount: selectEscalated(filteredRows).length,
    waitingOnAgentCount: selectWaitingOnAgent(filteredRows).length,
    waitingOnDonorCount: selectWaitingOnDonor(filteredRows).length,
    averageFirstResponseMinutes:
      computeAverageFirstResponseMinutes(filteredRows),
    resolvedTodayCount: countResolvedSince(filteredRows, startOfDay),
  };
}
