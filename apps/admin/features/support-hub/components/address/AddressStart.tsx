"use client";

import { supportAddressPath } from "@asym/api/admin/support-hub/address-setup-answers";
import type {
  SupportAddressPath,
  SupportAddressSetup,
} from "@asym/api/admin/support-hub/address-setup-answers";
import { useTenantRouter } from "@asym/auth/tenant-navigation";
import { UnsavedChangesGuard } from "@asym/ui/components/primitives/unsaved-changes-guard";
import { parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { useRef, useState } from "react";
import { toast } from "sonner";

import {
  useSaveAddressSetup,
  useSupportAddressDesk,
} from "../../hooks/use-support-address";
import { arriveAt } from "../../lib/address-arrival";
import { emptyDraft, otherPath, sameDraft } from "../../lib/address-draft";
import type { AddressDraft, OpenAddressDesk } from "../../lib/address-draft";
import { INBOX_SETTINGS, setupHref } from "../../lib/address-links";
import { addressSteps } from "../../lib/address-steps";
import { SettingsListState } from "../settings/SettingsListState";
import { AddressForm } from "./AddressForm";
import type { FormStart } from "./AddressForm";
import { AdministratorsOnly } from "./AdministratorsOnly";
import { NewInbox } from "./NewInbox";
import { NotHereYet } from "./NotHereYet";
import { SetupFrame } from "./SetupFrame";
import { UnfinishedSetups } from "./UnfinishedSetups";
import { WayChoice } from "./WayChoice";
import { useWarnBeforeUnload } from "../../../../app/(app)/settings/editor-parts";

import { runDetached } from "@/lib/detached";

const ASKED = {
  way: parseAsStringLiteral(supportAddressPath.options),
  inbox: parseAsString,
};

export const LATER = "Your setup is saved. Nothing is switched on yet.";

export const lostWords = (isLocked: boolean) =>
  isLocked
    ? "Your change may have been saved already. What you entered here will be lost."
    : "What you entered isn’t saved, and it will be lost.";

function FirstAddress({
  arrives,
  desk,
  inbox,
  onSwitch,
  way,
}: {
  arrives: boolean;
  desk: OpenAddressDesk;
  inbox: string | null;
  onSwitch: (way: SupportAddressPath) => void;
  way: SupportAddressPath;
}) {
  const router = useTenantRouter();
  const leaves = useRef(false);
  const [untouched] = useState(() => emptyDraft(inbox));
  const [draft, setDraft] = useState<AddressDraft>(untouched);
  const [isAdding, setIsAdding] = useState(false);
  const [startsAt, setStartsAt] = useState<FormStart>(null);

  const goOn = (setup: SupportAddressSetup) => {
    if (leaves.current) {
      toast.success(LATER);
      router.push(INBOX_SETTINGS);
    } else {
      arriveAt(setup.id);
      router.replace(setupHref(setup.id));
    }
  };

  const save = useSaveAddressSetup(goOn);
  const holdsWork = save.isLocked || !sameDraft(draft, untouched);
  useWarnBeforeUnload(holdsWork);

  const change = (next: Partial<AddressDraft>) =>
    setDraft((current) => ({ ...current, ...next }));

  const stopAdding = (at: FormStart) => {
    setStartsAt(at);
    setIsAdding(false);
  };

  return (
    <>
      <SetupFrame
        arrives={arrives}
        status="Not saved"
        step="address"
        steps={addressSteps(null)}
      >
        {isAdding ? (
          <NewInbox
            onAdded={({ id }) => {
              change({ inboxId: id });
              stopAdding("inbox");
            }}
            onBack={() => stopAdding("new-inbox")}
          />
        ) : (
          <AddressForm
            draft={draft}
            inboxes={desk.inboxes}
            onAddInbox={() => setIsAdding(true)}
            onChange={change}
            onSave={(input, thenLeaves) => {
              leaves.current = thenLeaves;
              save.run(input);
            }}
            onSwitch={() => onSwitch(otherPath(way))}
            path={way}
            command={save}
            saved={null}
            startsAt={startsAt}
          />
        )}
      </SetupFrame>
      <UnsavedChangesGuard
        when={holdsWork}
        description={lostWords(save.isLocked)}
        follow={(href) => router.push(href)}
      />
    </>
  );
}

function StartHere({ desk }: { desk: OpenAddressDesk }) {
  const [{ way, inbox }, write] = useQueryStates(ASKED, { history: "push" });
  const [hasChosen, setHasChosen] = useState(false);

  const go = (next: SupportAddressPath) => {
    setHasChosen(true);
    runDetached(write({ way: next }));
  };

  if (way !== null && desk.canStart) {
    return (
      <FirstAddress
        arrives={hasChosen}
        desk={desk}
        inbox={inbox}
        onSwitch={go}
        way={way}
      />
    );
  }

  return (
    <div className="flex flex-col gap-8">
      {desk.setups.length > 0 ? (
        <UnfinishedSetups setups={desk.setups} inboxes={desk.inboxes} />
      ) : null}
      {desk.canStart ? <WayChoice onChosen={go} /> : <NotHereYet />}
    </div>
  );
}

export function AddressStart() {
  const { data: desk, isError, isLoading, refetch } = useSupportAddressDesk();

  return (
    <SettingsListState
      noun="the email addresses"
      isLoading={isLoading}
      isError={isError}
      itemCount={desk ? 1 : 0}
      onRetry={refetch}
    >
      {desk?.allowed ? <StartHere desk={desk} /> : <AdministratorsOnly />}
    </SettingsListState>
  );
}
