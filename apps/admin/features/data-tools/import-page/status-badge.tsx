import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { Badge } from "@asym/ui/components/shadcn/badge";
import {
  CircleCheckIcon,
  CirclePauseIcon,
  CircleXIcon,
  ClipboardCheckIcon,
  ClockIcon,
  FileSearchIcon,
  HourglassIcon,
  OctagonXIcon,
  PencilIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ComponentProps } from "react";

type Status = ImportAnswer["status"];

const LOOKS = {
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
} as const satisfies Record<
  Status["code"],
  { variant: ComponentProps<typeof Badge>["variant"]; icon: LucideIcon }
>;

export function StatusBadge({ status }: { status: Status }) {
  const { variant, icon: Icon } = LOOKS[status.code];

  return (
    <Badge variant={variant} data-status={status.code}>
      <Icon aria-hidden="true" />
      {status.label}
    </Badge>
  );
}
