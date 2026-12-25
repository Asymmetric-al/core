"use client";

import { toast } from "sonner";

import { useSetSupportConversationStatus } from "./use-support-mutations";
import { toastSupportWriteFailure } from "../lib/api-client";

import type { SupportConversation } from "../types";

function statusToRestore({ id, status, snoozedUntil }: SupportConversation) {
  if (status !== "snoozed") {
    return { conversationId: id, status };
  }

  return snoozedUntil && Date.parse(snoozedUntil) > Date.now()
    ? { conversationId: id, status, snoozedUntil }
    : { conversationId: id, status: "open" as const };
}

export function useResolveSupportConversation() {
  const setStatus = useSetSupportConversationStatus();

  return async (conversation: SupportConversation | undefined) => {
    if (
      !conversation ||
      conversation.status === "resolved" ||
      setStatus.isPending
    ) {
      return;
    }

    const undo = async () => {
      try {
        await setStatus.mutateAsync(statusToRestore(conversation));
      } catch (error) {
        toastSupportWriteFailure(
          error,
          "Couldn’t undo. The conversation is still resolved.",
        );
      }
    };

    try {
      await setStatus.mutateAsync({
        conversationId: conversation.id,
        status: "resolved",
      });
      toast.success("Conversation resolved.", {
        action: {
          label: "Undo",
          onClick: () => {
            undo().catch(globalThis.reportError);
          },
        },
      });
    } catch (error) {
      toastSupportWriteFailure(
        error,
        "Couldn’t resolve the conversation. Try again.",
      );
    }
  };
}
