"use client";

import type { ReplyDestinations } from "@asym/api/email/reply-destination-answers";
import { useState } from "react";

import { MailboxCode } from "./MailboxCode";

interface Typed {
  readonly text: string;
  readonly since: string | null;
}

export function OtherMailbox({
  destinations: { check, enabled },
  setupId,
  tested,
}: {
  destinations: ReplyDestinations;
  setupId: string;
  tested: string;
}) {
  const [typed, setTyped] = useState<Typed | null>(null);
  const known = check?.mailbox === tested ? null : check;
  const since = known?.id ?? null;
  const isEdited = typed !== null && typed.since === since;

  return (
    <MailboxCode
      check={known}
      isEnabled={enabled}
      mailbox={isEdited ? typed.text : (known?.mailbox ?? "")}
      proof={null}
      setupId={setupId}
      onMailbox={(text) => setTyped(text === null ? null : { text, since })}
    />
  );
}
