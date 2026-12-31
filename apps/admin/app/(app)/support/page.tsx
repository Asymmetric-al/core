import { SUPPORT_INBOX_PAGE_META } from "@/components/table-page-meta";
import { RecordRequestAction } from "@/features/support-hub/components/requests/RecordRequest";
import { SupportInbox } from "@/features/support-hub/components/SupportInbox";
import { SupportWorkspaceShell } from "@/features/support-hub/components/workspace";

export default function SupportPage() {
  return (
    <SupportWorkspaceShell
      section="inbox"
      {...SUPPORT_INBOX_PAGE_META}
      actions={<RecordRequestAction />}
    >
      <SupportInbox />
    </SupportWorkspaceShell>
  );
}

export const metadata = { title: "Support inbox" };
