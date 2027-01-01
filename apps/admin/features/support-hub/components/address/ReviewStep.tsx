"use client";

import type {
  SupportAddressObstacle,
  SupportAddressSetup,
} from "@asym/api/admin/support-hub/address-setup-answers";
import { LIVE_ADDRESS_STAYS } from "@asym/api/admin/support-hub/address-setup-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { focusOn, useFocusHandoff } from "@asym/ui/hooks";
import { useRef } from "react";

import type { RepeatableCommand } from "../../hooks/use-repeatable-command";
import { useSpokenChange } from "../../hooks/use-spoken-change";
import { useSupportAddressReview } from "../../hooks/use-support-address";
import { calledInbox } from "../../lib/address-draft";
import type { AddressInbox, OpenAddressDesk } from "../../lib/address-draft";
import type { OpenReview } from "../../lib/address-review";
import type { AddressStep, OpenAddressDetails } from "../../lib/address-steps";
import { SettingsListState } from "../settings/SettingsListState";
import { ActivationNotice } from "./ActivationNotice";
import { AddressFacts } from "./AddressFacts";
import { AdministratorsOnly } from "./AdministratorsOnly";
import { ObstacleTask } from "./ObstacleTask";
import { StartKeeping } from "./StartKeeping";
import { StatusLine } from "./StatusLine";
import { Task } from "./Task";
import { WaitingMail } from "./WaitingMail";

interface Step {
  readonly activate: RepeatableCommand<{ expectedRevision: number }>;
  readonly desk: OpenAddressDesk;
  readonly details: OpenAddressDetails;
  readonly onStep: (step: AddressStep) => void;
}

const READY =
  "Everything is ready. Check the details below, then activate the inbox.";

const OPEN_TO_ALL =
  "Everyone in this inbox can read the mail for this address, password and sign-in mail too. Don’t use an address that somebody signs in with anywhere.";

function statusWords(left: number) {
  if (left === 0) {
    return READY;
  }

  const things =
    left === 1 ? "One thing still has" : `${left} things still have`;

  return `${things} to be done before you can activate this inbox.`;
}

function Left({
  obstacle,
  ...step
}: Step & { obstacle: SupportAddressObstacle }) {
  return obstacle.outcome === "not_registered" ? (
    <StartKeeping desk={step.desk} details={step.details} />
  ) : (
    <ObstacleTask {...step} obstacle={obstacle} />
  );
}

function heldWords(count: number) {
  if (count === 0) {
    return [];
  }

  return count === 1
    ? ["The message that waits goes there too, with the time when it arrived."]
    : [
        `The ${count} messages that wait go there too, with the times when they arrived.`,
      ];
}

function newMailWords(
  { inboxId, publicAddress }: SupportAddressSetup,
  { goesTo }: OpenAddressDetails,
  inboxes: readonly AddressInbox[],
) {
  const here = calledInbox(inboxes, inboxId, "the chosen inbox");

  if (goesTo?.inboxId === inboxId) {
    return [`New mail to ${publicAddress} goes on coming to ${here}.`];
  }

  const starts = `From then on, new mail to ${publicAddress} comes to ${here}.`;

  if (goesTo === null) {
    return [starts];
  }

  const today = calledInbox(
    inboxes,
    goesTo.inboxId,
    "the inbox that gets it today",
  );

  return [starts, `It stops going to ${today}.`];
}

function Activation({
  activate,
  canStart,
  changes,
  revision,
}: {
  activate: Step["activate"];
  canStart: boolean;
  changes: readonly string[];
  revision: number;
}) {
  const label = activate.isUnconfirmed ? "Send again" : "Activate inbox";

  return (
    <Task title="What changes when you activate it">
      {changes.map((words) => (
        <p key={words} className="text-sm leading-relaxed">
          {words}
        </p>
      ))}
      <p className="text-sm leading-relaxed">{OPEN_TO_ALL}</p>
      <p className="text-sm leading-relaxed">
        Once it’s live, there is no way back: {LIVE_ADDRESS_STAYS}
      </p>
      <ActivationNotice command={activate} />
      <Button
        type="button"
        disabled={activate.isPending || !canStart}
        focusableWhenDisabled
        onClick={() => {
          if (activate.isUnconfirmed) {
            activate.sendAgain();
          } else {
            activate.run({ expectedRevision: revision });
          }
        }}
      >
        {activate.isPending ? "One moment…" : label}
      </Button>
    </Task>
  );
}

function OpenedReview({
  isUnread,
  review,
  ...step
}: Step & { isUnread: boolean; review: OpenReview }) {
  const { activate, desk, details } = step;
  const { setup, unmet } = review;
  const isReady = unmet.length === 0;
  const sentence = useRef<HTMLParagraphElement>(null);

  const status =
    isReady && isUnread
      ? "The review couldn’t be refreshed. Try again before activating the inbox."
      : statusWords(unmet.length);

  const handsOver = useFocusHandoff(() => focusOn(sentence.current));
  useSpokenChange(status, sentence);

  return (
    <>
      <StatusLine ref={sentence}>{status}</StatusLine>
      {isReady ? null : <ActivationNotice command={activate} />}
      {unmet.map((obstacle) => (
        <div key={obstacle.outcome} ref={handsOver}>
          <Left {...step} obstacle={obstacle} />
        </div>
      ))}
      <AddressFacts inboxes={desk.inboxes} review={review} />
      <WaitingMail setupId={setup.id} />
      {isReady ? (
        <div ref={handsOver}>
          <Activation
            activate={activate}
            canStart={desk.canStart && !isUnread}
            changes={[
              ...newMailWords(setup, details, desk.inboxes),
              ...(isUnread ? [] : heldWords(review.waiting.count)),
            ]}
            revision={setup.revision}
          />
        </div>
      ) : null}
    </>
  );
}

export function ReviewStep(step: Step) {
  const review = useSupportAddressReview(step.details.setup.id);

  if (review.data?.allowed === false) {
    return <AdministratorsOnly />;
  }

  return (
    <SettingsListState
      noun="the review"
      isLoading={review.isLoading}
      isError={review.isError}
      itemCount={review.data === undefined ? 0 : 1}
      onRetry={review.refetch}
    >
      {review.data?.allowed ? (
        <OpenedReview
          {...step}
          isUnread={review.isError}
          review={review.data}
        />
      ) : null}
    </SettingsListState>
  );
}
