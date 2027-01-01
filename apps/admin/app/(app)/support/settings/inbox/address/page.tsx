import type { Metadata } from "next";
import { Suspense } from "react";

import { AddressLoading } from "@/features/support-hub/components/address/AddressLoading";
import { AddressStart } from "@/features/support-hub/components/address/AddressStart";
import { BackToInboxes } from "@/features/support-hub/components/address/BackToInboxes";

export const metadata: Metadata = {
  title: "Set up your Support email · Support settings",
};

export default function SupportAddressStartPage() {
  return (
    <div className="flex flex-col gap-4">
      <BackToInboxes />
      <Suspense fallback={<AddressLoading />}>
        <AddressStart />
      </Suspense>
    </div>
  );
}
