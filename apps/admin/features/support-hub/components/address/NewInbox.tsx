"use client";

import type { SupportCover } from "@asym/api/admin/support-hub/answers";
import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect, useRef } from "react";

import { useSupportInboxCover } from "../../hooks/use-support-inbox-settings";
import { AddInboxForm } from "../settings/inbox/AddInboxPanel";
import { NobodyToChoose } from "../settings/inbox/PeopleChoice";
import { SettingsListState } from "../settings/SettingsListState";

export function NewInbox({
  onAdded,
  onBack,
}: {
  onAdded: (inbox: SupportCover["inboxes"][number]) => void;
  onBack: () => void;
}) {
  const { data: cover, isError, isLoading, refetch } = useSupportInboxCover();
  const heading = useRef<HTMLHeadingElement>(null);
  const agents = cover?.staff?.filter(({ isAgent }) => isAgent) ?? [];

  useEffect(() => {
    heading.current?.focus();
  }, []);

  return (
    <div className="flex flex-col items-start gap-4">
      <h3
        ref={heading}
        tabIndex={-1}
        className="rounded-sm font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        Add a new inbox
      </h3>
      <SettingsListState
        noun="the people who can cover it"
        isLoading={isLoading}
        isError={isError}
        itemCount={cover ? 1 : 0}
        onRetry={refetch}
      >
        {agents.length > 0 ? (
          <AddInboxForm agents={agents} onAdded={onAdded} />
        ) : (
          <NobodyToChoose />
        )}
      </SettingsListState>
      <Button type="button" variant="ghost" onClick={onBack}>
        Back to the address
      </Button>
    </div>
  );
}
