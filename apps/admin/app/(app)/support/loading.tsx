import { SUPPORT_INBOX_PAGE_META } from "@/components/table-page-meta";
import { SupportInboxSkeleton } from "@/features/support-hub/components/SupportInboxSkeleton";
import { SupportWorkspaceShell } from "@/features/support-hub/components/workspace";

export default function Loading() {
  return (
    <SupportWorkspaceShell section="inbox" {...SUPPORT_INBOX_PAGE_META}>
      <SupportInboxSkeleton />
    </SupportWorkspaceShell>
  );
}
