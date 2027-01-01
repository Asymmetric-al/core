"use client";

import { CopyField } from "@asym/ui/components/primitives/copy-field";

import type { OpenAddressDetails } from "../../lib/address-steps";
import { ForwardingSteps } from "./ForwardingSteps";
import { Task } from "./Task";

export function ForwardingInstructions({
  receivingAddress,
  setup,
}: {
  receivingAddress: string;
  setup: OpenAddressDetails["setup"];
}) {
  return (
    <Task title={`Forward the mail from ${setup.publicAddress ?? ""}`}>
      <p className="text-sm leading-relaxed">
        Complete these steps in your mail service, then return here.
      </p>
      <div className="w-full">
        <CopyField label="Forwarding address" value={receivingAddress} />
      </div>
      <ForwardingSteps setup={setup} />
    </Task>
  );
}
