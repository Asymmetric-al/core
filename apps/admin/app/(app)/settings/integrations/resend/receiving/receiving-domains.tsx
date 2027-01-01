import type { ReceivingStatus } from "@asym/api/email/receiving/answers";
import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Input } from "@asym/ui/components/shadcn/input";
import { useEffect, useRef, useId, useState } from "react";

import { CopyableCode } from "../../../copyable-code";

import { ReceivingLink, ReceivingProblem } from "./receiving-parts";
import {
  domainWords,
  needsRecords,
  webhookUnconfirmed,
} from "./receiving-words";
import type { ReceivingAct, ReceivingDomain } from "./receiving-words";
import type { Receiving } from "./use-receiving";

const isCheckOf = (name: string) => (act: ReceivingAct) =>
  act.kind === "check_domain" && act.domain === name;

function DomainRecords({ name, records }: ReceivingDomain) {
  return (
    <ul aria-label={`DNS records for ${name}`} className="space-y-3">
      {records.map((record) => (
        <li key={`${record.type} ${record.name} ${record.value}`}>
          <p className="mb-2 text-sm">
            {record.type} record
            {record.priority === null ? "" : `, priority ${record.priority}`}
          </p>
          <div className="space-y-2">
            <CopyableCode label="Name" value={record.name} />
            <CopyableCode label="Value" value={record.value} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function DomainRow({
  domain,
  status,
  receiving,
  onMove,
}: {
  domain: ReceivingDomain;
  status: ReceivingStatus;
  receiving: Receiving;
  onMove: (name: string) => void;
}) {
  const { name, state, isOnSharedPath } = domain;
  const isReady = status.state === "ready" && !webhookUnconfirmed(status);
  const words = domainWords(domain, status);
  const isMine = isCheckOf(name);

  return (
    <li className="space-y-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium break-all">{name}</span>
        <Badge variant={words.variant}>{words.label}</Badge>
      </div>
      <p className="text-sm text-muted-foreground">{words.text}</p>
      {isReady && needsRecords(domain) ? <DomainRecords {...domain} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          focusableWhenDisabled
          disabled={receiving.isBusy}
          onClick={() => receiving.run({ kind: "check_domain", domain: name })}
        >
          {receiving.isActing(isMine) ? "Checking…" : "Check"}{" "}
          <span className="sr-only">{name}</span>
        </Button>
        {isReady && state === "not_moved" && isOnSharedPath ? (
          <Button
            variant="outline"
            size="sm"
            disabled={receiving.isBusy}
            onClick={() => onMove(name)}
          >
            Move <span className="sr-only">{name}</span>
          </Button>
        ) : null}
      </div>
      <ReceivingProblem text={receiving.problemOf(isMine)} />
    </li>
  );
}

function OtherDomain({
  receiving,
  names,
}: {
  receiving: Receiving;
  names: ReadonlySet<string>;
}) {
  const [name, setName] = useState("");

  const isMine = (act: ReceivingAct) =>
    act.kind === "check_domain" && !names.has(act.domain);

  return (
    <form
      method="post"
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();

        if (!receiving.isBusy) {
          receiving.run(
            { kind: "check_domain", domain: name.trim() },
            (end) => {
              if (end === "done") {
                setName("");
              }
            },
          );
        }
      }}
    >
      <LabeledField
        label="Another domain"
        description="Some domains couldn’t be checked in this list. Enter a domain to check it separately."
        error={receiving.problemOf(isMine) ?? undefined}
      >
        <Input
          required
          value={name}
          autoComplete="off"
          spellCheck={false}
          placeholder="support.example.org"
          onChange={(event) => setName(event.target.value)}
        />
      </LabeledField>
      <Button
        type="submit"
        variant="outline"
        size="sm"
        disabled={receiving.isBusy}
      >
        {receiving.isActing(isMine) ? "Checking…" : "Check domain"}
      </Button>
    </form>
  );
}

function DomainList({
  status,
  domains,
  receiving,
  onMove,
}: {
  status: ReceivingStatus;
  domains: NonNullable<ReceivingStatus["domains"]>;
  receiving: Receiving;
  onMove: (name: string) => void;
}) {
  const headingId = useId();
  const { state } = status;
  const { items, isComplete } = domains;

  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <h3 id={headingId} className="font-medium">
        Domains
      </h3>
      <p className="text-sm text-muted-foreground">
        Receiving is turned on per domain under{" "}
        <ReceivingLink href="https://resend.com/domains">
          Resend domains
        </ReceivingLink>
        .
      </p>
      {state !== "ready" && items.some(needsRecords) ? (
        <p className="text-sm">
          {state === "paused"
            ? "Resume receiving before you add DNS records, so that no mail is missed."
            : "Finish the steps above before you add DNS records, so that no mail is missed."}
        </p>
      ) : null}
      <ul className="space-y-3">
        {items.map((domain) => (
          <DomainRow
            key={domain.name}
            domain={domain}
            status={status}
            receiving={receiving}
            onMove={onMove}
          />
        ))}
      </ul>
      {isComplete ? null : (
        <OtherDomain
          receiving={receiving}
          names={new Set(items.map(({ name }) => name))}
        />
      )}
    </section>
  );
}

export function ReceivingDomains({
  status,
  receiving,
  onMove,
}: {
  status: ReceivingStatus;
  receiving: Receiving;
  onMove: (name: string) => void;
}) {
  const { domains } = status;
  const { domainProblem } = receiving;
  const result = useRef<HTMLDivElement>(null);

  const missing =
    domainProblem &&
    domains?.isComplete &&
    !domains.items.some(({ name }) => name === domainProblem.name);

  useEffect(() => {
    if (missing && document.activeElement === document.body) {
      result.current?.focus();
    }
  }, [missing]);

  return (
    <>
      <ReceivingProblem
        ref={result}
        text={
          missing ? `${domainProblem.name} — ${domainProblem.problem}` : null
        }
      />
      {domains && (domains.items.length > 0 || !domains.isComplete) ? (
        <DomainList
          status={status}
          domains={domains}
          receiving={receiving}
          onMove={onMove}
        />
      ) : null}
    </>
  );
}
