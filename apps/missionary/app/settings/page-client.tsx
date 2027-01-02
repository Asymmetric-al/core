"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useAuth } from "@asym/lib/hooks";
import { MISSIONARY_SETTINGS_HEADER_VT_NAME } from "@asym/lib/view-transitions";
import { ChangeEmailForm } from "@asym/ui/components/auth/change-email-form";
import { ChangePasswordForm } from "@asym/ui/components/auth/change-password-form";
import { CloseAccount } from "@asym/ui/components/auth/close-account";
import { SignOutOtherSessions } from "@asym/ui/components/auth/sign-out-other-sessions";
import { PageHeader } from "@asym/ui/components/page-header";
import { ReadOnlyField } from "@asym/ui/components/primitives/read-only-field";
import { SettingsCard } from "@asym/ui/components/settings";
import * as React from "react";

/** Account and sign-in security; the supporter-facing page is edited at /profile. */
export default function SettingsPage() {
  const { user, loading } = useAuth();

  const accountEmail = user?.email || (loading ? "Loading…" : "Unavailable");

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Settings"
        titleViewTransitionName={MISSIONARY_SETTINGS_HEADER_VT_NAME}
        description="Your sign-in details and account security."
      />

      <div className="grid max-w-3xl gap-6">
        <SettingsCard
          title="Account"
          description={
            <>
              How supporters see you is set on your{" "}
              <Link
                href="/profile"
                className="font-medium text-foreground underline underline-offset-4"
              >
                giving page
              </Link>
              .
            </>
          }
        >
          <ReadOnlyField
            label="Sign-in email"
            value={accountEmail}
            description="Change it below."
          />
        </SettingsCard>

        <SettingsCard
          title="Sign-in email"
          description="Enter your current password to move your sign-in to another address."
        >
          <ChangeEmailForm />
        </SettingsCard>

        <SettingsCard
          title="Password"
          description="Enter your current password to choose a new one."
        >
          <ChangePasswordForm />
        </SettingsCard>

        <SettingsCard
          title="Signed-in devices"
          description="Lost a phone or used a shared computer? Sign out everywhere except here."
        >
          <SignOutOtherSessions />
        </SettingsCard>

        <CloseAccount />
      </div>
    </div>
  );
}
