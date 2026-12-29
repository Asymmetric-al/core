"use client";

import {
  TenantLink as Link,
  useRoutePathname,
} from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { buttonVariants } from "@asym/ui/components/shadcn/button";
import { ShieldAlert } from "lucide-react";
import { createPortal } from "react-dom";

import { useHasEmergencyReviews } from "../../hooks/use-care";

import { useShellNavigation } from "@/components/studio/shell-navigation-guard";

const CARE_HOME = "/care";

function WaitingReviewNotice() {
  const { fullscreenElement } = useShellNavigation();
  const { data: waiting } = useHasEmergencyReviews();

  const notice = (
    <div role="status" className="shrink-0 print:hidden">
      {waiting ? (
        <div className="px-4 py-3">
          <Alert variant="warning" role={undefined}>
            <ShieldAlert aria-hidden="true" />
            <AlertDescription>
              <div className="flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <p>
                  Emergency access was used in Member Care. Read why and review
                  it.
                </p>
                <Link
                  href={CARE_HOME}
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  Open Member Care
                </Link>
              </div>
            </AlertDescription>
          </Alert>
        </div>
      ) : null}
    </div>
  );

  return fullscreenElement ? createPortal(notice, fullscreenElement) : notice;
}

export function EmergencyNotice() {
  const { capabilities } = useMC();
  const pathname = useRoutePathname();

  return capabilities.includes("care.access") && pathname !== CARE_HOME ? (
    <WaitingReviewNotice />
  ) : null;
}
