"use client";

import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { cn } from "@asym/ui/lib/utils";
import { AlertTriangle, Clock, UserRound } from "lucide-react";

import { useSupportInboxCover } from "../../hooks/use-support-inbox-settings";
import { contactLabel, contactLine } from "../../lib/conversation-origin";
import { useSupportNow } from "../../lib/now";
import { labelsWithoutName } from "../../lib/selectors";
import { snoozeReminder } from "../../lib/snooze";
import {
  CONVERSATION_PRIORITY_LABELS as PRIORITY_LABELS,
  CONVERSATION_STATUS_LABELS as STATUS_LABELS,
} from "../../lib/status-labels";
import { isPastDue, minutesBetween } from "../../lib/time";
import { LABEL_BADGE_VARIANTS } from "../labels/label-badge-variants";
import { RelativeTime } from "../RelativeTime";

import type {
  SupportAssignee,
  SupportConversation,
  SupportConversationStatus,
  SupportLabel,
  SupportPriority,
} from "../../types";
import type { ComponentProps, ReactNode } from "react";

type BadgeVariant = ComponentProps<typeof Badge>["variant"];

const STATUS_VARIANTS: Record<SupportConversationStatus, BadgeVariant> = {
  open: "info",
  pending: "secondary",
  snoozed: "outline",
  resolved: "success",
};

const PRIORITY_VARIANTS: Record<SupportPriority, BadgeVariant> = {
  urgent: "destructive",
  high: "warning",
  normal: "secondary",
  low: "outline",
};

export function StatusCell({ status }: { status: SupportConversationStatus }) {
  return (
    <Badge variant={STATUS_VARIANTS[status]}>{STATUS_LABELS[status]}</Badge>
  );
}

export function PriorityCell({ priority }: { priority: SupportPriority }) {
  return (
    <Badge variant={PRIORITY_VARIANTS[priority]}>
      {PRIORITY_LABELS[priority]}
    </Badge>
  );
}

export function ReminderText({ row }: { row: SupportConversation }) {
  const reminder = snoozeReminder(row, useSupportNow());

  return reminder ? (
    <span className="text-xs text-muted-foreground">{reminder}</span>
  ) : null;
}

export function DonorCell({ row }: { row: SupportConversation }) {
  const line = contactLine(row);

  return (
    <div className="flex min-w-0 flex-col">
      <span className="truncate text-sm font-medium text-foreground">
        {contactLabel(row)}
      </span>
      {line ? (
        <span className="truncate text-xs text-muted-foreground">{line}</span>
      ) : null}
    </div>
  );
}

export function SubjectCell({ row }: { row: SupportConversation }) {
  const nowIso = useSupportNow();
  const showAlert = row.escalatedAt !== null;

  const showPastDue =
    row.firstResponseDueAt !== null &&
    row.firstRespondedAt === null &&
    isPastDue(row.firstResponseDueAt, nowIso);

  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="flex min-w-0 flex-col">
        <span className="line-clamp-2 text-sm font-medium break-words text-foreground">
          {row.subject}
        </span>
        <ReminderText row={row} />
      </span>
      {showAlert ? (
        <AlertTriangle
          aria-label="Escalated"
          className="size-3.5 shrink-0 text-destructive"
        />
      ) : null}
      {showPastDue ? (
        <Clock
          aria-label="Past its reply target"
          className="size-3.5 shrink-0 text-destructive"
        />
      ) : null}
    </div>
  );
}

export function AssigneeCell({
  assignee,
}: {
  assignee: SupportAssignee | null;
}) {
  if (!assignee) {
    return (
      <span className="inline-flex items-center gap-2 text-sm text-muted-foreground">
        <span
          className="flex size-6 items-center justify-center rounded-full border border-dashed border-warning/40 text-warning"
          aria-hidden
        >
          <UserRound className="size-3" />
        </span>
        Unassigned
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-2">
      <Avatar size="sm">
        <AvatarImage
          src={assignee.avatarUrl ?? undefined}
          alt={assignee.name}
        />
        <AvatarFallback>{assignee.name.charAt(0)}</AvatarFallback>
      </Avatar>
      <span className="truncate text-sm text-foreground">{assignee.name}</span>
    </span>
  );
}

export function LabelsCell({
  labels: allLabels,
  shownPriority,
}: {
  labels: SupportLabel[];
  /** The priority the row already shows; a label of that name is dropped. */
  shownPriority?: SupportPriority;
}) {
  const labels = labelsWithoutName(
    allLabels,
    shownPriority ? PRIORITY_LABELS[shownPriority] : null,
  );

  if (labels.length === 0) {
    return <span className="text-sm text-muted-foreground">—</span>;
  }

  const visible = labels.slice(0, 2);
  const overflow = labels.length - visible.length;

  return (
    <div className="flex flex-wrap items-center gap-1">
      {visible.map((label) => (
        <Badge key={label.id} variant={LABEL_BADGE_VARIANTS[label.tone]}>
          {label.name}
        </Badge>
      ))}
      {overflow > 0 ? (
        <span className="text-xs font-semibold text-muted-foreground">
          +{overflow}
        </span>
      ) : null}
    </div>
  );
}

export function RelativeTimeCell({ value }: { value: string | null }) {
  if (!value) {
    return <span className="text-sm text-muted-foreground">—</span>;
  }

  return (
    <span className="text-sm tabular-nums text-muted-foreground">
      <RelativeTime value={value} compact />
    </span>
  );
}

/**
 * Donor-care "waiting time": for active conversations awaiting an agent it's
 * the time since the donor's most recent inbound message; otherwise dashes.
 */
export function WaitingTimeCell({ row }: { row: SupportConversation }) {
  const nowIso = useSupportNow();

  if (row.status !== "open" && row.status !== "pending") {
    return <span className="text-sm text-muted-foreground">—</span>;
  }

  if (row.lastMessageDirection !== "inbound") {
    return <span className="text-sm text-muted-foreground">—</span>;
  }

  const since = row.lastCustomerMessageAt ?? row.lastMessageAt;
  const minutes = minutesBetween(since, nowIso);

  if (since === null || minutes === null) {
    return <span className="text-sm text-muted-foreground">—</span>;
  }

  const isOver24h = minutes >= 24 * 60;

  return (
    <span
      className={cn(
        "text-sm tabular-nums",
        isOver24h ? "text-destructive" : "text-muted-foreground",
      )}
    >
      <RelativeTime value={since} compact />
    </span>
  );
}

export function InboxCell({ inboxId }: { inboxId: string }) {
  const cover = useSupportInboxCover();
  const inbox = cover.data?.inboxes.find((entry) => entry.id === inboxId);
  let label: ReactNode = <span className="sr-only">None</span>;

  if (inboxId) {
    label = "Inbox unavailable";

    if (cover.isLoading) {
      label = "Loading inbox…";
    } else if (inbox) {
      label = inbox.name;
    }
  }

  return <span className="text-sm text-muted-foreground">{label}</span>;
}
