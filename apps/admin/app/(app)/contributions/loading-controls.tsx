"use client";

import { useMC } from "@asym/lib/mission-control/context";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

import { canChooseOrganizationFunds } from "./page-access";

export function ContributionControlSkeletons() {
  const { capabilities, user } = useMC();

  return (
    <>
      <div className="flex flex-wrap gap-x-2 gap-y-1 empty:hidden md:contents">
        {capabilities.includes("contributions.use_provider_actions") ? (
          <Skeleton
            aria-hidden="true"
            className="h-8 w-50 pointer-coarse:h-11"
          />
        ) : null}
        {process.env.NEXT_PUBLIC_ADMIN_CONTRIBUTIONS_USE_MOCK === "1" ? null : (
          <Skeleton
            aria-hidden="true"
            className="h-9 w-36 pointer-coarse:h-11"
          />
        )}
      </div>
      {canChooseOrganizationFunds(Boolean(user), capabilities) ? (
        <Skeleton aria-hidden="true" className="h-8 w-40 pointer-coarse:h-11" />
      ) : null}
    </>
  );
}
