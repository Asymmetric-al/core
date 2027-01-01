"use client";

import type { SupportAddressSetup } from "@asym/api/admin/support-hub/address-setup-answers";
import { Button } from "@asym/ui/components/shadcn/button";

import type { CommandState } from "../../hooks/use-repeatable-command";
import { useCancelAddressSetup } from "../../hooks/use-support-address";
import { useConfirm } from "../workspace/confirm-provider";
import { CommandNotice } from "./CommandNotice";

import { runDetached } from "@/lib/detached";

const NOTHING_OUTSIDE =
  "Nothing outside Asym was changed for it. You can’t go back to this setup, but you can start a new one.";

const KEPT =
  "Asym keeps mail for up to 14 days from first receipt. Canceling won’t change that deadline or show the mail in Support.";

function consequencesOf({ path, receivingAddress }: SupportAddressSetup) {
  if (receivingAddress === null) {
    return NOTHING_OUTSIDE;
  }

  return path === "new"
    ? `${KEPT} DNS records that were added stay until somebody removes them there.`
    : `${KEPT} If forwarding is already on in the mailbox, it goes on until somebody turns it off there.`;
}

function labelOf({ isPending, isUnconfirmed }: CommandState) {
  if (isPending) {
    return "Canceling…";
  }

  return isUnconfirmed ? "Send again" : "Cancel setup";
}

export function CancelSetup({ setup }: { setup: SupportAddressSetup }) {
  const confirm = useConfirm();
  const cancel = useCancelAddressSetup(setup.id);

  const ask = async () => {
    const isSure = await confirm({
      title: "Cancel this setup?",
      description: consequencesOf(setup),
      confirmLabel: "Cancel setup",
      dismissLabel: "Keep setup",
    });

    if (isSure) {
      cancel.run({ expectedRevision: setup.revision });
    }
  };

  return (
    <div className="flex flex-col items-start gap-3">
      <CommandNotice command={cancel} title="This setup wasn’t canceled" />
      <Button
        type="button"
        variant="ghost"
        disabled={cancel.isPending}
        focusableWhenDisabled
        onClick={() => {
          if (cancel.isUnconfirmed) {
            cancel.sendAgain();
          } else {
            runDetached(ask());
          }
        }}
      >
        {labelOf(cancel)}
      </Button>
    </div>
  );
}
