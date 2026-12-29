"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";

import { CONVERSATION_STATUS_LABELS } from "../../lib/status-labels";
import { SUPPORT_CONVERSATION_STATUSES } from "../../types/conversation";
import type { SupportConversationStatus } from "../../types/conversation";

type StatusFilterValue = SupportConversationStatus | "all";

interface StatusFilterProps {
  value: StatusFilterValue;
  onValueChange: (next: StatusFilterValue) => void;
}

const STATUS_LABELS: Record<StatusFilterValue, string> = {
  all: "All statuses",
  ...CONVERSATION_STATUS_LABELS,
};

export function StatusFilter({ value, onValueChange }: StatusFilterProps) {
  return (
    <Select<StatusFilterValue>
      items={[
        { value: "all", label: STATUS_LABELS.all },
        ...SUPPORT_CONVERSATION_STATUSES.map((status) => ({
          value: status,
          label: STATUS_LABELS[status],
        })),
      ]}
      value={value}
      onValueChange={(next) => {
        if (next !== null) {
          onValueChange(next);
        }
      }}
    >
      <div className="w-full sm:w-40">
        <SelectTrigger aria-label="Status filter" className="w-full">
          <SelectValue placeholder="All statuses" />
        </SelectTrigger>
      </div>
      <SelectContent align="start">
        <SelectItem value="all">{STATUS_LABELS.all}</SelectItem>
        {SUPPORT_CONVERSATION_STATUSES.map((status) => (
          <SelectItem key={status} value={status}>
            {STATUS_LABELS[status]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
