import {
  SHARED_GIFT_STATUS_LABELS,
  SHARED_RECEIPT_STATUS_LABELS,
  SHARED_RECORDED_OUTSIDE_ASYM_LABEL,
  sharedDisputeExcessText,
  sharedDisputeLabel,
  sharedGiftDatePhrase,
  sharedGiftDateText,
} from "@asym/api/admin/contribution-shared";
import type { SharedContributionReceiptStatus } from "@asym/api/admin/contribution-shared";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { cn } from "@asym/ui/lib/utils";
import {
  CircleCheck,
  CircleDashed,
  CircleHelp,
  Clock,
  ClockCheck,
  Eye,
  LoaderCircle,
  RotateCcw,
  Scale,
  Undo2,
  XCircle,
} from "lucide-react";

import type { Contribution, ContributionDisplayStatus } from "./types";
import type { ComponentProps } from "react";

type BadgeVariant = ComponentProps<typeof Badge>["variant"];

export const CONTRIBUTION_STATUS_PRESENTATION: Record<
  ContributionDisplayStatus,
  { icon: typeof CircleCheck; variant: BadgeVariant; label: string }
> = {
  completed: {
    icon: CircleCheck,
    variant: "success",
    label: SHARED_GIFT_STATUS_LABELS.completed,
  },
  pending: {
    icon: Clock,
    variant: "warning",
    label: SHARED_GIFT_STATUS_LABELS.pending,
  },
  needs_review: {
    icon: Eye,
    variant: "warning",
    label: SHARED_GIFT_STATUS_LABELS.needs_review,
  },
  ready_to_post: {
    icon: ClockCheck,
    variant: "info",
    label: SHARED_GIFT_STATUS_LABELS.ready_to_post,
  },
  processing: { icon: LoaderCircle, variant: "info", label: "Processing" },
  failed: {
    icon: XCircle,
    variant: "destructive-subtle",
    label: SHARED_GIFT_STATUS_LABELS.failed,
  },
  refunded: {
    icon: RotateCcw,
    variant: "outline",
    label: SHARED_GIFT_STATUS_LABELS.refunded,
  },
  reversed: {
    icon: Undo2,
    variant: "outline",
    label: SHARED_GIFT_STATUS_LABELS.reversed,
  },
};

export function ContributionStatusBadge({
  status,
}: {
  status: ContributionDisplayStatus;
}) {
  const presentation =
    CONTRIBUTION_STATUS_PRESENTATION[status] ??
    CONTRIBUTION_STATUS_PRESENTATION.pending;

  const Icon = presentation.icon;

  return (
    <Badge variant={presentation.variant}>
      <Icon aria-hidden="true" />
      {presentation.label}
    </Badge>
  );
}

export function ContributionDisputeState({
  shared,
}: {
  shared: Pick<Contribution["shared"], "dispute">;
}) {
  const label = sharedDisputeLabel(shared);
  const excess = sharedDisputeExcessText(shared);

  return label ? (
    <span className="inline-flex min-w-0 items-start gap-1.5 text-xs font-medium text-foreground">
      <Scale
        aria-hidden="true"
        className={cn(
          "mt-0.5 size-3 shrink-0",
          shared.dispute?.state === "open"
            ? "text-warning"
            : "text-destructive",
        )}
      />
      {excess ? (
        <span className="flex min-w-0 flex-col gap-0.5">
          <span>{label}</span>
          <span className="font-normal text-pretty whitespace-normal text-muted-foreground">
            {excess}
          </span>
        </span>
      ) : (
        label
      )}
    </span>
  ) : null;
}

export function RecordedOutsideAsymBadge({ shown }: { shown?: boolean }) {
  return shown ? (
    <Badge variant="secondary">{SHARED_RECORDED_OUTSIDE_ASYM_LABEL}</Badge>
  ) : null;
}

export function useContributionDateText(
  shared: Pick<Contribution["shared"], "giftDate" | "giftDatePending">,
) {
  const { formatDate } = useLocaleFormat();

  const format = (giftDate: string) =>
    formatDate(giftDate, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });

  return {
    ...sharedGiftDateText(shared, format),
    phrase: sharedGiftDatePhrase(shared, format),
  };
}

const RECEIPT_PRESENTATION: Record<
  SharedContributionReceiptStatus,
  { icon: typeof CircleCheck; className: string }
> = {
  sent: { icon: CircleCheck, className: "text-success" },
  pending: { icon: Clock, className: "text-muted-foreground" },
  failed: { icon: XCircle, className: "text-destructive" },
  not_sent: { icon: CircleDashed, className: "text-muted-foreground" },
  unavailable: { icon: CircleHelp, className: "text-muted-foreground" },
};

/** Receipt state as quiet icon + text, so a row keeps one status badge. */
export function ContributionReceiptStatus({
  status,
  label = SHARED_RECEIPT_STATUS_LABELS[status],
}: {
  status: SharedContributionReceiptStatus;
  label?: string;
}) {
  const presentation = RECEIPT_PRESENTATION[status];
  const Icon = presentation.icon;

  return (
    <span className="inline-flex items-center gap-1.5 text-sm text-foreground">
      <Icon
        aria-hidden="true"
        className={cn("size-3.5 shrink-0", presentation.className)}
      />
      {label}
    </span>
  );
}
