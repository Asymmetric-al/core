"use client";

import type { SupportAddressSetup } from "@asym/api/admin/support-hub/address-setup-answers";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { focusOn } from "@asym/ui/hooks";
import { useState } from "react";
import type { MouseEvent } from "react";

import type { RepeatableCommand } from "../../hooks/use-repeatable-command";
import {
  choicesOf,
  MAIL_SERVICES,
  otherPath,
  sameChoices,
} from "../../lib/address-draft";
import type {
  AddressInbox,
  OpenAddressDesk,
  SaveAddressSetup,
  SetupChoices,
} from "../../lib/address-draft";
import type { OpenAddressDetails } from "../../lib/address-steps";
import { NO_NAME } from "../settings/inbox/PeopleChoice";
import { AddressForm } from "./AddressForm";
import type { FormStart } from "./AddressForm";
import { NewInbox } from "./NewInbox";

export interface EditedSetup extends SetupChoices {
  readonly revision: number;
}

const toHeading = ({ currentTarget }: MouseEvent<HTMLElement>) =>
  focusOn(currentTarget.closest("section")?.querySelector("h2"));

function SavedMeanwhile({
  inboxes,
  onKeep,
  onTake,
  setup,
}: {
  inboxes: readonly AddressInbox[];
  onKeep: () => void;
  onTake: () => void;
  setup: SupportAddressSetup;
}) {
  const facts = [
    ["Inbox", inboxes.find(({ id }) => id === setup.inboxId)?.name],
    ["Address", setup.publicAddress],
    ["Mail service", setup.mailService && MAIL_SERVICES[setup.mailService]],
  ] as const;

  return (
    <Alert variant="warning">
      <AlertTitle>
        {`${setup.changedBy?.name ?? NO_NAME} changed this setup while you were working`}
      </AlertTitle>
      <AlertDescription>
        <p>What you entered is still here. This is what is saved now:</p>
        <dl className="flex flex-col gap-1">
          {facts.map(([name, value]) => (
            <div key={name} className="flex flex-wrap gap-x-2">
              <dt>{`${name}:`}</dt>
              <dd className="font-medium">{value ?? "Nothing yet"}</dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={(event) => {
              toHeading(event);
              onKeep();
            }}
          >
            Keep what I entered
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={(event) => {
              toHeading(event);
              onTake();
            }}
          >
            Use what is saved
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

function StartsAgain({
  path,
  publicAddress,
  receivingAddress,
}: SupportAddressSetup) {
  return (
    <Alert variant="warning" role="note">
      <AlertTitle>This starts the connection again</AlertTitle>
      <AlertDescription>
        <p>
          Mail that already arrived stays kept for up to 14 days from when it
          reached Asym. After you save, you go through the connection again.
        </p>
        <p>
          {path === "new" || receivingAddress === publicAddress
            ? `Asym can’t undo what was changed for ${publicAddress} outside Asym.`
            : `If the mailbox ${publicAddress} already forwards to ${receivingAddress}, somebody has to change that there. Asym can’t do it.`}
        </p>
      </AlertDescription>
    </Alert>
  );
}

export function AddressStep({
  command,
  desk,
  details,
  edited,
  onEdit,
  onSave,
}: {
  command: RepeatableCommand<SaveAddressSetup>;
  desk: OpenAddressDesk;
  details: OpenAddressDetails;
  edited: EditedSetup | null;
  onEdit: (edited: EditedSetup | null) => void;
  onSave: (input: SaveAddressSetup, leaves: boolean) => void;
}) {
  const { forwards, setup } = details;
  const saved = choicesOf(setup);
  const { draft, path } = edited ?? saved;
  const revision = edited?.revision ?? setup.revision;
  const [isAdding, setIsAdding] = useState(false);
  const [startsAt, setStartsAt] = useState<FormStart>(null);
  const [round, setRound] = useState(0);

  const isChanged = edited !== null && !sameChoices(edited, saved);

  const isBehind =
    isChanged && !command.isLocked && revision !== setup.revision;

  const keepsAddress =
    path === setup.path && draft[path].trim() === setup.publicAddress;

  const startsAgain =
    setup.receivingAddress !== null &&
    (!keepsAddress || draft.inboxId !== setup.inboxId);

  const edit = (next: Partial<SetupChoices>) => {
    const choices = { draft, path, ...next };
    onEdit(sameChoices(choices, saved) ? null : { ...choices, revision });
  };

  const startOver = () => {
    onEdit(null);
    command.forget();
    setRound(round + 1);
  };

  const stopAdding = (at: FormStart) => {
    setStartsAt(at);
    setIsAdding(false);
  };

  if (isAdding) {
    return (
      <NewInbox
        onAdded={({ id }) => {
          edit({ draft: { ...draft, inboxId: id } });
          stopAdding("inbox");
        }}
        onBack={() => stopAdding("new-inbox")}
      />
    );
  }

  return (
    <>
      <AddressForm
        key={round}
        asksMailService={forwards !== false || !keepsAddress}
        command={isBehind ? { ...command, error: null } : command}
        draft={draft}
        inboxes={desk.inboxes}
        isOff={isBehind || !desk.canStart}
        notice={
          <>
            {isBehind ? (
              <SavedMeanwhile
                inboxes={desk.inboxes}
                onKeep={() => {
                  onEdit({ draft, path, revision: setup.revision });
                  command.forget();
                }}
                onTake={startOver}
                setup={setup}
              />
            ) : null}
            {startsAgain ? <StartsAgain {...setup} /> : null}
          </>
        }
        onAddInbox={() => setIsAdding(true)}
        onChange={(next) => edit({ draft: { ...draft, ...next } })}
        onSave={onSave}
        onSwitch={() => edit({ path: otherPath(path) })}
        path={path}
        saved={{ id: setup.id, revision }}
        startsAt={startsAt}
      />
      {isChanged && !isBehind && !command.isLocked ? (
        <Button
          type="button"
          variant="ghost"
          className="self-start"
          onClick={(event) => {
            toHeading(event);
            startOver();
          }}
        >
          Discard changes
        </Button>
      ) : null}
    </>
  );
}
