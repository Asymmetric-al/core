"use client";

import { useCopiedLinkHref } from "@asym/auth/tenant-navigation";
import { CopyField } from "@asym/ui/components/primitives/copy-field";

import { setupInstructions } from "../../lib/address-instructions";
import { setupHref } from "../../lib/address-links";
import type { OpenAddressDetails } from "../../lib/address-steps";
import { Disclosure } from "./Disclosure";

export function AdministratorHandoff({
  details,
}: {
  details: OpenAddressDetails;
}) {
  const copiedHref = useCopiedLinkHref();
  const { id, receivingAddress } = details.setup;

  const page = new URL(copiedHref(setupHref(id)), globalThis.location.origin);

  if (receivingAddress !== null) {
    page.searchParams.set("step", "connection");
  }

  return (
    <Disclosure title="I need my email administrator">
      <p>
        Your progress is saved. Send these instructions to the person who
        manages your email. You can come back here at any time.
      </p>
      <CopyField
        multiline
        action="Copy setup instructions"
        label="Setup instructions"
        value={setupInstructions(details, page.href)}
      />
    </Disclosure>
  );
}
