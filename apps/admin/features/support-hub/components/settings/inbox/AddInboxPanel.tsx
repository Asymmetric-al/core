"use client";

import type { SupportCover } from "@asym/api/admin/support-hub/answers";
import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
import { Button } from "@asym/ui/components/shadcn/button";
import { Input } from "@asym/ui/components/shadcn/input";
import * as React from "react";
import { toast } from "sonner";

import { useSupportInboxCover } from "../../../hooks/use-support-inbox-settings";
import { useAddSupportInbox } from "../../../hooks/use-support-mutations";
import { toastSupportWriteFailure } from "../../../lib/api-client";
import { SettingsPanel } from "../SettingsPanel";
import { UnconfirmedSave } from "../UnconfirmedSave";
import { NobodyToChoose, PeopleChoice } from "./PeopleChoice";
import type { StaffMember } from "./PeopleChoice";

const NAME_LIMIT = 80;

export function AddInboxForm({
  agents,
  onAdded,
}: {
  agents: StaffMember[];
  onAdded?: (inbox: SupportCover["inboxes"][number]) => void;
}) {
  const add = useAddSupportInbox();
  const nameRef = React.useRef<HTMLInputElement | null>(null);
  const [name, setName] = React.useState("");
  const [people, setPeople] = React.useState<string[]>([]);
  const [isChecked, setIsChecked] = React.useState(false);

  const chosen = people.filter((id) =>
    agents.some((person) => person.id === id),
  );

  const written = name.trim();
  let problem: string | undefined;

  if (written.length > NAME_LIMIT) {
    problem = `A name can have ${NAME_LIMIT} characters. Remove ${written.length - NAME_LIMIT}.`;
  } else if (isChecked && written === "") {
    problem = "Give the inbox a name.";
  }

  const handleAdd = async () => {
    if (add.isPending) {
      return;
    }

    setIsChecked(true);

    if (written === "" || written.length > NAME_LIMIT) {
      nameRef.current?.focus();

      return;
    }

    if (chosen.length === 0) {
      return;
    }

    try {
      const cover = await add.mutateAsync({ name: written, userIds: chosen });
      toast.success(`The ${written} inbox is added.`);
      const inbox = cover.inboxes.find((added) => added.name === written);

      if (onAdded && inbox) {
        onAdded(inbox);

        return;
      }

      setName("");
      setPeople([]);
      setIsChecked(false);
      nameRef.current?.focus();
    } catch (error) {
      toastSupportWriteFailure(error, "Couldn’t add this inbox. Try again.");
    }
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        handleAdd().catch(globalThis.reportError);
      }}
    >
      <div className="max-w-sm">
        <LabeledField label="Name" error={problem}>
          <Input
            ref={nameRef}
            value={name}
            required
            autoComplete="off"
            readOnly={add.isPending}
            onChange={(event) => setName(event.target.value)}
          />
        </LabeledField>
      </div>
      <PeopleChoice
        legend="Who covers it"
        showLegend
        agents={agents}
        chosen={chosen}
        isEmpty={isChecked && chosen.length === 0}
        readOnly={add.isPending}
        onChange={setPeople}
      />
      {add.isHeld ? (
        <UnconfirmedSave onReadAgain={() => add.readAgain()} />
      ) : null}
      <Button
        type="submit"
        size="sm"
        className="self-start"
        disabled={add.isPending}
        focusableWhenDisabled
      >
        {add.isPending ? "Adding…" : "Add inbox"}
      </Button>
    </form>
  );
}

export function AddInboxPanel() {
  const { data: cover } = useSupportInboxCover();

  if (!cover?.takesRequests || !cover.staff) {
    return null;
  }

  const agents = cover.staff.filter(({ isAgent }) => isAgent);

  return (
    <SettingsPanel
      title="Add an inbox"
      description="It keeps requests together that people make by phone or in person. It starts without an email address."
    >
      {agents.length > 0 ? (
        <AddInboxForm agents={agents} />
      ) : (
        <NobodyToChoose />
      )}
    </SettingsPanel>
  );
}
