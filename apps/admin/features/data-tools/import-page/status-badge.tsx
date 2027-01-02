import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import type {
  SecondLabel,
  SecondLabelCode,
} from "@asym/api/admin/imports-migration/reversal-answers";
import { Badge } from "@asym/ui/components/shadcn/badge";
import {
  CircleCheckIcon,
  CircleHelpIcon,
  CirclePauseIcon,
  CircleSlash2Icon,
  CircleXIcon,
  ClipboardCheckIcon,
  ClockIcon,
  FileSearchIcon,
  HourglassIcon,
  ListChecksIcon,
  OctagonXIcon,
  PencilIcon,
  RotateCcwIcon,
  Trash2Icon,
  TriangleAlertIcon,
  Undo2Icon,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ComponentProps } from "react";

type Status = ImportAnswer["status"];

interface Look {
  readonly variant: ComponentProps<typeof Badge>["variant"];
  readonly icon: LucideIcon;
}

export const LOOKS = {
  draft: { variant: "secondary", icon: PencilIcon },
  checking_file: { variant: "info", icon: FileSearchIcon },
  ready_to_review: { variant: "info", icon: ClipboardCheckIcon },
  waiting_to_start: { variant: "info", icon: ClockIcon },
  importing: { variant: "info", icon: HourglassIcon },
  stopping: { variant: "info", icon: CirclePauseIcon },
  done: { variant: "success", icon: CircleCheckIcon },
  needs_attention: { variant: "warning", icon: TriangleAlertIcon },
  stopped: { variant: "warning", icon: OctagonXIcon },
  failed: { variant: "destructive", icon: CircleXIcon },
  discarded: { variant: "secondary", icon: Trash2Icon },
} as const satisfies Record<Status["code"], Look>;

const UNKNOWN: Look = { variant: "secondary", icon: CircleHelpIcon };

const lookByCode = new Map<string, Look>(Object.entries(LOOKS));

export function StatusBadge({
  status,
}: {
  status: Readonly<Record<keyof Status, string>>;
}) {
  const { variant, icon: Icon } = lookByCode.get(status.code) ?? UNKNOWN;

  return (
    <Badge variant={variant} data-status={status.code}>
      <Icon aria-hidden="true" />
      {status.label}
    </Badge>
  );
}

export const REVERSAL_LOOKS = {
  prepared: { variant: "outline", icon: ListChecksIcon },
  reversing: { variant: "info", icon: RotateCcwIcon },
  reversed: { variant: "success", icon: Undo2Icon },
  partly_reversed: { variant: "warning", icon: CircleSlash2Icon },
} as const satisfies Record<SecondLabelCode, Look>;

export function ReversalBadge({
  label: second,
}: {
  label: SecondLabel | null | undefined;
}) {
  if (!second) {
    return null;
  }

  const { variant, icon: Icon } = REVERSAL_LOOKS[second.code];

  return (
    <Badge variant={variant} data-reversal={second.code}>
      <Icon aria-hidden="true" />
      {second.label}
    </Badge>
  );
}
