"use client";

import { CopyField } from "@asym/ui/components/primitives/copy-field";

import { storedDomainWords } from "../../lib/address-obstacles";
import { domainOf } from "../../lib/address-steps";
import type { OpenAddressDetails } from "../../lib/address-steps";
import { SettingsPanel } from "../settings/SettingsPanel";
import { Disclosure } from "./Disclosure";
import { DnsRecords } from "./DnsRecords";
import { CheckDomain } from "./DomainCheck";
import { ForwardingSteps } from "./ForwardingSteps";

import { Moment } from "@/app/(app)/settings/editor-parts";

function Forwarded({
  receivingAddress,
  setup,
}: {
  receivingAddress: string;
  setup: OpenAddressDetails["setup"];
}) {
  return (
    <>
      <p>{`New mail to ${setup.publicAddress ?? ""} is forwarded to Asym, to this address:`}</p>
      <CopyField label="Forwarding address" value={receivingAddress} />
      <p>
        Leave this forwarding on in your mail service. Without it, no new mail
        comes in.
      </p>
      <Disclosure title="How the forwarding is set up">
        <ForwardingSteps setup={setup} />
      </Disclosure>
    </>
  );
}

function Direct({
  details: { records, setup },
  domain,
}: {
  details: OpenAddressDetails;
  domain: string;
}) {
  return (
    <>
      <p>{`New mail to ${setup.publicAddress ?? ""} comes to Asym directly, by the DNS records of ${domain}.`}</p>
      <p>Leave these records in place. Without them, no new mail comes in.</p>
      {setup.path === "new" ? (
        <Disclosure title={`DNS records of ${domain}`}>
          <DnsRecords records={records} />
        </Disclosure>
      ) : null}
    </>
  );
}

function LastCheck({
  connection,
  domain,
}: {
  connection: OpenAddressDetails["connection"];
  domain: string;
}) {
  const known = connection.domains.find(({ name }) => name === domain);

  return known ? (
    <CheckDomain
      about={`${domain}: ${storedDomainWords(known.state)}`}
      domain={domain}
    >
      {known.checkedAt === null ? null : (
        <p className="text-muted-foreground">
          Last checked <Moment at={known.checkedAt} />
        </p>
      )}
    </CheckDomain>
  ) : null;
}

export function MailWay({
  details,
  isStopped,
}: {
  details: OpenAddressDetails;
  isStopped: boolean;
}) {
  const { connection, setup } = details;
  const { publicAddress, receivingAddress } = setup;

  if (receivingAddress === null) {
    return null;
  }

  const domain = domainOf(receivingAddress);

  return (
    <SettingsPanel title="How new mail gets here">
      <div className="flex min-w-0 flex-col gap-4 text-sm leading-relaxed">
        {receivingAddress === publicAddress ? (
          <Direct details={details} domain={domain} />
        ) : (
          <Forwarded receivingAddress={receivingAddress} setup={setup} />
        )}
        {isStopped ? null : (
          <LastCheck connection={connection} domain={domain} />
        )}
      </div>
    </SettingsPanel>
  );
}
