"use client";

import type { SupportCover } from "@asym/api/admin/support-hub/answers";
import * as React from "react";
import { toast } from "sonner";

import { useSupportInboxCover } from "../../../hooks/use-support-inbox-settings";
import { useSaveSupportInboxCover } from "../../../hooks/use-support-mutations";
import { toastSupportWriteFailure } from "../../../lib/api-client";
import { SettingsListState } from "../SettingsListState";
import { SettingsPanel } from "../SettingsPanel";
import { SettingsToolbar } from "../SettingsToolbar";
import { UnconfirmedSave } from "../UnconfirmedSave";
import { NO_NAME, NobodyToChoose, PeopleChoice } from "./PeopleChoice";
import type { StaffMember } from "./PeopleChoice";

type CoveredInbox = SupportCover["inboxes"][number];

interface Draft {
  chosen: string[];
  startedFrom: string[];
}

const samePeople = (left: string[], right: string[]) =>
  left.length === right.length && left.every((id) => right.includes(id));

const names = (people: CoveredInbox["people"]) =>
  people.map(({ name }) => name ?? NO_NAME).join(", ") || "nobody";

function CoverForm({
  inbox,
  agents,
}: {
  inbox: CoveredInbox;
  agents: StaffMember[];
}) {
  const save = useSaveSupportInboxCover();
  const covering = inbox.people.map(({ id }) => id);
  const [draft, setDraft] = React.useState<Draft | null>(null);
  const [isEmpty, setIsEmpty] = React.useState(false);

  const chosen = (draft?.chosen ?? covering).filter((id) =>
    agents.some((person) => person.id === id),
  );

  const isDirty = draft !== null && !samePeople(chosen, covering);

  if (draft && !isDirty) {
    setDraft(null);
  }

  const isOvertaken = isDirty && !samePeople(draft.startedFrom, covering);

  const handleSave = async () => {
    if (chosen.length === 0) {
      setIsEmpty(true);

      return;
    }

    try {
      await save.mutateAsync({
        inboxId: inbox.id,
        userIds: chosen,
        expectedUserIds: covering,
      });
      toast.success(`Saved who covers the ${inbox.name} inbox.`);
    } catch (error) {
      toastSupportWriteFailure(
        error,
        "Couldn’t save who covers this inbox. Try again.",
      );
    }
  };

  return (
    <>
      <PeopleChoice
        legend={`Who covers the ${inbox.name} inbox`}
        agents={agents}
        chosen={chosen}
        isEmpty={isEmpty}
        readOnly={save.isPending}
        onChange={(next) => {
          setIsEmpty(false);
          setDraft({
            chosen: next,
            startedFrom: draft?.startedFrom ?? covering,
          });
        }}
      />
      {isOvertaken ? (
        <p role="status" className="text-sm text-foreground">
          {`Somebody else changed this list. Stored now: ${names(inbox.people)}. Your choice isn’t saved yet.`}
        </p>
      ) : null}
      {save.heldFor({ inboxId: inbox.id }) ? (
        <UnconfirmedSave onReadAgain={() => save.readAgain()} />
      ) : null}
      <SettingsToolbar
        isDirty={isDirty}
        isSaving={save.isPending}
        savedLabel={covering.length > 0 ? "Saved" : "Nobody is chosen yet."}
        onSave={() => {
          handleSave().catch(globalThis.reportError);
        }}
        onCancel={() => {
          setDraft(null);
          setIsEmpty(false);
        }}
      />
    </>
  );
}

function CoverPanel({
  inbox,
  staff,
}: {
  inbox: CoveredInbox;
  staff: SupportCover["staff"];
}) {
  if (!staff) {
    return (
      <p className="text-sm text-foreground">
        {inbox.people.length > 0
          ? names(inbox.people)
          : "Nobody covers this inbox yet. Ask an administrator to choose someone."}
      </p>
    );
  }

  const agents = staff.filter(({ isAgent }) => isAgent);

  return agents.length > 0 ? (
    <CoverForm inbox={inbox} agents={agents} />
  ) : (
    <NobodyToChoose />
  );
}

export function InboxCoverPanel() {
  const cover = useSupportInboxCover();

  if (!cover.data) {
    return (
      <SettingsPanel title="Who covers the inboxes">
        <SettingsListState
          noun="who covers the inboxes"
          isLoading={cover.isLoading}
          isError={cover.isError}
          itemCount={0}
          onRetry={cover.refetch}
        >
          {null}
        </SettingsListState>
      </SettingsPanel>
    );
  }

  const { inboxes, staff } = cover.data;

  return inboxes.map((inbox) => (
    <SettingsPanel
      key={inbox.id}
      title={`Who covers the ${inbox.name} inbox`}
      description="They look after conversations nobody has taken yet. Everyone on staff can still open Support Hub."
    >
      <CoverPanel inbox={inbox} staff={staff} />
    </SettingsPanel>
  ));
}
