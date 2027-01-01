import type { Metadata } from "next";
import { Suspense } from "react";

import { AddressLoading } from "@/features/support-hub/components/address/AddressLoading";
import { BackToInboxes } from "@/features/support-hub/components/address/BackToInboxes";
import { EmailSettings } from "@/features/support-hub/components/address/EmailSettings";

export const metadata: Metadata = {
  title: "Email settings · Support settings",
};

type SettingsParams = Promise<{ setupId: string }>;

async function OneAddress({ params }: { params: SettingsParams }) {
  const { setupId } = await params;

  return <EmailSettings setupId={setupId} />;
}

export default function SupportAddressSettingsPage({
  params,
}: {
  params: SettingsParams;
}) {
  return (
    <div className="flex flex-col gap-4">
      <BackToInboxes />
      <Suspense fallback={<AddressLoading />}>
        <OneAddress params={params} />
      </Suspense>
    </div>
  );
}
