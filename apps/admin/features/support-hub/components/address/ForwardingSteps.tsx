"use client";

import {
  FORWARDING_LIMITS,
  forwardingSteps,
} from "../../lib/address-instructions";
import type { OpenAddressDetails } from "../../lib/address-steps";
import { ConfirmationCode } from "./ConfirmationCode";

export function ForwardingSteps({
  setup: { id, mailService, publicAddress },
}: {
  setup: OpenAddressDetails["setup"];
}) {
  const address = publicAddress ?? "";
  const { notes, steps } = forwardingSteps(mailService, address);

  return (
    <>
      <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm leading-relaxed">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {mailService === "google" ? (
        <ConfirmationCode address={address} setupId={id} />
      ) : null}
      <div className="flex flex-col gap-2 text-sm leading-relaxed text-muted-foreground">
        {notes.map((note) => (
          <p key={note}>{note}</p>
        ))}
        <p>{FORWARDING_LIMITS}</p>
      </div>
    </>
  );
}
