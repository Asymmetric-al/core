"use client";

import type { SupportCover } from "@asym/api/admin/support-hub/answers";
import { Switch } from "@asym/ui/components/shadcn/switch";
import { toast } from "sonner";

import { useSupportInboxCover } from "../../../hooks/use-support-inbox-settings";
import { useSetSupportAgent } from "../../../hooks/use-support-mutations";
import { toastSupportWriteFailure } from "../../../lib/api-client";
import { SettingsListState } from "../SettingsListState";
import { SettingsPanel } from "../SettingsPanel";
import { SettingsRow } from "../SettingsRow";
import { UnconfirmedSave } from "../UnconfirmedSave";

type StaffMember = NonNullable<SupportCover["staff"]>[number];

function AgentRow({ person }: { person: StaffMember }) {
  const save = useSetSupportAgent();
  const name = person.name ?? "Name not set";

  const change = async (isAgent: boolean) => {
    if (save.isPending) {
      return;
    }

    try {
      await save.mutateAsync({ userId: person.id, isAgent });
      toast.success(
        isAgent
          ? `${name} is a support agent now.`
          : `${name} isn’t a support agent any more.`,
      );
    } catch (error) {
      toastSupportWriteFailure(error, `Couldn’t change ${name}. Try again.`);
    }
  };

  return (
    <>
      <SettingsRow
        label={name}
        description={person.email ?? undefined}
        control
        orientation="inline"
      >
        <Switch
          checked={save.isPending ? save.variables.isAgent : person.isAgent}
          readOnly={save.isPending}
          onCheckedChange={(isAgent) => {
            change(isAgent).catch(globalThis.reportError);
          }}
        />
      </SettingsRow>
      {save.heldFor({ userId: person.id }) ? (
        <UnconfirmedSave onReadAgain={() => save.readAgain()} />
      ) : null}
    </>
  );
}

export function SupportAgentsPanel() {
  const cover = useSupportInboxCover();

  if (cover.data && !cover.data.staff) {
    return null;
  }

  const staff = cover.data?.staff ?? [];

  return (
    <SettingsPanel
      title="Who can answer"
      description="A support agent can answer people, take conversations and cover an inbox. Their name and email address stand under their replies."
    >
      <SettingsListState
        noun="who can answer"
        isLoading={cover.isLoading}
        isError={cover.isError}
        itemCount={staff.length}
        onRetry={cover.refetch}
      >
        <div className="flex max-h-96 flex-col gap-4 overflow-y-auto p-1">
          {staff.map((person) => (
            <AgentRow key={person.id} person={person} />
          ))}
        </div>
      </SettingsListState>
    </SettingsPanel>
  );
}
