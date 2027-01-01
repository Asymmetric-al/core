"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { ButtonLink } from "@asym/ui/components/shadcn/button";

import { useSupportAddressDesk } from "../../hooks/use-support-address";
import { ADDRESS_START } from "../../lib/address-links";

export function SetUpAddressLink() {
  const { data: desk } = useSupportAddressDesk();

  const isNext =
    desk?.allowed &&
    desk.canStart &&
    desk.inboxes.every(({ address }) => address === null);

  return isNext ? (
    <ButtonLink size="sm" render={<Link href={ADDRESS_START} />}>
      Set up an email address
    </ButtonLink>
  ) : null;
}
