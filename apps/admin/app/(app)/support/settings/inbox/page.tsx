import type { Metadata } from "next";

import { AddInboxPanel } from "@/features/support-hub/components/settings/inbox/AddInboxPanel";
import { EmailAddressesPanel } from "@/features/support-hub/components/settings/inbox/EmailAddressesPanel";
import { InboxCoverPanel } from "@/features/support-hub/components/settings/inbox/InboxCoverPanel";
import { InboxSettingsForm } from "@/features/support-hub/components/settings/inbox/InboxSettingsForm";

export const metadata: Metadata = {
  title: "Inbox identity · Support settings",
};

export default function SupportSettingsInboxPage() {
  return (
    <div className="flex flex-col gap-4">
      <EmailAddressesPanel />
      <InboxCoverPanel />
      <AddInboxPanel />
      <InboxSettingsForm />
    </div>
  );
}
