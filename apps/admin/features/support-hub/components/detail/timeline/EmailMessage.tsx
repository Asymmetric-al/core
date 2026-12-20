"use client";

import { ownApiFetch } from "@asym/database/own-api";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { RichTextViewer } from "@asym/ui/components/shadcn/rich-text-editor";
import { cn } from "@asym/ui/lib/utils";
import { Paperclip, RotateCcw, Save } from "lucide-react";
import { useId, useRef, useState } from "react";

import { formatAttachmentSize } from "../../../lib/attachment-size";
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
  sending: { variant: "secondary", label: "Sending" },
  sent: { variant: "secondary", label: "Sent" },
  delivered: { variant: "success", label: "Delivered" },
  bounced: { variant: "destructive-subtle", label: "Bounced" },
  failed: { variant: "destructive-subtle", label: "Failed" },
};

function emailMessageChrome(message: SupportMessage) {
  const isOutbound = message.direction === "outbound";
  const isDraft = message.deliveryState === "draft";

  const isStoredOnly =
    isOutbound &&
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
          {!isDraft && DELIVERY_TONES[message.deliveryState] ? (
            <Badge
              variant={DELIVERY_TONES[message.deliveryState]?.variant}
              title={DELIVERY_TONES[message.deliveryState]?.title}
              aria-label={
                DELIVERY_TONES[message.deliveryState]?.title
                  ? `${DELIVERY_TONES[message.deliveryState]?.label}: ${DELIVERY_TONES[message.deliveryState]?.title}`
                  : undefined
              }
            >
              {DELIVERY_TONES[message.deliveryState]?.label}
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
    message.inboundAttachmentStatus !== "none" &&
    message.inboundAttachmentStatus !== "available",
  );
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

  const [retryState, setRetryState] = useState<
    "idle" | "requesting" | "requested" | "error"
  >("idle");

  const status = message.inboundAttachmentStatus;
  const config = INBOUND_ATTACHMENT_TONES.get(status);

  if (!config) {
    return null;
  }

  let retryLabel = "Retry";

  if (retryState === "requesting") {
    retryLabel = "Retrying…";
  } else if (retryState === "error") {
    retryLabel = "Retry failed — try again";
  }

  const requestRetry = async (event: MouseEvent<HTMLButtonElement>) => {
    const button = event.currentTarget;
    setRetryState("requesting");

    try {
      const response = await ownApiFetch(
        "/api/admin/support-hub/inbound/retry",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            inboundEmailRowId: message.inboundEmailId,
            kind: "attachments",
          }),
        },
      );

      // A successful request removes Retry, so focus moves off it first.
      if (response.ok && document.activeElement === button) {
        onRetryRequested();
      }

      setRetryState(response.ok ? "requested" : "error");
    } catch {
      setRetryState("error");
    }
  };

  return (
    <span className="inline-flex items-center gap-1.5">
      <Badge role="status" variant={config.variant}>
        <Paperclip className="size-3" />
        {retryState === "requested" ? "Attachments retrying" : config.label}
      </Badge>
      {status === "failed" && retryState !== "requested" ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={(event) => {
            requestRetry(event).catch(globalThis.reportError);
          }}
          disabled={retryState === "requesting"}
          focusableWhenDisabled={retryState === "requesting"}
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
  ["retrying", { variant: "secondary", label: "Attachments retrying" }],
  ["failed", { variant: "warning", label: "Attachments unavailable" }],
]);
