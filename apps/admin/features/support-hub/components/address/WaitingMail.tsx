"use client";

import type { SupportAddressReview } from "@asym/api/admin/support-hub/address-setup-answers";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";

import { useSpokenChange } from "../../hooks/use-spoken-change";
import { useSupportAddressReview } from "../../hooks/use-support-address";
import { useSupportNow } from "../../lib/now";
import { minutesBetween } from "../../lib/time";
import { SettingsListState } from "../settings/SettingsListState";

import { Moment } from "@/app/(app)/settings/editor-parts";

type Waiting = Extract<SupportAddressReview, { allowed: true }>["waiting"];

const NONE = "No mail is being held for this setup.";

const SOON_MINUTES = 48 * 60;

const waitingWords = ({ count }: Waiting) =>
  count === 1 ? "1 message is waiting" : `${count} messages are waiting`;

function HeldMail({ waiting }: { waiting: Waiting }) {
  const { count, expiresAt, oldestAt } = waiting;
  const now = useSupportNow();
  useSpokenChange(count === 0 ? NONE : waitingWords(waiting));

  if (count === 0) {
    return <p className="text-sm text-muted-foreground">{NONE}</p>;
  }

  const left = expiresAt === null ? null : minutesBetween(now, expiresAt);
  const isUrgent = left !== null && left < SOON_MINUTES;

  return (
    <Alert variant={isUrgent ? "warning" : "info"} role="note">
      <AlertTitle>
        {isUrgent
          ? "Held mail expires soon."
          : "Mail is arriving while setup is incomplete."}
      </AlertTitle>
      <AlertDescription>
        <p>
          {isUrgent ? "Mail is arriving while setup is incomplete. " : null}
          It is being held for authorized review. The 14 days start when the
          mail provider first receives each message.
        </p>
        <p>
          {waitingWords(waiting)}
          {oldestAt === null ? null : (
            <>
              {", the oldest since "}
              <Moment at={oldestAt} />
            </>
          )}
          .
        </p>
        {expiresAt === null ? null : (
          <p>
            The oldest message expires at <Moment at={expiresAt} />. Allow time
            for delivery after activation.
          </p>
        )}
      </AlertDescription>
    </Alert>
  );
}

export function WaitingMail({ setupId }: { setupId: string }) {
  const review = useSupportAddressReview(setupId);
  const waiting = review.data?.allowed ? review.data.waiting : null;

  return (
    <SettingsListState
      noun="the held mail"
      isLoading={review.isLoading}
      isError={review.isError}
      itemCount={review.isError || review.data === undefined ? 0 : 1}
      onRetry={review.refetch}
    >
      {waiting === null ? null : <HeldMail waiting={waiting} />}
    </SettingsListState>
  );
}
