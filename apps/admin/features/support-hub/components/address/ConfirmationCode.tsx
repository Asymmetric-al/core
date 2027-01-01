"use client";

import type { ForwardingConfirmation } from "@asym/api/admin/support-hub/address-setup-answers";
import { CopyField } from "@asym/ui/components/primitives/copy-field";

import { useSpokenChange } from "../../hooks/use-spoken-change";
import { useForwardingConfirmation } from "../../hooks/use-support-address";
import { SettingsListState } from "../settings/SettingsListState";

import { Moment } from "@/app/(app)/settings/editor-parts";

type Confirmation = Extract<
  ForwardingConfirmation,
  { allowed: true }
>["confirmation"];

const NOT_YET =
  "No code from Google has arrived yet. It shows here on its own. If Gmail doesn’t ask for a code, go on with the next step.";

const AGAIN =
  "Let Gmail send the confirmation again. If that doesn’t help, use a new address instead.";

const HIDDEN = {
  unproved: `A message that looks like Google’s confirmation arrived, but Asym can’t prove that Google sent it. So it doesn’t show the code. ${AGAIN}`,
  unreadable: `Google’s confirmation arrived, but Asym found no clear code in it. ${AGAIN}`,
} as const;

function confirmationWords(confirmation: Confirmation, address: string) {
  if (confirmation === null) {
    return NOT_YET;
  }

  if (confirmation.state === "code") {
    return `Google sent this code for ${address}.`;
  }

  return confirmation.state === "other_mailbox"
    ? `Google’s confirmation is for another mailbox, ${confirmation.mailbox}, so Asym doesn’t show its code. Turn on the forwarding in the settings of ${address} itself. If that isn’t possible, use a new address instead.`
    : HIDDEN[confirmation.state];
}

function Arrived({
  address,
  confirmation,
}: {
  address: string;
  confirmation: Confirmation;
}) {
  const words = confirmationWords(confirmation, address);
  useSpokenChange(words);

  return (
    <div className="flex w-full flex-col gap-2">
      {confirmation?.state === "code" ? (
        <CopyField label="Code from Google" value={confirmation.code} />
      ) : null}
      <p className="text-sm leading-relaxed">
        {words}
        {confirmation ? (
          <>
            {" It arrived on "}
            <Moment at={confirmation.receivedAt} />.
          </>
        ) : null}
      </p>
      {confirmation?.state === "code" ? (
        <p className="text-sm leading-relaxed">
          Enter it in the Gmail settings and choose Verify. That alone doesn’t
          forward any mail: go on with the next steps there.
        </p>
      ) : null}
    </div>
  );
}

export function ConfirmationCode({
  address,
  setupId,
}: {
  address: string;
  setupId: string;
}) {
  const { data, isError, isLoading, refetch } =
    useForwardingConfirmation(setupId);

  return (
    <SettingsListState
      noun="the code from Google"
      isLoading={isLoading}
      isError={isError}
      itemCount={data ? 1 : 0}
      onRetry={refetch}
    >
      {data?.allowed ? (
        <Arrived address={address} confirmation={data.confirmation} />
      ) : null}
    </SettingsListState>
  );
}
