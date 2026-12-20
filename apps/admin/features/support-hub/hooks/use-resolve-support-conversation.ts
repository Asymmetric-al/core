"use client";

import { toast } from "sonner";

import { useSetSupportConversationStatus } from "./use-support-mutations";
import { toastSupportWriteFailure } from "../lib/api-client";

import type { SupportConversation } from "../types";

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

    const previous = {
      conversationId: conversation.id,
      status: conversation.status,
      snoozedUntil: conversation.snoozedUntil,
    };

    const undo = async () => {
      try {
        await setStatus.mutateAsync(previous);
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
