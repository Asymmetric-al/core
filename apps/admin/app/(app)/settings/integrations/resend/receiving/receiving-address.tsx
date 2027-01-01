import { RECEIVING_EVENTS } from "@asym/api/email/receiving/answers";
import type { ReceivingStatus } from "@asym/api/email/receiving/answers";
import { useId } from "react";

import { CopyableCode } from "../../../copyable-code";

import { ReceivingLink } from "./receiving-parts";

function eventsToChoose(address: ReceivingStatus["address"]) {
  if (address?.outcome === "ready") {
    return [];
  }

  return address?.outcome === "events_missing"
    ? address.missingEvents
    : RECEIVING_EVENTS;
}

export function ReceivingAddress({
  signedAddress,
  address,
}: {
  signedAddress: string;
  address: ReceivingStatus["address"];
}) {
  const headingId = useId();
  const eventsId = useId();
  const events = eventsToChoose(address);

  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <h3 id={headingId} className="font-medium">
        Address for Resend
      </h3>
      <p className="text-sm text-muted-foreground">
        Resend tells Asym about mail at this address. It belongs to your
        organization only and is entered under{" "}
        <ReceivingLink href="https://resend.com/webhooks">
          Resend webhooks
        </ReceivingLink>
        .
      </p>
      <CopyableCode label="Address" value={signedAddress} />
      {events.length > 0 ? (
        <div className="space-y-2">
          <p id={eventsId} className="text-sm">
            {address?.outcome === "events_missing"
              ? "Add these events there:"
              : "Choose these events there:"}
          </p>
          <ul aria-labelledby={eventsId} className="flex flex-wrap gap-2">
            {events.map((event) => (
              <li key={event}>
                <code className="rounded-md bg-muted px-2 py-1 font-mono text-xs">
                  {event}
                </code>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
