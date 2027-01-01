"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import { ArrowLeft } from "lucide-react";

import { INBOX_SETTINGS } from "../../lib/address-links";

export function BackToInboxes() {
  return (
    <ButtonLink
      variant="ghost"
      size="sm"
      className="self-start"
      render={<Link href={INBOX_SETTINGS} />}
    >
      <ArrowLeft aria-hidden="true" />
      Inbox identity
    </ButtonLink>
  );
}
