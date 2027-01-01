"use client";

import { Button } from "@asym/ui/components/shadcn/button";

import { useRegisterAddress } from "../../hooks/use-support-address";
import { calledInbox } from "../../lib/address-draft";
import type { OpenAddressDesk } from "../../lib/address-draft";
import { domainOf } from "../../lib/address-steps";
import type { OpenAddressDetails } from "../../lib/address-steps";
import { CommandNotice } from "./CommandNotice";
import { Task } from "./Task";

const KEPT =
  "From then on, Asym keeps new mail to this address for up to 14 days from first receipt. Support can take it in only after activation and before it expires.";

function startWords({ forwards, setup }: OpenAddressDetails) {
  const address = setup.publicAddress ?? "";

  if (setup.path === "new") {
    return {
      title: `Reserve ${address}`,
      text: `Asym reserves this address and shows you the DNS records for ${domainOf(address)}.`,
      label: "Show the DNS records",
      confirms: "Confirm and show the DNS records",
    };
  }

  return forwards === false
    ? {
        title: `Start with ${address}`,
        text: "Mail to this address already comes to Asym, so nothing has to change in your mail service.",
        label: "Start",
        confirms: "Confirm and start",
      }
    : {
        title: "Get the forwarding address",
        text: `Asym makes an address of its own for ${address}. The mailbox forwards its mail there.`,
        label: "Show the forwarding address",
        confirms: "Confirm and show the forwarding address",
      };
}

function goesToWords(
  { goesTo, setup }: OpenAddressDetails,
  { inboxes }: OpenAddressDesk,
) {
  if (goesTo === null) {
    return KEPT;
  }

  if (goesTo.inboxId === setup.inboxId) {
    return "Mail to this address goes on coming to this inbox while you set it up.";
  }

  const rule = goesTo.byDomainRule ? ", by your rule for the whole domain" : "";
  const today = calledInbox(inboxes, goesTo.inboxId, "another inbox");
  const then = calledInbox(inboxes, setup.inboxId, "the chosen inbox");

  return `Mail to this address goes to ${today} today${rule}. From the day you activate this setup, it comes to ${then}. Until then, nothing changes.`;
}

export function StartKeeping({
  desk,
  details,
}: {
  desk: OpenAddressDesk;
  details: OpenAddressDetails;
}) {
  const { goesTo, setup } = details;
  const register = useRegisterAddress(setup.id);
  const { confirms, label, text, title } = startWords(details);

  const takesFromInboxId =
    goesTo === null || goesTo.inboxId === setup.inboxId ? null : goesTo.inboxId;

  const usual = takesFromInboxId === null ? label : confirms;
  const again = register.isUnconfirmed ? "Send again" : usual;

  return (
    <Task title={title}>
      <p className="text-sm leading-relaxed">{text}</p>
      <p className="text-sm leading-relaxed">{goesToWords(details, desk)}</p>
      <CommandNotice command={register} />
      <Button
        type="button"
        disabled={register.isPending || !desk.canStart}
        focusableWhenDisabled
        onClick={() => {
          if (register.isUnconfirmed) {
            register.sendAgain();
          } else {
            register.run({
              expectedRevision: setup.revision,
              takesFromInboxId,
            });
          }
        }}
      >
        {register.isPending ? "One moment…" : again}
      </Button>
    </Task>
  );
}
