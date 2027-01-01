import { ChangeEmailForm } from "@asym/ui/components/auth/change-email-form";
import { ChangePasswordForm } from "@asym/ui/components/auth/change-password-form";
import { CloseAccount } from "@asym/ui/components/auth/close-account";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { SettingsCard } from "@asym/ui/components/settings";

import type { Metadata } from "next";

export const metadata: Metadata = { title: "Your account" };

export default function AccountPage() {
  return (
    <PageShell
      title="Your account"
      description="Your own sign-in to Mission Control."
      density="compact"
    >
      <div className="flex max-w-2xl flex-col gap-6">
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
        <CloseAccount />
      </div>
    </PageShell>
  );
}
