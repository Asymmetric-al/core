"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import {
  DropdownMenuGroup,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import { cn } from "@asym/ui/lib/utils";
import { ChevronDown } from "lucide-react";

import { useSetSupportConversationStatus } from "../../hooks/use-support-mutations";
import { CONVERSATION_STATUS_LABELS } from "../../lib/status-labels";
import { SUPPORT_CONVERSATION_STATUSES } from "../../types/conversation";
import type {
  SupportConversation,
  SupportConversationStatus,
} from "../../types/conversation";

interface ConversationStatusMenuProps {
  conversation: SupportConversation;
}

const STATUS_LABELS = CONVERSATION_STATUS_LABELS;

const STATUS_TRIGGER_TONES: Record<SupportConversationStatus, string> = {
  open: "bg-warning",
  pending: "bg-muted-foreground",
  snoozed: "bg-chart-3",
  resolved: "bg-success",
};

export function ConversationStatusMenu({
  conversation,
}: ConversationStatusMenuProps) {
  const setStatus = useSetSupportConversationStatus();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button type="button" variant="outline" size="sm">
            <span
              aria-hidden="true"
              className={cn(
                "size-2 rounded-full",
                STATUS_TRIGGER_TONES[conversation.status],
              )}
            />
            {STATUS_LABELS[conversation.status]}
            <ChevronDown aria-hidden="true" />
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Set status</DropdownMenuLabel>

          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup
            value={conversation.status}
            onValueChange={(status: SupportConversationStatus) =>
              setStatus.mutate({
                conversationId: conversation.id,
                status,
              })
            }
          >
            {SUPPORT_CONVERSATION_STATUSES.filter(
              (status) =>
                status !== "snoozed" || conversation.status === "snoozed",
            ).map((status) => (
              <DropdownMenuRadioItem
                key={status}
                value={status}
                disabled={status === "snoozed"}
                closeOnClick
              >
                {STATUS_LABELS[status]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
