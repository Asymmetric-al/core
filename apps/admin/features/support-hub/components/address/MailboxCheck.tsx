"use client";

import { useReplyDestinations } from "../../hooks/use-reply-destinations";
import type { MailboxProof } from "../../lib/mailbox-words";
import { SettingsListState } from "../settings/SettingsListState";
import { MailboxCode } from "./MailboxCode";
import { NeedsReplyRight } from "./NeedsReplyRight";

export function MailboxCheck({
  mailbox,
  proof,
  setupId,
}: {
  mailbox: string;
  proof: MailboxProof;
  setupId: string;
}) {
  const { data, isError, isForbidden, isLoading, refetch } =
    useReplyDestinations(setupId);

  if (isForbidden) {
    return <NeedsReplyRight />;
  }

  return (
    <SettingsListState
      noun="the last code check"
      isLoading={isLoading}
      isError={isError}
      itemCount={data ? 1 : 0}
      onRetry={refetch}
    >
      {data ? (
        <MailboxCode
          check={data.check}
          isEnabled={data.enabled}
          mailbox={mailbox}
          proof={proof}
          setupId={setupId}
        />
      ) : null}
    </SettingsListState>
  );
}
