import { AccountAddressScreen } from "@asym/ui/components/auth/AccountAddressScreen";

import type { Metadata } from "next";

import { coreLeafMetadata } from "@/lib/core-metadata";

export const metadata: Metadata = coreLeafMetadata({
  title: "Find your donor account",
  description: "Get the address of your donor account by email.",
});

export default function AccountAddressPage() {
  return <AccountAddressScreen />;
}
