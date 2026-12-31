"use client";

import * as React from "react";
import { toast } from "sonner";

import { serializeReplyPayload } from "./serialize-payload";
import { useEmailReply } from "./use-email-reply";
import type { EmailReplyAction, EmailReplyState } from "./use-email-reply";
import { useSupportAgents } from "../../../hooks/use-support-agents";
import { useSupportConversation } from "../../../hooks/use-support-conversation";
import { useSupportFailureRecovery } from "../../../hooks/use-support-failure-recovery";
import type { SupportFailureKind } from "../../../hooks/use-support-failure-recovery";
import {
  useAddSupportPrivateNote,
  useSendSupportReply,
} from "../../../hooks/use-support-mutations";
import { SUPPORT_AGENT_SETUP_MESSAGE } from "../../../lib/agent-setup";
import { useCurrentSupportAgentId } from "../../../lib/current-agent";
import { buildMergeVariableContext } from "../../../lib/merge-variables";
import { isRichTextPayloadDirty } from "../../../lib/rich-text-dirty";

import type { SupportAttachmentDraft } from "../../../models/editor-payload";
import type { SupportAssignee } from "../../../types";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

export type ComposerMode = "reply" | "note";

export interface ConversationComposerHandlers {
  /** Active mode (reply / private note). */
  mode: ComposerMode;
  /** Switch composer mode; each mode keeps its own draft and attachments. */
  setMode: (mode: ComposerMode) => void;

  /** Tiptap document JSON serialized as a string for the active mode. */
  value: string;
  setValue: (next: string) => void;

  /** Locally-staged attachments for the current draft. */
  attachments: SupportAttachmentDraft[];
  addAttachment: (attachment: SupportAttachmentDraft) => void;
  removeAttachment: (index: number) => void;

  /** Append the resolved agent signature to outbound replies. */
  appendSignature: boolean;
  setAppendSignature: (append: boolean) => void;

  /** True while a send / draft / note mutation is in flight. */
  isPending: boolean;
  /** Identifies the initiating action; private notes use the primary send action. */
  pendingAction: EmailReplyAction | null;
  /** True when the body has content or attachments are staged (gates send / save). */
  isDirty: boolean;

  delivery: EmailReplyState;

  /** Primary action — send the donor reply or post the private note. */
  send: () => Promise<void>;
  /** Save the current reply as a draft (no donor email is sent). */
  saveDraft: () => Promise<void>;
  /** Clear the active mode's body and attachments (saved drafts are untouched). */
  reset: () => void;

  /** Resolved agent used for signature + author attribution. */
  agent: SupportAssignee | null;
  /** Resolved agent id; null when the current user can't be matched. */
  authorAgentId: string | null;
}

interface Options {
  conversationId: string;
  /** Agent to attribute messages to. Defaults to `useCurrentSupportAgentId`. */
  agentId?: string | null;
  agent?: SupportAssignee | null;
  /** Reply or internal note when the composer first opens. */
  initialMode?: ComposerMode;
}

interface ComposerDraft {
  value: string;
  attachments: SupportAttachmentDraft[];
  appendSignature: boolean;
}

const EMPTY_DRAFT: ComposerDraft = {
  value: "",
  attachments: [],
  appendSignature: true,
};

const RETRY_WAITS =
  "Another change in this conversation is still being sent. Retry once it finishes.";

function extractErrorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message) {
    return cause.message;
  }

  return fallback;
}

export function useConversationComposer({
  conversationId,
  agentId,
  agent,
  initialMode = "reply",
}: Options): ConversationComposerHandlers {
  const fallbackAgentId = useCurrentSupportAgentId();
  const authorAgentId = agentId ?? fallbackAgentId ?? null;
  const { data: agents } = useSupportAgents();

  const resolvedAgent =
    agents.find((candidate) => candidate.id === authorAgentId) ??
    (agent?.id === authorAgentId ? agent : null);

  const [modeState, setMode] = React.useState<ComposerMode>(initialMode);

  const [drafts, setDrafts] = React.useState<
    Record<ComposerMode, ComposerDraft>
  >({
    reply: EMPTY_DRAFT,
    note: EMPTY_DRAFT,
  });

  const conversationQuery = useSupportConversation(conversationId);
  const conversation = conversationQuery.data ?? null;

  const mergeContext = React.useMemo(
    () => buildMergeVariableContext(conversation, resolvedAgent),
    [conversation, resolvedAgent],
  );

  const sendReply = useSendSupportReply();
  const addNote = useAddSupportPrivateNote();
  const recovery = useSupportFailureRecovery();
  const pendingKind = recovery.pendingFor(conversationId);

  // Drafts are scoped to one conversation: <ConversationComposer /> is keyed
  // by conversation id, so this hook remounts (and its state resets) when the
  // agent switches threads.

  const draft = drafts[modeState];
  const { value, attachments, appendSignature } = draft;

  const updateDraft = (update: (current: ComposerDraft) => ComposerDraft) => {
    setDrafts((current) => {
      const next = update(current[modeState]);

      return next === current[modeState]
        ? current
        : { ...current, [modeState]: next };
    });
  };

  const setValue = (next: string) => {
    updateDraft((current) =>
      current.value === next ? current : { ...current, value: next },
    );
  };

  const addAttachment = (attachment: SupportAttachmentDraft) => {
    updateDraft((current) => ({
      ...current,
      attachments: [...current.attachments, attachment],
    }));
  };

  const removeAttachment = (index: number) => {
    updateDraft((current) => ({
      ...current,
      attachments: current.attachments.filter((_, i) => i !== index),
    }));
  };

  const setAppendSignature = (next: boolean) => {
    updateDraft((current) =>
      current.appendSignature === next
        ? current
        : { ...current, appendSignature: next },
    );
  };

  const reset = () => {
    updateDraft((current) =>
      current === draft ? { ...EMPTY_DRAFT, appendSignature } : current,
    );
  };

  const isDirty = isRichTextPayloadDirty(value) || attachments.length > 0;

  const attempt = async (
    kind: SupportFailureKind,
    perform: () => Promise<void>,
    fallback: string,
    success?: string,
    retrying = false,
  ): Promise<void> => {
    const action = recovery.begin(conversationId, kind);

    if (!action) {
      if (retrying) {
        toast.info(RETRY_WAITS);
        throw new Error(RETRY_WAITS);
      }

      return;
    }

    try {
      await perform();
    } catch (error) {
      if (action.withdrawn) {
        return;
      }

      const message = extractErrorMessage(error, fallback);

      if (!retrying) {
        toast.error(message);
      }

      recovery.report({
        kind,
        message,
        unknown: isUnknownOutcome(error),
        conversationId,
        retry: () => attempt(kind, perform, fallback, success, true),
      });

      if (retrying) {
        throw error;
      }

      return;
    } finally {
      action.finish();
    }

    if (!success) {
      return;
    }

    reset();

    if (!action.withdrawn) {
      toast.success(success);

      if (!retrying && recovery.failure?.conversationId === conversationId) {
        recovery.clear();
      }
    }
  };

  const delivery = useEmailReply({ attempt, conversationId });
  const email = delivery.status === "email" ? delivery.reply : null;

  const isPending = pendingKind !== undefined || Boolean(email?.pendingAction);

  let pendingAction: ConversationComposerHandlers["pendingAction"] =
    email?.pendingAction ?? null;

  if (!pendingAction && pendingKind === "save-draft") {
    pendingAction = "draft";
  } else if (
    (pendingKind === "add-note" && modeState === "note") ||
    (pendingKind === "send-reply" && modeState === "reply")
  ) {
    pendingAction = "send";
  }

  const send = async () => {
    if (isPending) {
      return;
    }

    if (!authorAgentId) {
      toast.error(SUPPORT_AGENT_SETUP_MESSAGE);

      return;
    }

    if (!isDirty) {
      toast.info(
        modeState === "reply" ? "Type a reply first." : "Type a note first.",
      );

      return;
    }

    if (modeState === "note") {
      const payload = serializeReplyPayload({
        rawJson: value,
        attachments: [],
        signatureAgent: null,
        appendSignature: false,
        mergeContext,
      });

      const performAddNote = async () => {
        await addNote.mutateAsync({
          conversationId,
          authorAgentId,
          bodyText: payload.text,
          bodyHtml: payload.html,
        });
      };

      await attempt(
        "add-note",
        performAddNote,
        "Could not save the note.",
        "Internal note added.",
      );

      return;
    }

    const payload = serializeReplyPayload({
      rawJson: value,
      attachments,
      signatureAgent: resolvedAgent,
      appendSignature,
      mergeContext,
    });

    const performSend = async () => {
      await sendReply.mutateAsync({
        conversationId,
        authorAgentId,
        payload,
        mode: "send",
      });
    };

    await attempt(
      "send-reply",
      performSend,
      "Could not send the reply.",
      "Reply recorded in Support Hub",
    );
  };

  const saveDraft = async () => {
    if (isPending) {
      return;
    }

    if (modeState !== "reply") {
      toast.info("Drafts are only available for donor replies.");

      return;
    }

    if (!authorAgentId) {
      toast.error(SUPPORT_AGENT_SETUP_MESSAGE);

      return;
    }

    if (!isDirty) {
      toast.info("Type a reply first.");

      return;
    }

    const payload = serializeReplyPayload({
      rawJson: value,
      attachments,
      signatureAgent: resolvedAgent,
      appendSignature,
      mergeContext,
    });

    const performDraft = async () => {
      await sendReply.mutateAsync({
        conversationId,
        authorAgentId,
        payload,
        mode: "draft",
      });
    };

    await attempt(
      "save-draft",
      performDraft,
      "Could not save the draft.",
      "Draft saved.",
    );
  };

  const shared = {
    mode: modeState,
    setMode,
    attachments,
    addAttachment,
    removeAttachment,
    isPending,
    pendingAction,
    reset,
    agent: resolvedAgent,
    authorAgentId,
    delivery,
  };

  if (modeState === "reply" && email) {
    const ifWritten = async (action: () => Promise<void>) => {
      if (!authorAgentId) {
        toast.error(SUPPORT_AGENT_SETUP_MESSAGE);
      } else if (email.isDirty) {
        await action();
      } else {
        toast.info("Type a reply first.");
      }
    };

    return {
      ...shared,
      value: email.value,
      setValue: email.setValue,
      appendSignature: email.withSignature,
      setAppendSignature: email.setWithSignature,
      isDirty: email.isDirty,
      send: async () => {
        if (!email.isBlocked) {
          await ifWritten(email.send);
        }
      },
      saveDraft: () => ifWritten(email.saveDraft),
    };
  }

  return {
    ...shared,
    value,
    setValue,
    appendSignature,
    setAppendSignature,
    isDirty,
    send,
    saveDraft,
  };
}
