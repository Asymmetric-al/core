import type { Metadata } from "next";

import { RecordRequest } from "@/features/support-hub/components/requests/RecordRequest";
import { SupportWorkspaceShell } from "@/features/support-hub/components/workspace";

export const metadata: Metadata = {
  title: "Record a request · Support",
};

export default function RecordSupportRequestPage() {
  return (
    <SupportWorkspaceShell
      section="inbox"
      title="Record a request"
      description="For what somebody asked by phone or in person, so it isn’t forgotten."
    >
      <RecordRequest />
    </SupportWorkspaceShell>
  );
}
