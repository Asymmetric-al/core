"use client";

import type { SupportAddressObstacle } from "@asym/api/admin/support-hub/address-setup-answers";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";

import type { OpenAddressDesk } from "../../lib/address-draft";
import {
  EMAIL_DELIVERY,
  INBOX_SETTINGS,
  setupHref,
} from "../../lib/address-links";
import {
  impactWords,
  obstacleDomain,
  obstacleWords,
  storedDomainWords,
} from "../../lib/address-obstacles";
import type { AddressStep, OpenAddressDetails } from "../../lib/address-steps";
import { CheckDomain, CheckNamedDomain } from "./DomainCheck";
import { MailboxCheck } from "./MailboxCheck";
import { Task } from "./Task";

function LinkOut({ href, children }: { href: string; children: string }) {
  return (
    <ButtonLink
      variant="outline"
      size="multiline"
      render={<Link href={href} />}
    >
      {children}
    </ButtonLink>
  );
}

function Where({
  desk,
  obstacle,
}: {
  desk: OpenAddressDesk;
  obstacle: SupportAddressObstacle;
}) {
  if ("setupId" in obstacle) {
    return (
      <LinkOut href={setupHref(obstacle.setupId)}>Open that setup</LinkOut>
    );
  }

  const inbox =
    "inboxId" in obstacle
      ? desk.inboxes.find(({ id }) => id === obstacle.inboxId)
      : undefined;

  return inbox ? (
    <LinkOut
      href={
        inbox.activeSetupId
          ? setupHref(inbox.activeSetupId, "settings")
          : INBOX_SETTINGS
      }
    >
      {`Open the ${inbox.name} inbox`}
    </LinkOut>
  ) : null;
}

function Domains({
  details: { connection, setup },
  obstacle,
}: {
  details: OpenAddressDetails;
  obstacle: SupportAddressObstacle;
}) {
  const domain = obstacleDomain(obstacle, setup);

  if (domain !== null) {
    const known = connection.domains.find(({ name }) => name === domain);

    return (
      <CheckDomain
        about={
          known && known.state !== "unknown"
            ? storedDomainWords(known.state)
            : undefined
        }
        domain={domain}
      />
    );
  }

  return (
    <>
      {connection.domains.map(({ name, state }) => (
        <CheckDomain
          key={name}
          about={`${name}: ${storedDomainWords(state)}`}
          domain={name}
        />
      ))}
      <CheckNamedDomain />
    </>
  );
}

export function ObstacleTask({
  desk,
  details,
  obstacle,
  onStep,
}: {
  desk: OpenAddressDesk;
  details: OpenAddressDetails;
  obstacle: SupportAddressObstacle;
  onStep: (step: AddressStep) => void;
}) {
  const { mailbox, setup } = details;
  const { next, text, title } = obstacleWords(obstacle, setup);

  const usedBy =
    obstacle.outcome === "address_in_use"
      ? desk.inboxes.find(({ id }) => id === obstacle.inboxId)
      : undefined;

  return (
    <Task title={usedBy ? `The ${usedBy.name} inbox uses this address` : title}>
      <p className="text-sm leading-relaxed">{text}</p>
      {setup.stage === "active" ? (
        <p className="text-sm leading-relaxed">{impactWords(obstacle)}</p>
      ) : null}
      {next === "where" ? <Where desk={desk} obstacle={obstacle} /> : null}
      {next === "delivery" ? (
        <LinkOut href={EMAIL_DELIVERY}>Open Email delivery</LinkOut>
      ) : null}
      {next === "domain" ? (
        <Domains details={details} obstacle={obstacle} />
      ) : null}
      {next === "mailbox" && setup.publicAddress !== null ? (
        <MailboxCheck
          mailbox={setup.publicAddress}
          proof={mailbox}
          setupId={setup.id}
        />
      ) : null}
      {next === "address" ? (
        <Button
          type="button"
          variant="outline"
          onClick={() => onStep("address")}
        >
          Change the address step
        </Button>
      ) : null}
      {next === "verify" ? (
        <Button
          type="button"
          variant="outline"
          onClick={() => onStep("verify")}
        >
          Go to the test
        </Button>
      ) : null}
      {next === "cover" ? (
        <LinkOut href={INBOX_SETTINGS}>Choose who covers it</LinkOut>
      ) : null}
    </Task>
  );
}
