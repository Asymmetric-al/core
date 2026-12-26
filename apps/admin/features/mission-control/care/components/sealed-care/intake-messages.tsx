"use client";

import type { SealedCareIntakeMessage } from "@asym/database/sealed-care";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { useMemo } from "react";

import { CaseCard } from "./case-card";
import { messageText } from "./message-text";

const BYLINES: Record<
  SealedCareIntakeMessage["kind"],
  (author: string | null) => string
> = {
  received: (author) => `Message from ${author ?? "the sender"}`,
  reply: (author) => `Reply by ${author ?? "Support"}`,
  note: (author) => `Internal note by ${author ?? "Support"}`,
  system: () => "Recorded by Support",
};

function byline(message: SealedCareIntakeMessage) {
  return BYLINES[message.kind](message.author_name ?? message.author_email);
}

function filesNote({ file_count, file_names }: SealedCareIntakeMessage) {
  if (file_count === null) {
    return "If files came with this message, they could not be carried over. Ask the sender for them if you need them.";
  }

  if (file_count === 0) {
    return null;
  }

  const count = file_count === 1 ? "1 file" : `${file_count} files`;
  const names = file_names.length === 0 ? "" : ` (${file_names.join(", ")})`;

  return `${count}${names} could not be carried over, because Core does not keep files from emails. Ask the sender if you need ${file_count === 1 ? "it" : "them"}.`;
}

function IntakeMessage({ message }: { message: SealedCareIntakeMessage }) {
  const { formatDateTime } = useLocaleFormat();
  const text = useMemo(() => messageText(message), [message]);
  const files = filesNote(message);

  return (
    <li className="flex flex-col gap-2 border-t pt-4 text-sm first:border-t-0 first:pt-0">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
        <span className="wrap-anywhere">
          {byline(message)} ·{" "}
          {formatDateTime(message.posted_at, {
            dateStyle: "medium",
            timeStyle: "short",
          })}
        </span>
        {message.arrived_after ? (
          <Badge variant="secondary">Arrived after the transfer</Badge>
        ) : null}
      </p>
      {text === "" ? (
        <p className="text-muted-foreground">This message has no text.</p>
      ) : (
        <p className="whitespace-pre-line wrap-anywhere">{text}</p>
      )}
      {message.was_sent === false ? (
        <p className="text-muted-foreground">
          Nothing shows that this reply reached the sender. Support stored it,
          but there is no record that it was sent by email.
        </p>
      ) : null}
      {files === null ? null : (
        <p className="text-muted-foreground wrap-anywhere">{files}</p>
      )}
    </li>
  );
}

export function IntakeMessages({
  messages,
  earlier,
}: {
  messages: readonly SealedCareIntakeMessage[];
  earlier: {
    has: boolean;
    loading: boolean;
    failed: boolean;
    load: () => void;
  };
}) {
  return (
    <CaseCard
      title="Messages"
      description="Oldest first, as plain text. Pictures and formatting are left out."
    >
      <div className="flex flex-col gap-4">
        {earlier.failed ? (
          <p role="alert" className="text-sm">
            Couldn’t load earlier messages. Try again.
          </p>
        ) : null}
        {earlier.has ? (
          <div>
            <Button
              variant="outline"
              size="sm"
              disabled={earlier.loading}
              focusableWhenDisabled
              onClick={earlier.load}
            >
              {earlier.loading ? "Loading…" : "Show earlier messages"}
            </Button>
          </div>
        ) : null}
        {messages.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            This conversation has no messages.
          </p>
        ) : (
          <ol className="flex flex-col gap-4">
            {messages.map((message) => (
              <IntakeMessage key={message.id} message={message} />
            ))}
          </ol>
        )}
      </div>
    </CaseCard>
  );
}
