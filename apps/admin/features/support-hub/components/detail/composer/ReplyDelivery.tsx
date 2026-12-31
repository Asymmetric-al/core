"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { AlertTriangle, MailQuestion } from "lucide-react";

import type { SupportReplyDestination } from "@asym/api/admin/support-hub/answers";

import type { EmailReply } from "./use-email-reply";

function sameAddress(left: string | null, right: string | null) {
  return left?.toLowerCase() === right?.toLowerCase();
}

function whoElse(others: number) {
  return others === 1
    ? "One other person was on this message. Only the address above gets your reply."
    : `${others} other people were on this message. Only the address above gets your reply.`;
}

export function ReplyAddresses({
  target,
}: {
  target: SupportReplyDestination;
}) {
  const lines = [
    ["To", target.to],
    [
      "From",
      target.senderEmail && `${target.senderName} <${target.senderEmail}>`,
    ],
    ["Subject", target.subject],
  ].flatMap(([label, value]) => (label && value ? [{ label, value }] : []));

  return (
    <div className="flex flex-col gap-1 text-xs">
      <dl className="flex flex-col gap-1">
        {lines.map(({ label, value }) => (
          <div key={label} className="flex gap-3">
            <dt className="min-w-12 shrink-0 text-muted-foreground">{label}</dt>
            <dd className="min-w-0 wrap-anywhere text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
      {target.to && target.from && !sameAddress(target.to, target.from) ? (
        <p className="text-foreground">
          This person wrote from {target.from} and asks for answers at{" "}
          {target.to}.
        </p>
      ) : null}
      {target.to && target.others > 0 ? (
        <p className="text-muted-foreground">{whoElse(target.others)}</p>
      ) : null}
    </div>
  );
}

function ReplyNotice({ disabled, onDone, reply }: ReplyDeliveryProps) {
  if (reply.newerMessage) {
    return (
      <Alert variant="warning">
        <MailQuestion aria-hidden="true" />
        <AlertTitle>There is a newer message</AlertTitle>
        <AlertDescription>
          <p>
            Read it above. Then change your reply if you need to, or keep it as
            it is.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => {
              reply.keepWriting();
              onDone();
            }}
          >
            Continue with this reply
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (!reply.problem) {
    return null;
  }

  const wasSent = reply.problem.code === "draft_sent";

  return (
    <Alert variant="warning">
      <AlertTriangle aria-hidden="true" />
      <AlertTitle>{wasSent ? "Already sent" : "Not ready to send"}</AlertTitle>
      <AlertDescription>
        <p>
          {reply.problem.message}
          {wasSent
            ? " You can see it in the conversation. What you write here is a new reply."
            : null}
        </p>
        {reply.changedElsewhere ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => {
              reply.loadStored();
              onDone();
            }}
          >
            Load what is stored
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

interface ReplyDeliveryProps {
  disabled: boolean;
  onDone: () => void;
  reply: EmailReply;
}

export function ReplyDelivery({ disabled, onDone, reply }: ReplyDeliveryProps) {
  return (
    <>
      <ReplyAddresses target={reply.target} />
      <ReplyNotice reply={reply} disabled={disabled} onDone={onDone} />
    </>
  );
}
