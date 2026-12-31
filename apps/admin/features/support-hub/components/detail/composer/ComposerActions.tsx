"use client";

import { useShortcutHint } from "@asym/ui/components/primitives/shortcut";
import { Button } from "@asym/ui/components/shadcn/button";
import { Eye, Loader2, Save, Send, StickyNote } from "lucide-react";
import { useId } from "react";

import { COMPOSER_PRIMARY_SHORTCUT } from "./use-composer-hotkeys";

import type {
  ComposerMode,
  ConversationComposerHandlers,
} from "./use-conversation-composer";

interface ComposerActionsProps {
  mode: ComposerMode;
  isPending: boolean;
  pendingAction: ConversationComposerHandlers["pendingAction"];
  isDirty: boolean;
  byEmail?: boolean;
  isBlocked?: boolean;
  onPreview?: () => void;
  onSend: () => void;
  onSaveDraft: () => void;
  onCancel?: () => void;
  /** Optional pre-send slot (Phase 5 macros / canned-response palette mounts here). */
  beforeSend?: React.ReactElement;
}

function ComposerSendIcon({
  isReply,
  isSending,
}: {
  isReply: boolean;
  isSending: boolean;
}) {
  if (isSending) {
    return <Loader2 aria-hidden="true" className="animate-spin" />;
  }

  if (isReply) {
    return <Send aria-hidden="true" />;
  }

  return <StickyNote aria-hidden="true" />;
}

function resolveComposerSendLabels(
  isReply: boolean,
  isSending: boolean,
  byEmail: boolean,
) {
  if (isReply && byEmail) {
    return isSending
      ? { sendLabel: "Sending", sendAccessibleLabel: "Sending reply" }
      : { sendLabel: "Send reply", sendAccessibleLabel: "Send reply" };
  }

  if (isReply) {
    return isSending
      ? { sendLabel: "Recording", sendAccessibleLabel: "Recording reply" }
      : { sendLabel: "Record reply", sendAccessibleLabel: "Record reply" };
  }

  return isSending
    ? { sendLabel: "Saving", sendAccessibleLabel: "Saving internal note" }
    : { sendLabel: "Add note", sendAccessibleLabel: "Add internal note" };
}

/**
 * Send / Save draft / Cancel row. Renders different primary actions per
 * composer mode. The `beforeSend` slot is a Phase 5 extension point for
 * macros and canned response launchers.
 */

export function ComposerActions({
  mode,
  isPending,
  pendingAction,
  isDirty,
  byEmail = false,
  isBlocked = false,
  onPreview,
  onSend,
  onSaveDraft,
  onCancel,
  beforeSend,
}: ComposerActionsProps) {
  const pendingActionLabelId = useId();
  const sendShortcut = useShortcutHint(COMPOSER_PRIMARY_SHORTCUT);

  const isReply = mode === "reply";
  const isSending = pendingAction === "send";
  const isSavingDraft = pendingAction === "draft";
  const isPreviewing = pendingAction === "preview";

  const { sendLabel, sendAccessibleLabel } = resolveComposerSendLabels(
    isReply,
    isSending,
    byEmail,
  );

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        {beforeSend}
        {beforeSend ? null : (
          <span aria-hidden className="text-muted-foreground">
            {sendShortcut.text} to send
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {onCancel ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={isPending}
            onClick={onCancel}
          >
            Cancel
          </Button>
        ) : null}
        {isReply ? (
          <Button
            focusableWhenDisabled={isSavingDraft}
            aria-labelledby={`${pendingActionLabelId}-draft`}
            aria-busy={isSavingDraft}
            type="button"
            variant="outline"
            size="sm"
            disabled={isPending || !isDirty}
            onClick={onSaveDraft}
          >
            <Save aria-hidden="true" />
            <span id={`${pendingActionLabelId}-draft`}>
              {isSavingDraft ? "Saving draft" : "Save draft"}
            </span>
          </Button>
        ) : null}
        {isReply && onPreview ? (
          <Button
            focusableWhenDisabled={isPreviewing}
            aria-busy={isPreviewing}
            type="button"
            variant="outline"
            size="sm"
            disabled={isPending || !isDirty || isBlocked}
            onClick={onPreview}
          >
            <Eye aria-hidden="true" />
            {isPreviewing ? "Preparing" : "Preview"}
          </Button>
        ) : null}
        <Button
          aria-labelledby={`${pendingActionLabelId}-17`}
          focusableWhenDisabled={isSending}
          type="button"
          size="sm"
          disabled={isPending || !isDirty || isBlocked}
          aria-busy={isSending}
          aria-keyshortcuts={sendShortcut.ariaKeyshortcuts}
          onClick={onSend}
        >
          <ComposerSendIcon isReply={isReply} isSending={isSending} />
          <span id={`${pendingActionLabelId}-17`} className="sr-only">
            {sendAccessibleLabel}
          </span>
          {sendLabel}
        </Button>
      </div>
    </div>
  );
}
