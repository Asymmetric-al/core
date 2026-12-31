import { PASSWORD_RECOVERY_PATHS } from "@asym/auth/password-recovery";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Suspense } from "react";

import { SetPasswordOffer } from "../../../../features/donor/components/set-password-offer";

import Loading from "./loading";
import PageClient from "./page-client";
import { PortalPage } from "../portal-page";

export default function Page() {
  return (
    <PortalPage fallback={<Loading />}>
      <PageClient
        setPassword={
          <Suspense fallback={null}>
            <SetPasswordOffer>
              <p className="mb-4 text-sm text-muted-foreground">
                You signed in by email within the last hour, so you don’t need a
                current password.{" "}
                <Link
                  href={PASSWORD_RECOVERY_PATHS.reset}
                  className="font-medium text-foreground underline underline-offset-4"
                >
                  Set a password
                </Link>
              </p>
            </SetPasswordOffer>
          </Suspense>
        }
      />
    </PortalPage>
  );
}
