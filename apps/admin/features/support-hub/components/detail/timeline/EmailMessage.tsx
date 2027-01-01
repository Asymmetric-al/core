"use client";

import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { RichTextViewer } from "@asym/ui/components/shadcn/rich-text-editor";
import { cn } from "@asym/ui/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import { Paperclip, RotateCcw, Save } from "lucide-react";
import { useId, useRef, useState } from "react";
import { z } from "zod";

import { RefusedWrite } from "@/features/mission-control/route-answer";

import { supportApiWrite } from "../../../lib/api-client";
import { formatAttachmentSize } from "../../../lib/attachment-size";
import { supportHubQueryKeys } from "../../../lib/query-keys";
import { RelativeTime } from "../../RelativeTime";

import type {
  SupportMessage,
  SupportMessageDeliveryState,
} from "../../../types";
import type { ComponentProps, MouseEvent } from "react";

type BadgeVariant = ComponentProps<typeof Badge>["variant"];

interface EmailMessageProps {
  message: SupportMessage;
}

const STORED_ONLY = {
  variant: "secondary",
  label: "Stored only",
  title: "Stored in Support Hub only (not sent by email).",
} as const;

const DELIVERY_TONES: Partial<
  Record<
    SupportMessageDeliveryState,
    { variant: BadgeVariant; label: string; title?: string }
  >
> = {
  draft: { variant: "warning", label: "Draft" },
  queued: STORED_ONLY,
  stored: STORED_ONLY,
  sending: {
    variant: "secondary",
    label: "Not confirmed yet",
    title:
      "This reply may already have left. Support Hub is still checking, so wait for the result before you write it again.",
  },
  sent: { variant: "secondary", label: "Sent" },
  delayed: {
    variant: "warning",
    label: "Delayed",
    title:
      "The other mail service has not taken it yet. It is still being tried.",
  },
  delivered: { variant: "success", label: "Delivered" },
  bounced: { variant: "destructive-subtle", label: "Bounced" },
  failed: { variant: "destructive-subtle", label: "Failed" },
  not_sent: {
    variant: "destructive-subtle",
    label: "Not sent",
    title: "This reply never left. Write a new one if it is still needed.",
  },
  unknown: {
    variant: "warning",
    label: "Not known",
    title:
      "This reply may have left. Check with the person before you repeat it.",
  },
  suppressed: {
    variant: "destructive-subtle",
    label: "Blocked",
    title: "Email to this address is blocked, so this reply did not leave.",
  },
};

const QUEUED = {
  variant: "secondary",
  label: "Queued",
  title: "This reply is waiting to be sent by email.",
} as const;

function deliveryTone({ deliveryState, outboundSendLogId }: SupportMessage) {
  return deliveryState === "queued" && outboundSendLogId
    ? QUEUED
    : DELIVERY_TONES[deliveryState];
}

function emailMessageChrome(message: SupportMessage) {
  const isOutbound = message.direction === "outbound";
  const isDraft = message.deliveryState === "draft";

  const isStoredOnly =
    isOutbound &&
    !message.outboundSendLogId &&
    (message.deliveryState === "stored" || message.deliveryState === "queued");

  let ariaLabel = "Inbound email";
  let className = "border-border border-l-2 border-l-border";

  if (isDraft) {
    ariaLabel = "Draft reply";
  } else if (isStoredOnly) {
    ariaLabel = "Stored reply (not sent by email)";
  } else if (isOutbound) {
    ariaLabel = "Outbound email";
  }

  if (isDraft) {
    className = "border-warning/30 bg-warning/5";
  } else if (isOutbound) {
    className = "border-border border-l-2 border-l-success/30";
  }

  return { isDraft, isOutbound, ariaLabel, className };
}

function EmailMessageHeader({
  message,
  isDraft,
}: {
  message: SupportMessage;
  isDraft: boolean;
}) {
  const headers = message.emailHeaders;
  const tone = isDraft ? undefined : deliveryTone(message);

  return (
    <header className="flex flex-wrap items-start gap-3 border-b border-border px-4 py-3">
      <Avatar className="size-9">
        <AvatarImage
          src={message.author.avatarUrl ?? undefined}
          alt={message.author.name}
        />
        <AvatarFallback>{message.author.name.charAt(0)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-foreground">
          <span className="font-semibold">{message.author.name}</span>
          {message.author.email ? (
            <span className="text-xs text-muted-foreground">
              &lt;{message.author.email}&gt;
            </span>
          ) : null}
          {isDraft ? (
            <Badge variant="warning">
              <Save aria-hidden="true" />
              Draft
            </Badge>
          ) : null}
          {tone ? (
            <Badge
              variant={tone.variant}
              title={tone.title}
              aria-label={
                tone.title ? `${tone.label}: ${tone.title}` : undefined
              }
            >
              {tone.label}
            </Badge>
          ) : null}
        </div>
        {headers ? (
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            to {headers.to.join(", ")}
            {headers.cc.length > 0 ? ` · cc ${headers.cc.join(", ")}` : null}
          </p>
        ) : null}
      </div>
      <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
        <RelativeTime value={message.postedAt} />
      </span>
    </header>
  );
}

function showInboundAttachmentState(
  message: SupportMessage,
): message is SupportMessage & { inboundEmailId: string } {
  return Boolean(
    message.direction === "inbound" &&
    message.inboundEmailId &&
    message.inboundAttachmentStatus &&
    message.inboundAttachmentStatus !== "none",
  );
}

function foundLabel({
  inboundAttachmentStatus,
  inboundAttachmentCount,
}: SupportMessage): string | null {
  if (inboundAttachmentStatus !== "available" || !inboundAttachmentCount) {
    return null;
  }

  return inboundAttachmentCount === 1
    ? "1 attachment found"
    : `${inboundAttachmentCount} attachments found`;
}

type RetryInteraction =
  | { state: "idle" | "requesting" | "checking" }
  | { message: SupportMessage; state: "parked" | "unread" | "refused" };

const retryWarnings = {
  parked: "Attachment retry needs operator attention",
  unread: "Couldn’t check attachment status",
};

const retryAnswer = z.object({
  status: z.enum([
    "retry_dispatched",
    "active_retry_in_progress",
    "not_needed",
  ]),
});

const parkedRetry = z.object({ status: z.literal("dead_letter") });

async function requestAttachmentRetry(inboundEmailRowId: string) {
  try {
    await supportApiWrite(
      "/api/admin/support-hub/inbound/retry",
      "POST",
      { inboundEmailRowId, kind: "attachments" },
      retryAnswer,
    );

    return "accepted";
  } catch (error) {
    if (!(error instanceof RefusedWrite)) {
      return "unknown";
    }

    return error.status === 409 && parkedRetry.safeParse(error.payload).success
      ? "parked"
      : "refused";
  }
}

/**
 * Quiet inbound attachment state. Retrieval failures stay visible and
 * retryable without blocking the conversation; the retry goes through the
 * product server path, never to the email provider directly.
 */
function InboundAttachmentState({
  message,
  onRetryRequested,
}: {
  message: SupportMessage & { inboundEmailId: string };
  onRetryRequested: () => void;
}) {
  const retryLabelId = useId();
  const queryClient = useQueryClient();

  const [interaction, setInteraction] = useState<RetryInteraction>({
    state: "idle",
  });

  const status = message.inboundAttachmentStatus;
  const config = INBOUND_ATTACHMENT_TONES.get(status);

  if (!config) {
    return null;
  }

  const state =
    "message" in interaction && interaction.message !== message
      ? "idle"
      : interaction.state;

  const busy = state === "requesting" || state === "checking";

  const warning =
    state === "parked" || state === "unread" ? retryWarnings[state] : null;

  const checkOnly =
    status === "retrying" || warning !== null || state === "checking";

  let retryLabel = checkOnly ? "Check attachment status" : "Retry";

  if (busy) {
    retryLabel = checkOnly ? "Checking…" : "Retrying…";
  } else if (state === "refused") {
    retryLabel = "Retry failed — try again";
  }

  const handleAction = async (event: MouseEvent<HTMLButtonElement>) => {
    const button = event.currentTarget;
    setInteraction({ state: checkOnly ? "checking" : "requesting" });

    const result = checkOnly
      ? "checking"
      : await requestAttachmentRetry(message.inboundEmailId);

    if (result === "refused") {
      setInteraction({ message, state: "refused" });

      return;
    }

    if (document.activeElement === button) {
      onRetryRequested();
    }

    const queryKey = supportHubQueryKeys.messages(message.conversationId);
    await queryClient.invalidateQueries({ queryKey, exact: true });

    const read = queryClient.getQueryState<SupportMessage[]>(queryKey);
    const latest = read?.data?.find((row) => row.id === message.id);

    if (state === "parked" && latest === message) {
      setInteraction(interaction);
    } else if (
      latest &&
      result === "parked" &&
      (latest.inboundAttachmentStatus === "failed" ||
        latest.inboundAttachmentStatus === "retrying")
    ) {
      setInteraction({ message: latest, state: "parked" });
    } else if (latest && read?.isInvalidated) {
      setInteraction({ message: latest, state: "unread" });
    } else {
      setInteraction({ state: "idle" });
    }
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge role="status" variant={warning ? "warning" : config.variant}>
        <Paperclip className="size-3" />
        {warning ?? foundLabel(message) ?? config.label}
      </Badge>
      {status === "failed" || checkOnly ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={(event) => {
            handleAction(event).catch(globalThis.reportError);
          }}
          disabled={busy}
          focusableWhenDisabled={busy}
          aria-labelledby={retryLabelId}
        >
          <RotateCcw className="size-3" />
          <span id={retryLabelId}>{retryLabel}</span>
        </Button>
      ) : null}
    </span>
  );
}

function EmailMessageAttachmentsFooter({
  message,
  onRetryRequested,
}: {
  message: SupportMessage;
  onRetryRequested: () => void;
}) {
  if (
    message.attachments.length === 0 &&
    !showInboundAttachmentState(message)
  ) {
    return null;
  }

  return (
    <footer className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-2">
      {message.attachments.map((attachment) => (
        <span
          key={attachment.id}
          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1 text-xs font-medium text-foreground"
        >
          <Paperclip className="size-3 text-muted-foreground" />
          <span className="max-w-50 truncate">{attachment.filename}</span>
          <span className="text-muted-foreground">
            {formatAttachmentSize(attachment.sizeBytes)} · Not available to
            download
          </span>
        </span>
      ))}
      {showInboundAttachmentState(message) ? (
        <InboundAttachmentState
          message={message}
          onRetryRequested={onRetryRequested}
        />
      ) : null}
    </footer>
  );
}

function hasNoText({ body, direction }: SupportMessage): boolean {
  const written = (body.html ?? "")
    .replaceAll(/<[^>]*>/g, " ")
    .replaceAll("&nbsp;", " ");

  return (
    direction === "inbound" && `${body.text ?? ""}${written}`.trim() === ""
  );
}

function renderableBody(message: SupportMessage): string {
  const html = message.body.html?.trim();

  if (html) {
    return html;
  }

  const text = message.body.text?.trim();

  if (text) {
    return text;
  }

  return "";
}

/**
 * Inbound or outbound email rendering. Inbound = neutral left accent;
 * outbound = success-toned left accent so agents can scan threads quickly.
 * Drafts use the warning tint and never surface as "delivered" content.
 */
export function EmailMessage({ message }: EmailMessageProps) {
  const chrome = emailMessageChrome(message);
  const articleRef = useRef<HTMLElement>(null);

  return (
    // Not a tab stop; it takes focus when its Retry goes away (and, as any
    // tabIndex -1 element does, when a click inside it lands on no control).
    <article
      ref={articleRef}
      tabIndex={-1}
      className={cn(
        "rounded-2xl border bg-card shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        chrome.className,
      )}
      aria-label={chrome.ariaLabel}
    >
      <EmailMessageHeader message={message} isDraft={chrome.isDraft} />

      <div className="px-4 py-3">
        {hasNoText(message) ? (
          <p className="text-sm text-muted-foreground">
            This message has no text.
          </p>
        ) : null}
        <RichTextViewer value={renderableBody(message)} />
      </div>

      <EmailMessageAttachmentsFooter
        message={message}
        onRetryRequested={() =>
          articleRef.current?.focus({ preventScroll: true })
        }
      />
    </article>
  );
}

const INBOUND_ATTACHMENT_TONES: ReadonlyMap<
  SupportMessage["inboundAttachmentStatus"],
  { variant: BadgeVariant; label: string }
> = new Map([
  ["pending", { variant: "secondary", label: "Attachments pending" }],
  ["retrying", { variant: "secondary", label: "Attachment retry requested" }],
  ["failed", { variant: "warning", label: "Attachments unavailable" }],
  ["available", { variant: "secondary", label: "Attachments found" }],
]);
