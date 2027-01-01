"use client";

import { IDENTITY_TEXT_LIMIT } from "@asym/api/admin/worker-clearance/contract";
import type { IdentityAccess } from "@asym/api/admin/worker-clearance/contract";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Button } from "@asym/ui/components/shadcn/button";
import { Label } from "@asym/ui/components/shadcn/label";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { formatDistanceToNowStrict } from "date-fns";
import { useId, useState } from "react";

import {
  decideAccess,
  endAccess,
  reviewEmergency,
} from "./identity-access-api";
import { Moment, SensitiveReads } from "./sensitive-reads";
import { workersHref } from "./worker-view";

type Queue = NonNullable<IdentityAccess["queue"]>;

type Entry = Queue["requests"][number];

export type AccessActions = {
  pending: boolean;
  change: (send: () => Promise<void>, notice: string) => void;
};

type EntryProps = AccessActions & { entry: Entry; describedBy: string };

export const ACCESS_SECTIONS = ["requests", "live", "reviews"] as const;

type Section = (typeof ACCESS_SECTIONS)[number];

const TITLES: Record<Section, string> = {
  requests: "Access requests",
  live: "Active grants",
  reviews: "Emergency reviews",
};

const EMPTY: Record<Section, string> = {
  requests: "No requests are waiting.",
  live: "Nobody holds access through a grant.",
  reviews: "No emergency access is waiting for review.",
};

function WorkerLine({ entry }: { entry: Entry }) {
  const { assignment_id: assignmentId, worker_label: label } = entry;

  if (assignmentId === null) {
    return (
      <p className="wrap-anywhere">
        {label === null
          ? `This worker’s name isn’t available here. Worker reference: ${entry.party_id}.`
          : `${label}.`}{" "}
        There is no worker record to open.
      </p>
    );
  }

  return (
    <p>
      <Link
        href={workersHref("all", assignmentId)}
        className="rounded-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
      >
        {label ?? "Open worker record"}
      </Link>
      {label === null ? " · This worker’s name isn’t available here." : null}
    </p>
  );
}

function RequestActions({
  entry,
  pending,
  change,
  describedBy,
  canWithdraw,
}: EntryProps & { canWithdraw: boolean }) {
  const id = useId();
  const days = entry.requested_days;
  const named = entry.person_name !== null;

  const duration =
    days === null
      ? "until revoked"
      : `for ${days} ${days === 1 ? "day" : "days"}`;

  if (entry.own) {
    return (
      <>
        <p>Someone else must review your access.</p>
        {canWithdraw ? (
          <Button
            type="button"
            variant="outline"
            className="self-start"
            aria-describedby={describedBy}
            disabled={pending}
            onClick={() =>
              change(() => endAccess(entry.id), "Request withdrawn.")
            }
          >
            Withdraw request
          </Button>
        ) : null}
      </>
    );
  }

  return (
    <>
      {named ? null : (
        <p id={id}>
          You can’t approve this while the name is missing, because you couldn’t
          tell who gets access. You can decline it.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          aria-describedby={named ? describedBy : `${describedBy} ${id}`}
          disabled={pending || !named}
          onClick={() =>
            change(
              () => decideAccess(entry.id, { allow: true, days }),
              "Request approved.",
            )
          }
        >
          Approve {duration}
        </Button>
        <Button
          type="button"
          variant="outline"
          aria-describedby={describedBy}
          disabled={pending}
          onClick={() =>
            change(
              () => decideAccess(entry.id, { allow: false }),
              "Request declined.",
            )
          }
        >
          Decline
        </Button>
      </div>
    </>
  );
}

function GrantActions({ entry, pending, change, describedBy }: EntryProps) {
  const since = entry.granted_at ?? entry.requested_at;

  return (
    <>
      <p>
        {`Granted ${new Date(since).toLocaleString()} (${formatDistanceToNowStrict(new Date(since), { addSuffix: true })})`}
      </p>
      <p>
        {entry.expires_at
          ? `Ends ${new Date(entry.expires_at).toLocaleString()}`
          : "Until revoked"}{" "}
        · Reads: {entry.reads}
      </p>
      <Button
        type="button"
        variant="outline"
        className="self-start"
        aria-describedby={describedBy}
        disabled={pending}
        onClick={() => change(() => endAccess(entry.id), "Access ended.")}
      >
        End access
      </Button>
    </>
  );
}

function EmergencyReads({
  entry,
  describedBy,
}: {
  entry: Entry;
  describedBy: string;
}) {
  const [open, setOpen] = useState(false);

  if (entry.reads === 0) {
    return <p>No reads during this emergency access.</p>;
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="self-start"
        aria-expanded={open}
        aria-describedby={describedBy}
        onClick={() => setOpen((shown) => !shown)}
      >
        {open ? "Hide" : "Show"} {entry.reads}{" "}
        {entry.reads === 1 ? "read" : "reads"}
      </Button>
      {open ? <SensitiveReads key={entry.reads} grantId={entry.id} /> : null}
    </>
  );
}

function EmergencyReview({ entry, pending, change, describedBy }: EntryProps) {
  const id = useId();
  const [note, setNote] = useState("");

  return (
    <>
      <p>
        Started <Moment at={entry.granted_at ?? entry.requested_at} />
      </p>
      <EmergencyReads entry={entry} describedBy={describedBy} />
      {entry.live ? (
        <>
          <p>
            This access is still in use. The review opens when this access ends,
            so that no read is missed.
            {entry.expires_at
              ? ` It ends by itself ${new Date(entry.expires_at).toLocaleString()}.`
              : null}
          </p>
          <Button
            type="button"
            variant="outline"
            className="self-start"
            aria-describedby={describedBy}
            disabled={pending}
            onClick={() =>
              change(() => endAccess(entry.id), "Emergency access ended.")
            }
          >
            End emergency access
          </Button>
        </>
      ) : null}
      {entry.own ? <p>Someone else must review your access.</p> : null}
      {entry.live || entry.own ? null : (
        <>
          <Label htmlFor={id}>Review note</Label>
          <Textarea
            id={id}
            value={note}
            aria-describedby={describedBy}
            onChange={(event) => setNote(event.target.value)}
            disabled={pending}
            maxLength={IDENTITY_TEXT_LIMIT}
          />
          <Button
            type="button"
            aria-describedby={describedBy}
            disabled={pending || !note.trim()}
            className="self-start"
            onClick={() =>
              change(() => reviewEmergency(entry.id, note), "Review recorded.")
            }
          >
            Record review
          </Button>
        </>
      )}
    </>
  );
}

function AccessEntry({
  entry,
  section,
  namesWorkers,
  pending,
  change,
}: AccessActions & {
  entry: Entry;
  section: Section;
  namesWorkers: boolean;
}) {
  const id = useId();
  const shared = { entry, pending, change, describedBy: id };

  return (
    <li className="flex flex-col gap-2 py-3">
      <div id={id} className="flex flex-col gap-1">
        <p className="font-medium">
          {entry.person_name ?? "Staff name not available"} ·{" "}
          <Moment at={entry.requested_at} />
        </p>
        {namesWorkers ? <WorkerLine entry={entry} /> : null}
      </div>
      {entry.person_name === null ? (
        <p className="text-muted-foreground">
          This person may have left, or their name may be protected.
        </p>
      ) : null}
      <p className="wrap-anywhere">{entry.reason}</p>
      {section === "requests" ? (
        <RequestActions {...shared} canWithdraw={namesWorkers} />
      ) : null}
      {section === "live" ? <GrantActions {...shared} /> : null}
      {section === "reviews" ? <EmergencyReview {...shared} /> : null}
    </li>
  );
}

export function AccessQueueSection({
  section,
  entries,
  total,
  namesWorkers = false,
  ...actions
}: AccessActions & {
  section: Section;
  entries: Entry[];
  total: number;
  namesWorkers?: boolean;
}) {
  const id = useId();

  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="font-medium">
        {TITLES[section]} ({total})
      </h3>
      {total > entries.length ? (
        <p>
          Showing the oldest {entries.length} of {total}. The rest appear as
          these are dealt with.
        </p>
      ) : null}
      {entries.length > 0 ? (
        <ul className="divide-y">
          {entries.map((entry) => (
            <AccessEntry
              key={entry.id}
              entry={entry}
              section={section}
              namesWorkers={namesWorkers}
              {...actions}
            />
          ))}
        </ul>
      ) : null}
      {total === 0 ? (
        <p className="text-muted-foreground">{EMPTY[section]}</p>
      ) : null}
    </section>
  );
}
