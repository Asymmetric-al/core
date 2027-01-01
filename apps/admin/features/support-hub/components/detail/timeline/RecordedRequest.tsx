"use client";

import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { RichTextViewer } from "@asym/ui/components/shadcn/rich-text-editor";

import { contactLabel, requestChannel } from "../../../lib/conversation-origin";
import { RelativeTime } from "../../RelativeTime";
import { REQUEST_ICONS } from "../../request-icons";

import type { SupportConversation, SupportMessage } from "../../../types";
import type { ReactNode } from "react";

const MADE = {
  phone: "Asked by phone",
  in_person: "Asked in person",
} as const;

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="min-w-0 wrap-anywhere">{children}</dd>
    </div>
  );
}

export function RecordedRequest({
  request,
  message,
}: {
  request: SupportConversation;
  message: SupportMessage;
}) {
  const { formatDate, formatDateTime } = useLocaleFormat();
  const channel = requestChannel(request);

  if (!channel) {
    return null;
  }

  const Icon = REQUEST_ICONS[channel];
  let asked = "Not recorded";

  if (request.requestReceivedAt) {
    asked = formatDateTime(request.requestReceivedAt, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  } else if (request.requestReceivedOn) {
    asked = `${formatDate(request.requestReceivedOn, { dateStyle: "medium" })}, time not recorded`;
  }

  return (
    <article
      className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 text-sm shadow-sm"
      aria-label="Recorded request"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <Badge variant="secondary">
          <Icon aria-hidden="true" />
          {MADE[channel]}
        </Badge>
        <span className="text-xs text-muted-foreground">
          Recorded by {message.author.name},{" "}
          <RelativeTime value={message.postedAt} />
        </span>
      </header>
      <div className="leading-relaxed text-foreground">
        <RichTextViewer value={message.body.html ?? message.body.text ?? ""} />
      </div>
      <dl className="flex flex-col gap-1">
        <Fact term="Who asked">{contactLabel(request)}</Fact>
        <Fact term="How to reach them">
          {request.requestCallback ?? "Not recorded"}
        </Fact>
        <Fact term="When they asked">{asked}</Fact>
      </dl>
      <p className="text-xs text-muted-foreground">
        Only staff see this. No email was sent.
      </p>
    </article>
  );
}
