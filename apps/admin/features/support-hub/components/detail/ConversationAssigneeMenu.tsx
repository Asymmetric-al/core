"use client";

import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  DropdownMenuGroup,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import {
  UserCheck,
  UserMinus,
  UserRound,
  Shuffle,
  RefreshCw,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { toast } from "sonner";

import { useAssignableSupportAgents } from "../../hooks/use-assignable-support-agents";
import {
  useApplyRoundRobinAssignment,
  useAssignSupportConversation,
} from "../../hooks/use-support-mutations";
import { toastSupportWriteFailure } from "../../lib/api-client";
import { useCurrentSupportAgentId } from "../../lib/current-agent";

import type { SupportConversation } from "../../types";

const ASSIGN_FAILED = "Couldn’t assign the conversation. Try again.";

interface ConversationAssigneeMenuProps {
  conversation: SupportConversation;
}

export function ConversationAssigneeMenu({
  conversation,
}: ConversationAssigneeMenuProps) {
  const agents = useAssignableSupportAgents();
  const currentAgentId = useCurrentSupportAgentId();
  const assign = useAssignSupportConversation();
  const roundRobin = useApplyRoundRobinAssignment();
  const assignee = conversation.assignee;

  const [expectedAssigneeAgentId, setExpectedAssigneeAgentId] = useState(
    assignee?.id ?? null,
  );

  const handleRoundRobin = async () => {
    try {
      const next = await roundRobin.mutateAsync({
        conversationId: conversation.id,
        authorAgentId: currentAgentId ?? undefined,
        expectedAssigneeAgentId,
      });

      if (!next) {
        toast.info("No other agent is available.");
      }
    } catch (error) {
      toastSupportWriteFailure(error, ASSIGN_FAILED);
    }
  };

  const reportAssignFailure = useEffectEvent((failure: Error) => {
    toastSupportWriteFailure(failure, ASSIGN_FAILED);
  });

  useEffect(() => {
    if (assign.error) {
      reportAssignFailure(assign.error);
    }
  }, [assign.error]);

  const assignTo = (assigneeAgentId: string | null) =>
    assign.mutate({
      conversationId: conversation.id,
      assigneeAgentId,
      expectedAssigneeAgentId,
    });

  const held = assign.heldFor({
    conversationId: conversation.id,
    assigneeAgentId: null,
    expectedAssigneeAgentId,
  });

  const isAgent = agents.some(({ id }) => id === currentAgentId);

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) {
          setExpectedAssigneeAgentId(assignee?.id ?? null);
        }
      }}
    >
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={
              assignee ? `Assigned to ${assignee.name}` : "Unassigned"
            }
          >
            {assignee ? (
              <Avatar className="size-5">
                <AvatarImage
                  src={assignee.avatarUrl ?? undefined}
                  alt={assignee.name}
                />
                <AvatarFallback>{assignee.name.charAt(0)}</AvatarFallback>
              </Avatar>
            ) : (
              <span className="flex size-5 items-center justify-center rounded-full border border-dashed border-warning/40 text-warning">
                <UserRound className="size-3" />
              </span>
            )}
            <span className="max-w-36 truncate">
              {assignee?.name ?? "Unassigned"}
            </span>
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Assign conversation</DropdownMenuLabel>

          <DropdownMenuSeparator />
          {held ? (
            <DropdownMenuItem onClick={() => assign.readAgain()}>
              <RefreshCw className="size-3.5 text-muted-foreground" />
              Read again
            </DropdownMenuItem>
          ) : null}
          {currentAgentId && isAgent ? (
            <DropdownMenuItem onClick={() => assignTo(currentAgentId)}>
              <UserCheck className="size-3.5 text-muted-foreground" />
              Assign to me
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onClick={() => assignTo(null)}>
            <UserMinus className="size-3.5 text-muted-foreground" />
            Unassign
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={roundRobin.isPending}
            onClick={() => {
              handleRoundRobin().catch(globalThis.reportError);
            }}
          >
            <Shuffle className="size-3.5 text-muted-foreground" />
            Round-robin assign
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuRadioGroup
          aria-label="Agents"
          value={expectedAssigneeAgentId}
          onValueChange={(assigneeAgentId: string) => assignTo(assigneeAgentId)}
        >
          {agents.map((agent) => (
            <DropdownMenuRadioItem key={agent.id} value={agent.id} closeOnClick>
              <Avatar aria-hidden="true" className="size-5">
                <AvatarImage src={agent.avatarUrl ?? undefined} alt="" />
                <AvatarFallback>{agent.name.charAt(0)}</AvatarFallback>
              </Avatar>
              <span className="max-w-36 truncate">{agent.name}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
