import type { ReactNode } from "react";

import { SupportWorkspaceShell } from "@/features/support-hub/components/workspace/SupportWorkspaceShell";

export default function SupportContactsLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <SupportWorkspaceShell
      section={null}
      title="Support contacts"
      description="Saved contacts in your organization."
    >
      {children}
    </SupportWorkspaceShell>
  );
}
