import type { ReactNode } from "react";

import { SupportWorkspaceShell } from "@/features/support-hub/components/workspace/SupportWorkspaceShell";

export default function SupportKnowledgeLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <SupportWorkspaceShell
      section={null}
      title="Support knowledge"
      description="Internal knowledge for support replies."
    >
      {children}
    </SupportWorkspaceShell>
  );
}
