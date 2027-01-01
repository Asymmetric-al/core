"use client";

import type { SupportAddressSetup } from "@asym/api/admin/support-hub/address-setup-answers";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import { focusOn, useFocusHandoff } from "@asym/ui/hooks";
import { useRef } from "react";
import type { ReactNode } from "react";

import { useSpokenChange } from "../../hooks/use-spoken-change";
import { useSupportAddressReview } from "../../hooks/use-support-address";
import { calledInbox } from "../../lib/address-draft";
import type { OpenAddressDesk } from "../../lib/address-draft";
import { inboxHref, setupHref } from "../../lib/address-links";
import { obstacleWords, stopsMail } from "../../lib/address-obstacles";
import type { OpenReview } from "../../lib/address-review";
import type { AddressStep } from "../../lib/address-steps";
import { NO_NAME } from "../settings/inbox/PeopleChoice";
import { SettingsListState } from "../settings/SettingsListState";
import { SettingsPanel } from "../settings/SettingsPanel";
import { AddressFacts } from "./AddressFacts";
import { AdministratorsOnly } from "./AdministratorsOnly";
import { LiveTest } from "./LiveTest";
import { MailWay } from "./MailWay";
import { ObstacleTask } from "./ObstacleTask";
import { OlderMail } from "./OlderMail";
import { OpenSetup } from "./OpenSetup";
import type { OpenedSetup } from "./OpenSetup";
import { StatusLine } from "./StatusLine";

import { Moment } from "@/app/(app)/settings/editor-parts";
import { runDetached } from "@/lib/detached";

const FINE = "Asym knows of no problem with this address right now.";

interface Reviewed extends OpenedSetup {
  readonly onStep: (step: AddressStep) => void;
  readonly review: OpenReview;
}

function NotLive({
  setup: { id, publicAddress, stage },
}: {
  setup: SupportAddressSetup;
}) {
  const isCanceled = stage === "canceled";

  return (
    <SettingsPanel
      title={
        isCanceled ? "This setup was canceled" : "This address isn’t live yet"
      }
      description={publicAddress ?? undefined}
    >
      <ButtonLink
        variant="outline"
        className="self-start"
        render={<Link href={setupHref(id)} />}
      >
        {isCanceled ? "See the setup" : "Go on with the setup"}
      </ButtonLink>
    </SettingsPanel>
  );
}

function AddressState({ desk, details, onStep, review }: Reviewed) {
  const problem = review.unmet.at(0);
  const place = useRef<HTMLDivElement>(null);

  const toState = useFocusHandoff((from) =>
    focusOn(from.querySelector<HTMLElement>("[tabindex='-1']")),
  );

  useSpokenChange(
    problem ? obstacleWords(problem, details.setup).title : FINE,
    place,
  );

  return (
    <div ref={place}>
      <div key={problem?.outcome ?? "fine"} ref={toState}>
        {problem ? (
          <ObstacleTask
            desk={desk}
            details={details}
            obstacle={problem}
            onStep={onStep}
          />
        ) : (
          <StatusLine>{FINE}</StatusLine>
        )}
      </div>
    </div>
  );
}

function Since({
  setup: { activatedAt, activatedBy },
}: {
  setup: SupportAddressSetup;
}) {
  return activatedAt === null ? null : (
    <p>
      Live since <Moment at={activatedAt} />
      {`. Activated by ${activatedBy?.name ?? NO_NAME}.`}
    </p>
  );
}

function AddressPanel({
  children,
  desk,
  review: { setup },
  review,
}: {
  children: ReactNode;
  desk: OpenAddressDesk;
  review: OpenReview;
}) {
  const { inboxId, publicAddress } = setup;
  const here = calledInbox(desk.inboxes, inboxId, "the chosen inbox");

  return (
    <SettingsPanel
      title={publicAddress ?? ""}
      description={`New mail to this address comes to ${here}.`}
      actions={
        inboxId === null ? undefined : (
          <ButtonLink
            variant="outline"
            size="sm"
            render={<Link href={inboxHref(inboxId)} />}
          >
            Open inbox
          </ButtonLink>
        )
      }
    >
      <Badge variant="success">Active</Badge>
      {children}
      <AddressFacts inboxes={desk.inboxes} review={review} />
      <div className="flex flex-col gap-1 text-sm leading-relaxed text-muted-foreground">
        <Since setup={setup} />
        <p>
          Changing this address, pausing it or taking it out of use isn’t
          possible here yet.
        </p>
      </div>
    </SettingsPanel>
  );
}

function LiveSettings({ desk, details }: OpenedSetup) {
  const review = useSupportAddressReview(details.setup.id);
  const address = useRef<HTMLDivElement>(null);
  const tests = useRef<HTMLDivElement>(null);

  const toAddress = useFocusHandoff(() =>
    focusOn(address.current?.querySelector("h2")),
  );

  if (review.data?.allowed === false) {
    return <AdministratorsOnly />;
  }

  const goTo = (step: AddressStep) => {
    if (step === "verify") {
      focusOn(tests.current?.querySelector("h2"));
    } else {
      focusOn(address.current?.querySelector("h2"));
      runDetached(review.refetch());
    }
  };

  return (
    <SettingsListState
      noun="the email settings"
      isLoading={review.isLoading}
      isError={review.isError}
      itemCount={review.data === undefined ? 0 : 1}
      onRetry={review.refetch}
    >
      {review.data?.allowed ? (
        <div className="flex min-w-0 flex-col gap-4">
          <div ref={address}>
            <AddressPanel desk={desk} review={review.data}>
              <div key={review.isError ? "unread" : "read"} ref={toAddress}>
                <SettingsListState
                  noun="how this address stands"
                  isLoading={false}
                  isError={review.isError}
                  itemCount={review.isError ? 0 : 1}
                  onRetry={review.refetch}
                >
                  <AddressState
                    desk={desk}
                    details={details}
                    onStep={goTo}
                    review={review.data}
                  />
                </SettingsListState>
              </div>
            </AddressPanel>
          </div>
          <MailWay
            details={details}
            isStopped={review.data.unmet.some(stopsMail)}
          />
          <OlderMail
            inbox={calledInbox(
              desk.inboxes,
              review.data.setup.inboxId,
              "the chosen inbox",
            )}
            isUnread={review.isError}
            onRetry={review.refetch}
            review={review.data}
          />
          <LiveTest
            details={details}
            isUnread={review.isError}
            onRetry={review.refetch}
            onStep={goTo}
            place={tests}
            review={review.data}
          />
        </div>
      ) : null}
    </SettingsListState>
  );
}

export function EmailSettings({ setupId }: { setupId: string }) {
  return (
    <OpenSetup noun="the email settings" setupId={setupId}>
      {({ desk, details }) =>
        details.setup.stage === "active" ? (
          <LiveSettings key={setupId} desk={desk} details={details} />
        ) : (
          <NotLive setup={details.setup} />
        )
      }
    </OpenSetup>
  );
}
