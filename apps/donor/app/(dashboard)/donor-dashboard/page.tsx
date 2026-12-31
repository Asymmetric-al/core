import { PASSWORD_RECOVERY_PATHS } from "@asym/auth/password-recovery";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Suspense } from "react";

import { DonorPortalContentSkeleton } from "./donor-portal-frame-skeleton";
import { PortalPage } from "./portal-page";
import { DonorDashboardMainBody } from "../../../features/donor/components/donor-dashboard-main-body";
import { SetPasswordOffer } from "../../../features/donor/components/set-password-offer";

export default function Page() {
  return (
    <PortalPage fallback={<DonorPortalContentSkeleton />}>
      <DonorDashboardMainBody />
      <Suspense fallback={null}>
        <SetPasswordOffer>
          <p className="mx-auto w-full max-w-6xl text-sm text-muted-foreground">
            Prefer to sign in with a password?{" "}
            <Link
              href={PASSWORD_RECOVERY_PATHS.reset}
              className="font-medium text-foreground underline underline-offset-4"
            >
              Set a password
            </Link>
          </p>
        </SetPasswordOffer>
      </Suspense>
    </PortalPage>
  );
}
