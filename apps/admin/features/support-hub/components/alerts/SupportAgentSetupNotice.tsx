"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import { X } from "lucide-react";
import { useState } from "react";

import { SUPPORT_AGENT_SETUP_MESSAGE } from "../../lib/agent-setup";

export function SupportAgentSetupNotice({
  visible,
  canManageAll,
}: {
  visible: boolean;
  canManageAll: boolean;
}) {
  const [dismissed, setDismissed] = useState(false);

  if (dismissed || !visible) {
    return null;
  }

  return (
    <Alert role="status">
      <div className="col-start-2 flex items-center justify-between gap-2">
        <AlertTitle>Support agent setup</AlertTitle>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Dismiss support agent setup"
          onClick={() => setDismissed(true)}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      <AlertDescription>
        <p>
          {canManageAll
            ? "You’re not set up as a support agent yet. Review the collaborator list in Support settings. Adding agents isn’t available in Support Hub yet."
            : SUPPORT_AGENT_SETUP_MESSAGE}
        </p>
        {canManageAll ? (
          <Link
            href="/support/settings/collaborators"
            className={buttonVariants({ variant: "link" })}
          >
            Review collaborators
          </Link>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
