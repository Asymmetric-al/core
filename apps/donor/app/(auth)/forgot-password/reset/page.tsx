import { readPasswordRecovery } from "@asym/auth/auth-screen";
import { ResetPasswordScreen } from "@asym/ui/components/auth/ResetPasswordScreen";

import type { Metadata } from "next";

import { hostLeafMetadata } from "@/lib/core-metadata";

export async function generateMetadata(): Promise<Metadata> {
  return await hostLeafMetadata({
    title: "Choose a new password",
    description: "Finish resetting your donor portal password.",
  });
}

// Streams behind `loading.tsx`: the recovery session is read per request.
export default async function ResetPasswordPage() {
  const recovery = await readPasswordRecovery();

  return <ResetPasswordScreen appId="donor" recovery={recovery} />;
}
