import type { Metadata } from "next";
import { Suspense } from "react";

import { AddressLoading } from "@/features/support-hub/components/address/AddressLoading";
import { AddressSetup } from "@/features/support-hub/components/address/AddressSetup";
import { BackToInboxes } from "@/features/support-hub/components/address/BackToInboxes";

export const metadata: Metadata = {
  title: "Set up your Support email · Support settings",
};

type SetupParams = Promise<{ setupId: string }>;

async function OneSetup({ params }: { params: SetupParams }) {
  const { setupId } = await params;

  return <AddressSetup setupId={setupId} />;
}

export default function SupportAddressSetupPage({
  params,
}: {
  params: SetupParams;
}) {
  return (
    <div className="flex flex-col gap-4">
      <BackToInboxes />
      <Suspense fallback={<AddressLoading />}>
        <OneSetup params={params} />
      </Suspense>
    </div>
  );
}
