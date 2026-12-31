"use client";

import { useEditorContext } from "@asym/ui/components/shadcn/rich-text-editor";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@asym/ui/components/shadcn/tabs";
import { cn } from "@asym/ui/lib/utils";
import { AlertTriangle, Mail, StickyNote } from "lucide-react";
import * as React from "react";

import { AttachmentChips } from "./AttachmentChips";
import { ComposerActions } from "./ComposerActions";
import { CannedResponseSuggestionExtension } from "./extensions/canned-suggestion";
import { buildMentionExtension } from "./extensions/mention-suggestion";
import { SendShortcutPassthrough } from "./extensions/send-shortcut-passthrough";
import { QuickActionsSlot } from "./QuickActionsSlot";
import { SignatureChip } from "./SignatureChip";
import { SupportTipTapEditor } from "./SupportTipTapEditor";
import type { SupportEditorHandle } from "./SupportTipTapEditor";
import { useComposerHotkeys } from "./use-composer-hotkeys";
import { useConversationComposer } from "./use-conversation-composer";
import type { ComposerMode } from "./use-conversation-composer";
import { useSupportAgents } from "../../../hooks/use-support-agents";
import { useSupportCannedResponses } from "../../../hooks/use-support-canned-responses";
import { contactLabel, requestChannel } from "../../../lib/conversation-origin";
import {
  applyMergeVariables,
  buildMergeVariableContext,
} from "../../../lib/merge-variables";
import type { MergeVariableContext } from "../../../lib/merge-variables";
import { MacroLauncher } from "../../macros/MacroLauncher";
import { ReplyDelivery } from "./ReplyDelivery";
import { ReplyPreviewDialog } from "./ReplyPreviewDialog";
import type { EmailReplyState } from "./use-email-reply";

import type { SupportAssignee, SupportConversation } from "../../../types";
import type { Extensions } from "@asym/ui/components/shadcn/rich-text-editor";

interface ConversationComposerProps {
  conversation: SupportConversation;
  agent?: SupportAssignee | null;
  /** Reply or internal note when the composer first opens. */
  initialMode?: ComposerMode;
  active?: boolean;
  slots?: {
    beforeToolbar?: React.ReactElement;
    afterToolbar?: React.ReactElement;
    beforeSend?: React.ReactElement;
  };
}

const COMPOSER_MODES: readonly ComposerMode[] = ["reply", "note"];

const CANNOT_ANSWER = {
  phone:
    "This request came by phone, so it can’t be answered by email here. Notes are visible to the team only.",
  in_person:
    "This request was made in person, so it can’t be answered by email here. Notes are visible to the team only.",
} as const;

function createSuggestionContext<Context>(initialContext: Context) {
  let currentContext = initialContext;

  return {
    read: () => currentContext,
    update: (nextContext: Context) => {
      currentContext = nextContext;
    },
  };
}

function ComposerMacros({
  MacroButton,
  conversation,
  disabled,
  mergeContext,
}: {
  conversation: SupportConversation;
  disabled: boolean;
  MacroButton: typeof MacroLauncher;
  mergeContext: MergeVariableContext;
}) {
  const { editor } = useEditorContext();

  return (
    <MacroButton
      compact
      conversation={conversation}
      disabled={disabled || !editor}
      onCannedResponseInsert={({ html, text }) => {
        if (!editor?.isEditable) {
          return;
        }

        const content = html
          ? applyMergeVariables(html, mergeContext)
          : applyMergeVariables(text, mergeContext)
              .split("\n")
              .map((line) => ({
                type: "paragraph",
                content: line ? [{ type: "text", text: line }] : [],
              }));

        editor.chain().focus().insertContent(content).run();
      }}
    />
  );
}

const REPLY_WAYS = {
  email: " by email.",
  failed: ".",
  loading: ".",
  record: " · Stored in Support Hub only (not sent by email).",
} as const;

function ComposerTabs({
  delivery,
  mode,
  donorName,
  disabled,
}: ComposerTabsProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <TabsList aria-label="Message type">
        <TabsTrigger value="reply" disabled={disabled}>
          <Mail aria-hidden="true" />
          Reply
        </TabsTrigger>
        <TabsTrigger value="note" disabled={disabled}>
          <StickyNote aria-hidden="true" />
          Internal note
        </TabsTrigger>
      </TabsList>
      <p className="text-xs text-muted-foreground">
        {mode === "reply" ? (
          <>
            Replying to{" "}
            <span className="font-medium text-foreground">{donorName}</span>
            {REPLY_WAYS[delivery]}
          </>
        ) : (
          "Notes are visible to the team only."
        )}
      </p>
    </div>
  );
}

function ReplyDeskWait({
  delivery,
}: {
  delivery: Extract<
    EmailReplyState,
    { status: "loading" } | { status: "failed" }
  >;
}) {
  if (delivery.status === "loading") {
    return (
      <div role="status">
        <span className="sr-only">Loading the reply</span>
        <Skeleton className="h-40 rounded-md" />
      </div>
    );
  }

  return (
    <Alert variant="warning">
      <AlertTriangle aria-hidden="true" />
      <AlertTitle>Reply could not be loaded</AlertTitle>
      <AlertDescription>
        <p>
          Support Hub could not check how a reply goes out from here. You can
          still write an internal note.
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={delivery.retry}
        >
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}

export function ConversationComposerView({
  conversation,
  active = true,
  slots,
  composer,
  MacroButton = MacroLauncher,
}: Pick<ConversationComposerProps, "conversation" | "active" | "slots"> & {
  composer: ReturnType<typeof useConversationComposer>;
  MacroButton?: typeof MacroLauncher;
}) {
  const send = () => {
    composer.send().catch(globalThis.reportError);
  };

  const saveDraft = () => {
    composer.saveDraft().catch(globalThis.reportError);
  };

  const { delivery } = composer;
  const channel = requestChannel(conversation);

  const email =
    composer.mode === "reply" && delivery.status === "email"
      ? delivery.reply
      : null;

  const waiting =
    composer.mode === "reply" &&
    (delivery.status === "loading" || delivery.status === "failed")
      ? delivery
      : null;

  const preview = () => {
    email?.openPreview().catch(globalThis.reportError);
  };

  const containerRef = useComposerHotkeys({
    onPrimaryAction: send,
    disabled: composer.isPending,
  });

  const isPreviewOpen = Boolean(email?.preview);
  const editorRef = React.useRef<SupportEditorHandle>(null);
  const holdFocusRef = React.useRef(false);
  // A send makes the editor read-only, which drops focus to the page: focus in
  // the composer waits here (or on the busy button), then returns to the editor.
  React.useLayoutEffect(() => {
    const region = containerRef.current;

    if (!region) {
      return;
    }

    const focused = document.activeElement;

    if (composer.isPending) {
      holdFocusRef.current = region.contains(focused);

      if (
        holdFocusRef.current &&
        focused?.getAttribute("aria-busy") !== "true"
      ) {
        region.focus({ preventScroll: true });
      }

      return;
    }

    if (!holdFocusRef.current) {
      return;
    }

    if (focused && focused !== document.body && !region.contains(focused)) {
      holdFocusRef.current = false;
    } else {
      region.focus({ preventScroll: true });
    }
  }, [composer.isPending, containerRef]);
  // Runs after the editor's own effect makes it editable again.
  React.useEffect(() => {
    if (composer.isPending || isPreviewOpen || !holdFocusRef.current) {
      return;
    }

    holdFocusRef.current = false;
    editorRef.current?.focus();
  }, [composer.isPending, isPreviewOpen]);
  // A type chosen with Enter or Space keeps focus on its tab (APG Tabs); a
  // click, or showing the composer again, lets the new editor take focus.
  const [editorTakesFocus, setEditorTakesFocus] = React.useState(true);
  const [wasActive, setWasActive] = React.useState(active);

  if (active !== wasActive) {
    setWasActive(active);
    setEditorTakesFocus(true);
  }

  const { data: cannedResponses } = useSupportCannedResponses();
  const { data: agents } = useSupportAgents();

  const byEmail = email !== null;

  const mergeContext = React.useMemo(
    () =>
      byEmail ? {} : buildMergeVariableContext(conversation, composer.agent),
    [byEmail, conversation, composer.agent],
  );

  const [suggestionContext] = React.useState(() =>
    createSuggestionContext({
      mode: composer.mode,
      agents,
      cannedResponses,
      mergeContext,
    }),
  );

  React.useLayoutEffect(() => {
    suggestionContext.update({
      mode: composer.mode,
      agents,
      cannedResponses,
      mergeContext,
    });
  }, [composer.mode, agents, cannedResponses, mergeContext, suggestionContext]);

  const extraExtensions = React.useMemo<Extensions>(
    () => [
      CannedResponseSuggestionExtension.configure({
        getContext: suggestionContext.read,
        isEnabled: () => suggestionContext.read().mode === "reply",
      }),
      buildMentionExtension({
        getAgents: () => suggestionContext.read().agents,
        isEnabled: () => suggestionContext.read().mode === "note",
      }),
      SendShortcutPassthrough,
    ],
    [suggestionContext],
  );

  const writer = waiting ? (
    <ReplyDeskWait delivery={waiting} />
  ) : (
    <>
      {email ? (
        <ReplyDelivery
          reply={email}
          disabled={composer.isPending}
          onDone={() => {
            editorRef.current?.focus();
          }}
        />
      ) : null}
      <SupportTipTapEditor
        key={composer.mode}
        handleRef={editorRef}
        active={active && editorTakesFocus}
        value={composer.value}
        onChange={composer.setValue}
        disabled={composer.isPending}
        tone={composer.mode}
        byEmail={byEmail}
        extraExtensions={extraExtensions}
        placeholder={
          composer.mode === "reply"
            ? "Write a reply… Type / for a canned response."
            : "Write an internal note… Type @ to mention a teammate."
        }
        beforeToolbar={slots?.beforeToolbar}
        afterToolbar={slots?.afterToolbar}
        footer={
          <div className="flex flex-col gap-2 border-t border-border px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {composer.mode === "reply" && !email ? (
                  <AttachmentChips
                    attachments={composer.attachments}
                    onAdd={composer.addAttachment}
                    onRemove={composer.removeAttachment}
                    disabled={composer.isPending}
                  />
                ) : null}
                <ComposerMacros
                  MacroButton={MacroButton}
                  conversation={conversation}
                  disabled={composer.isPending}
                  mergeContext={mergeContext}
                />
              </div>
              {composer.mode === "reply" ? (
                <SignatureChip
                  agent={composer.agent}
                  enabled={composer.appendSignature}
                  onChange={composer.setAppendSignature}
                  disabled={composer.isPending}
                />
              ) : null}
            </div>
          </div>
        }
      />

      <ComposerActions
        mode={composer.mode}
        isPending={composer.isPending}
        pendingAction={composer.pendingAction}
        isDirty={composer.isDirty}
        byEmail={byEmail}
        isBlocked={email?.isBlocked}
        onPreview={email ? preview : undefined}
        onSend={send}
        onSaveDraft={saveDraft}
        beforeSend={
          slots?.beforeSend ? (
            <QuickActionsSlot>{slots.beforeSend}</QuickActionsSlot>
          ) : undefined
        }
      />
    </>
  );

  return (
    <div
      ref={containerRef}
      className={cn(
        "flex flex-col gap-3 rounded-xl border border-border bg-card p-3 shadow-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        composer.mode === "note" && "border-warning/30 bg-warning/5",
      )}
      role="group"
      aria-label="Conversation composer"
      tabIndex={-1}
    >
      {channel ? (
        <>
          <p className="text-xs text-muted-foreground">
            {CANNOT_ANSWER[channel]}
          </p>
          {writer}
        </>
      ) : (
        <Tabs
          value={composer.mode}
          onValueChange={(next, { event }) => {
            const mode = COMPOSER_MODES.find((option) => option === next);

            if (mode === undefined) {
              return;
            }

            setEditorTakesFocus(
              event instanceof MouseEvent && event.detail > 0,
            );
            composer.setMode(mode);
          }}
          className="gap-3"
        >
          <ComposerTabs
            delivery={composer.delivery.status}
            mode={composer.mode}
            disabled={composer.isPending}
            donorName={contactLabel(conversation)}
          />
          {/* The editor's toolbar is the panel's first stop, so the panel
            itself stays out of the tab order (APG Tabs). */}
          <TabsContent
            value={composer.mode}
            tabIndex={-1}
            className="flex flex-col gap-3"
          >
            {writer}
          </TabsContent>
        </Tabs>
      )}
      {email ? (
        <ReplyPreviewDialog
          reply={email}
          onClosed={() => {
            holdFocusRef.current = true;
            containerRef.current?.focus({ preventScroll: true });
            editorRef.current?.focus();
          }}
        />
      ) : null}
    </div>
  );
}

interface ComposerTabsProps {
  delivery: EmailReplyState["status"];
  mode: ComposerMode;
  donorName: string;
  disabled: boolean;
}

export function ConversationComposer({
  conversation,
  agent = null,
  initialMode,
  active,
  slots,
}: ConversationComposerProps) {
  const composer = useConversationComposer({
    conversationId: conversation.id,
    agent,
    initialMode: requestChannel(conversation) ? "note" : initialMode,
  });

  return (
    <ConversationComposerView
      composer={composer}
      conversation={conversation}
      active={active}
      slots={slots}
    />
  );
}
