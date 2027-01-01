"use client";

import { CopyField } from "@asym/ui/components/primitives/copy-field";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { useId } from "react";

import { NO_RECORDS } from "../../lib/address-instructions";
import type { OpenAddressDetails } from "../../lib/address-steps";

type DnsRecord = OpenAddressDetails["records"][number];

const FOUND = new Map([
  ["verified", "Found"],
  ["failed", "Not found"],
  ["temporary_failure", "Not found"],
  ["not_started", "Not checked yet"],
]);

const statusWords = (status: string) => FOUND.get(status) ?? "Not found yet";

function RecordFields({
  record: { name, priority, status, type, value },
}: {
  record: DnsRecord;
}) {
  const id = useId();

  return (
    <div
      role="group"
      aria-labelledby={id}
      className="flex w-full min-w-0 flex-col gap-2 rounded-md border p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p id={id} className="text-sm font-semibold">
          {`${type} record`}
        </p>
        <Badge variant={status === "verified" ? "success" : "outline"}>
          {statusWords(status)}
        </Badge>
      </div>
      <CopyField label="Name" value={name} />
      <CopyField label="Value" value={value} />
      {priority === null ? null : (
        <CopyField label="Priority" value={String(priority)} />
      )}
    </div>
  );
}

export function DnsRecords({ records }: { records: readonly DnsRecord[] }) {
  return records.length === 0 ? (
    <p className="text-sm leading-relaxed">{NO_RECORDS}</p>
  ) : (
    records.map((record) => (
      <RecordFields
        key={`${record.type} ${record.name} ${record.value}`}
        record={record}
      />
    ))
  );
}
