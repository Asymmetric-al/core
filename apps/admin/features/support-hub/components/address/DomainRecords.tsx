"use client";

import { recordsIntro } from "../../lib/address-instructions";
import { storedDomainWords } from "../../lib/address-obstacles";
import { domainOf } from "../../lib/address-steps";
import type { OpenAddressDetails } from "../../lib/address-steps";
import { DnsRecords } from "./DnsRecords";
import { CheckDomain } from "./DomainCheck";
import { Task } from "./Task";

const ALL_FOUND =
  "Resend found all its records. Leave them in place for as long as you use this address.";

export function DomainRecords({
  details: { connection, records, setup },
  hasOtherTask,
}: {
  details: OpenAddressDetails;
  hasOtherTask: boolean;
}) {
  const domain = domainOf(setup.publicAddress ?? "");

  if (hasOtherTask) {
    return records.length === 0 ? null : (
      <Task title={`DNS records of ${domain}`}>
        <p className="text-sm leading-relaxed">{ALL_FOUND}</p>
        <DnsRecords records={records} />
      </Task>
    );
  }

  const state =
    connection.domains.find(({ name }) => name === domain)?.state ?? "pending";

  const isReady = state === "ready";

  return (
    <Task
      title={
        isReady ? `${domain} is ready` : `Add the DNS records for ${domain}`
      }
    >
      <p className="text-sm leading-relaxed">
        {isReady ? ALL_FOUND : recordsIntro(domain)}
      </p>
      <DnsRecords records={records} />
      <CheckDomain
        about={isReady ? undefined : storedDomainWords(state)}
        action="Check records"
        domain={domain}
      />
    </Task>
  );
}
