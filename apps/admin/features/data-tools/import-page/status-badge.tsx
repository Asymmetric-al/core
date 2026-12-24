import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { Badge } from "@asym/ui/components/shadcn/badge";
import {
  CircleCheckIcon,
  ClipboardCheckIcon,
  FileSearchIcon,
  HourglassIcon,
  PencilIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ComponentProps } from "react";

type Status = ImportAnswer["status"];

const LOOKS = {
  draft: { variant: "secondary", icon: PencilIcon },
  checking_file: { variant: "info", icon: FileSearchIcon },
  ready_to_review: { variant: "info", icon: ClipboardCheckIcon },
  importing: { variant: "info", icon: HourglassIcon },
  done: { variant: "success", icon: CircleCheckIcon },
  needs_attention: { variant: "warning", icon: TriangleAlertIcon },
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
