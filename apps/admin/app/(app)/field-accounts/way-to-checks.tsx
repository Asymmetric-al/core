"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { ButtonLink } from "@asym/ui/components/shadcn/button";

import { summaryOf } from "./checks/check-words";
import { useAccountChecks } from "./checks/checks-api";
import { isNoAccess } from "./field-accounts-api";
import { WayTo } from "./way-to";

function AccountChecks() {
  const { data, error } = useAccountChecks("open");
  const scopes = data?.pages[0]?.scopes ?? [];
  const isUnread = error !== null && !isNoAccess(error);

  return isUnread || (!error && scopes.length > 0) ? (
    <WayTo
      title="Account checks"
      description={
        isUnread ? "The account checks couldn’t load." : summaryOf(scopes)
      }
    >
      <ButtonLink
        variant="outline"
        size="sm"
        render={<Link href="/field-accounts/checks" />}
      >
        See account checks
      </ButtonLink>
    </WayTo>
  ) : null;
}

export function WayToChecks() {
  const { capabilities } = useMC();

  return capabilities.includes("field_accounts.view_integrity") ? (
    <AccountChecks />
  ) : null;
}
