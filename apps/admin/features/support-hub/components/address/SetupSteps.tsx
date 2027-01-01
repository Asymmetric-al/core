"use client";

import {
  TenantLink as Link,
  useTenantRouter,
} from "@asym/auth/tenant-navigation";
import { UnsavedChangesGuard } from "@asym/ui/components/primitives/unsaved-changes-guard";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import { parseAsStringLiteral, useQueryStates } from "nuqs";
import { useRef, useState } from "react";
import { toast } from "sonner";

import {
  useActivateAddress,
  useSaveAddressSetup,
} from "../../hooks/use-support-address";
import { choicesOf, sameChoices } from "../../lib/address-draft";
import type { OpenAddressDesk } from "../../lib/address-draft";
import { INBOX_SETTINGS } from "../../lib/address-links";
import {
  ADDRESS_STEPS,
  addressSteps,
  setupStatus,
  shownStep,
  whileUnsaved,
} from "../../lib/address-steps";
import type {
  AddressStep as Step,
  OpenAddressDetails,
} from "../../lib/address-steps";
import { ActivationNotice } from "./ActivationNotice";
import { AdministratorHandoff } from "./AdministratorHandoff";
import { LATER, lostWords } from "./AddressStart";
import { AddressStep } from "./AddressStep";
import type { EditedSetup } from "./AddressStep";
import { CancelSetup } from "./CancelSetup";
import { ConnectionStep } from "./ConnectionStep";
import { NotHereYet } from "./NotHereYet";
import { ReviewStep } from "./ReviewStep";
import { SetupFrame } from "./SetupFrame";
import { ChangedBy } from "./UnfinishedSetups";
import { VerifyStep } from "./VerifyStep";
import { WaitingMail } from "./WaitingMail";
import { useWarnBeforeUnload } from "../../../../app/(app)/settings/editor-parts";

import { runDetached } from "@/lib/detached";

const ASKED = { step: parseAsStringLiteral(ADDRESS_STEPS) };

export function SetupSteps({
  arrives,
  desk,
  details,
}: {
  arrives: boolean;
  desk: OpenAddressDesk;
  details: OpenAddressDetails;
}) {
  const { route, setup } = details;
  const router = useTenantRouter();
  const [{ step: asked }, write] = useQueryStates(ASKED, { history: "push" });
  const leaves = useRef(false);
  const [edited, setEdited] = useState<EditedSetup | null>(null);

  const activate = useActivateAddress(setup.id);

  const go = (step: Step) => {
    activate.forget();
    runDetached(write({ step }));
  };

  const goOn = () => {
    if (leaves.current) {
      toast.success(LATER);
      router.push(INBOX_SETTINGS);
    } else {
      go("connection");
    }
  };

  const save = useSaveAddressSetup(() => {
    setEdited(null);
    goOn();
  });

  const isUnsaved =
    save.isLocked ||
    (edited !== null && !sameChoices(edited, choicesOf(setup)));

  useWarnBeforeUnload(isUnsaved);

  const steps = isUnsaved ? whileUnsaved() : addressSteps(details);
  const [opened] = useState(() => shownStep(asked, steps));
  const step = shownStep(asked ?? opened, steps);
  const inbox = desk.inboxes.find(({ id }) => id === setup.inboxId);

  return (
    <div className="flex flex-col gap-4">
      {desk.canStart ? null : <NotHereYet />}
      <SetupFrame
        about={
          <>
            {inbox ? <span>{`${inbox.name} inbox`}</span> : null}
            {setup.publicAddress === null ? null : (
              <span className="font-medium">{setup.publicAddress}</span>
            )}
            <span className="text-muted-foreground">
              <ChangedBy setup={setup} />
            </span>
          </>
        }
        arrives={arrives}
        onStep={(key) => {
          const next = ADDRESS_STEPS.find((known) => known === key);

          if (next) {
            go(next);
          }
        }}
        status={isUnsaved ? "Not saved" : setupStatus(setup, route)}
        step={step}
        steps={steps}
      >
        {step === "review" || activate.isUnconfirmed ? null : (
          <ActivationNotice command={activate} />
        )}
        {step === "address" ? (
          <AddressStep
            command={save}
            desk={desk}
            details={details}
            edited={edited}
            onEdit={setEdited}
            onSave={(input, thenLeaves) => {
              leaves.current = thenLeaves;

              if (isUnsaved) {
                save.run(input);
              } else {
                goOn();
              }
            }}
          />
        ) : null}
        {step === "connection" ? (
          <ConnectionStep
            canGoOn={steps.some(
              ({ key, state }) => key === "verify" && state !== "unavailable",
            )}
            desk={desk}
            details={details}
            onStep={go}
          />
        ) : null}
        {step === "verify" ? (
          <VerifyStep details={details} live={null} onStep={go} />
        ) : null}
        {step === "review" ? (
          <ReviewStep
            activate={activate}
            desk={desk}
            details={details}
            onStep={go}
          />
        ) : null}
        {setup.receivingAddress === null || step === "review" ? null : (
          <WaitingMail setupId={setup.id} />
        )}
        {setup.publicAddress === null || isUnsaved ? null : (
          <AdministratorHandoff details={details} />
        )}
        <div className="flex flex-wrap items-start gap-2 border-t pt-5">
          {step === "address" ? null : (
            <ButtonLink
              variant="outline"
              onClick={() => {
                toast.success(LATER);
              }}
              render={<Link href={INBOX_SETTINGS} />}
            >
              Save and leave
            </ButtonLink>
          )}
          <CancelSetup setup={setup} />
        </div>
      </SetupFrame>
      <UnsavedChangesGuard
        when={isUnsaved}
        description={lostWords(save.isLocked)}
        follow={(href) => router.push(href)}
      />
    </div>
  );
}
