"use client";

import { focusOn, useFocusHandoff } from "@asym/ui/hooks";
import type { ComponentProps, RefObject } from "react";

import { useActivateAddress } from "../../hooks/use-support-address";
import { stopsMail } from "../../lib/address-obstacles";
import type { OpenReview } from "../../lib/address-review";
import type { AddressStep, OpenAddressDetails } from "../../lib/address-steps";
import { SettingsListState } from "../settings/SettingsListState";
import { SettingsPanel } from "../settings/SettingsPanel";
import { VerifyStep } from "./VerifyStep";

export function LiveTest({
  details,
  isUnread,
  onRetry,
  onStep,
  place,
  review,
}: {
  details: OpenAddressDetails;
  isUnread: boolean;
  onRetry: ComponentProps<typeof SettingsListState>["onRetry"];
  onStep: (step: AddressStep) => void;
  place: RefObject<HTMLDivElement | null>;
  review: OpenReview;
}) {
  const isStopped = review.unmet.some(stopsMail);
  const testState = isStopped ? "stopped" : "tests";
  const activate = useActivateAddress(review.setup.id, review.setup.revision);

  const toPanel = useFocusHandoff(() =>
    focusOn(place.current?.querySelector("h2")),
  );

  return (
    <div ref={place}>
      <SettingsPanel title="Test">
        <div key={isUnread ? "unread" : testState} ref={toPanel}>
          <SettingsListState
            noun="the test status"
            isLoading={false}
            isError={isUnread}
            itemCount={isUnread ? 0 : 1}
            onRetry={onRetry}
          >
            {isStopped ? (
              <p className="text-sm leading-relaxed">
                Testing has to wait until the problem above is solved.
              </p>
            ) : (
              <VerifyStep
                details={details}
                live={{ review, activate }}
                onStep={onStep}
              />
            )}
          </SettingsListState>
        </div>
      </SettingsPanel>
    </div>
  );
}
