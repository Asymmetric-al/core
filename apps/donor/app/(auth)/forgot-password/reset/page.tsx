import { readPasswordRecovery } from "@asym/auth/auth-screen";
import { ResetPasswordScreen } from "@asym/ui/components/auth/ResetPasswordScreen";

import type { Metadata } from "next";

import { readRequestOrganization } from "@/lib/auth/address-organization";
import { MAILBOX_PROOFS } from "@/lib/auth/mailbox-proofs";
import { hostLeafMetadata } from "@/lib/core-metadata";

export async function generateMetadata(): Promise<Metadata> {
  return await hostLeafMetadata({
    title: "Reset your password",
    description: "Finish resetting your donor portal password.",
  });
}

// Streams behind `loading.tsx`: the recovery session is read per request.
export default async function ResetPasswordPage() {
  const organization = await readRequestOrganization();

  const recovery = await readPasswordRecovery(
    organization === null ? undefined : MAILBOX_PROOFS,
  );

  return (
    <ResetPasswordScreen
      appId="donor"
      recovery={recovery}
      organization={organization}
    />
  );
}
