"use client";

import type { SensitiveReads as ReadsPage } from "@asym/api/admin/worker-clearance/contract";
import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { readSensitiveReads } from "./identity-access-api";

type Read = ReadsPage["reads"][number];

const ACTIONS: Record<Read["action"], string> = {
  view: "Opened",
  export: "Exported",
  print: "Printed",
};

const BASES: Record<Read["access_basis"], string> = {
  clearance: "through Security Clearance",
  requested: "through an approved request",
  break_glass: "through emergency access",
  care_access: "through Member Care access",
};

export function Moment({ at }: { at: string }) {
  return <time dateTime={at}>{new Date(at).toLocaleString()}</time>;
}

function ReadItem({ read, inGrant }: { read: Read; inGrant: boolean }) {
  return (
    <li className="flex flex-col gap-1 py-3">
      <p className="font-medium">
        <Moment at={read.read_at} />
        {inGrant
          ? null
          : ` · ${read.person_name ?? "Staff name not available"}`}
      </p>
      <p className="wrap-anywhere">{read.reason ?? "No reason recorded"}</p>
      <p className="text-muted-foreground">
        {ACTIONS[read.action]}
        {inGrant ? null : ` ${BASES[read.access_basis]}`}
      </p>
      {inGrant ? null : (
        <p className="wrap-anywhere text-muted-foreground">
          Worker reference: {read.party_id}
        </p>
      )}
    </li>
  );
}

async function loadPage(grantId: string | null, after: Read | null) {
  try {
    return await readSensitiveReads(grantId, after);
  } catch {
    return null;
  }
}

export function SensitiveReads({ grantId }: { grantId: string | null }) {
  const [page, setPage] = useState<ReadsPage | null>(null);
  const [pending, setPending] = useState(true);
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  const last = page?.reads.at(-1) ?? null;

  function show(next: ReadsPage | null) {
    busy.current = false;
    setPending(false);

    if (next === null) {
      setFailed(true);

      return;
    }

    setPage((known) => ({
      has_more: next.has_more,
      reads: [...(known?.reads ?? []), ...next.reads],
    }));
  }

  async function load() {
    if (busy.current) {
      return;
    }

    busy.current = true;
    await loadPage(grantId, last).then((answer) => show(answer));
  }

  function readAgain() {
    setPending(true);
    setFailed(false);
    load().catch(globalThis.reportError);
  }

  const begin = useEffectEvent(() => {
    load().catch(globalThis.reportError);
  });

  useEffect(() => begin(), []);

  return (
    <div className="flex flex-col gap-3">
      <p role="status" className="empty:hidden">
        {pending ? "Loading reads…" : null}
      </p>
      {page !== null && page.reads.length > 0 ? (
        <ul aria-label="Reads" className="divide-y rounded-lg border px-4">
          {page.reads.map((read) => (
            <ReadItem key={read.id} read={read} inGrant={grantId !== null} />
          ))}
        </ul>
      ) : null}
      {page?.reads.length === 0 ? <p>No reads recorded.</p> : null}
      {failed ? (
        <p role="alert" className="text-destructive">
          {page
            ? "Couldn’t load older reads. The list above isn’t complete."
            : "Couldn’t load the reads. Try again."}
        </p>
      ) : null}
      {page === null && failed ? (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          onClick={readAgain}
        >
          Load reads again
        </Button>
      ) : null}
      {page?.has_more && last ? (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={pending}
          onClick={readAgain}
        >
          Show older reads
        </Button>
      ) : null}
    </div>
  );
}
