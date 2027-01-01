"use client";

import {
  IDENTITY_ACCESS_DAYS_LIMIT,
  IDENTITY_TEXT_LIMIT,
  emergencyBodySchema,
} from "@asym/api/admin/worker-clearance/contract";
import type { IdentityAccess } from "@asym/api/admin/worker-clearance/contract";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useId, useRef, useState } from "react";
import { z } from "zod";

import {
  askForAccess,
  decideAccess,
  endAccess,
  openEmergency,
  readAccess,
  reviewEmergency,
} from "./identity-access-api";
import { RevealDialog } from "./worker-dialogs";
import type { Worker } from "./workers-api";
import { isUnknownOutcome } from "../route-answer";

type Entry = NonNullable<IdentityAccess["queue"]>["requests"][number];

type Change = (send: () => Promise<void>, notice: string) => void;

type Actions = { pending: boolean; change: Change };

function RequestAccess({
  partyId,
  pending,
  change,
  waiting,
}: Actions & { partyId: string; waiting: boolean }) {
  const id = useId();
  const [days, setDays] = useState("7");
  const [reason, setReason] = useState("");
  const [standing, setStanding] = useState(false);
  const [urgent, setUrgent] = useState(false);
  const limited = Number(days);

  const valid =
    Number.isInteger(limited) &&
    limited >= 1 &&
    limited <= IDENTITY_ACCESS_DAYS_LIMIT;

  const emergency = emergencyBodySchema.shape.reason.safeParse(reason);

  return (
    <div className="flex max-w-prose flex-col gap-3">
      <Label htmlFor={id}>Why you need access</Label>
      <Textarea
        id={id}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        maxLength={IDENTITY_TEXT_LIMIT}
        disabled={pending}
        aria-describedby={`${id}-help`}
      />
      <p id={`${id}-help`} className="text-sm text-muted-foreground">
        Reviewers will see this reason. Leave out private names and locations.
      </p>
      {waiting || urgent ? null : (
        <>
          <Label htmlFor={`${id}-days`}>Days of access</Label>
          <Input
            id={`${id}-days`}
            type="number"
            min={1}
            max={IDENTITY_ACCESS_DAYS_LIMIT}
            value={days}
            disabled={pending || standing}
            onChange={(event) => setDays(event.target.value)}
          />
          <Label>
            <Checkbox
              disabled={pending}
              checked={standing}
              onCheckedChange={setStanding}
            />
            Ask for access until revoked
          </Label>
          <Button
            type="button"
            className="self-start"
            disabled={pending || !reason.trim() || (!standing && !valid)}
            onClick={() =>
              change(
                () => askForAccess(partyId, reason, standing ? null : limited),
                "Access requested.",
              )
            }
          >
            Request access
          </Button>
        </>
      )}
      {urgent ? (
        <>
          <p className="text-sm">
            Emergency access lasts 24 hours. It sends an alert and someone else
            must review your use.
          </p>
          {emergency.success ? null : (
            <p className="text-sm text-muted-foreground">
              {emergency.error.issues[0]?.message}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={pending || !emergency.success}
              onClick={() =>
                change(
                  () => openEmergency(partyId, reason),
                  "Emergency access started.",
                )
              }
            >
              Start 24-hour emergency access
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => setUrgent(false)}
            >
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={pending}
          onClick={() => setUrgent(true)}
        >
          I need emergency access
        </Button>
      )}
    </div>
  );
}

function GrantReview({
  entry,
  pending,
  change,
  section,
}: Actions & { entry: Entry; section: "requests" | "reviews" | "live" }) {
  const [note, setNote] = useState("");
  const id = useId();
  const days = entry.requested_days;

  const duration =
    days === null
      ? "until revoked"
      : `for ${days} ${days === 1 ? "day" : "days"}`;

  return (
    <li className="flex flex-col gap-2 py-3">
      <p className="font-medium">
        {entry.person_name ?? "Staff member"} ·{" "}
        {new Date(entry.requested_at).toLocaleString()}
      </p>
      <p className="wrap-anywhere">{entry.reason}</p>
      {entry.own ? <p>Someone else must review your access.</p> : null}
      {section === "requests" && !entry.own ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            disabled={pending || !entry.person_name}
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
      ) : null}
      {section === "live" ? (
        <>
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
            disabled={pending}
            onClick={() => change(() => endAccess(entry.id), "Access ended.")}
          >
            End access
          </Button>
        </>
      ) : null}
      {section === "reviews" && !entry.own ? (
        <>
          <p>Reads during emergency access: {entry.reads}</p>
          <Label htmlFor={id}>Review note</Label>
          <Textarea
            id={id}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            disabled={pending}
            maxLength={IDENTITY_TEXT_LIMIT}
          />
          <Button
            type="button"
            disabled={pending || !note.trim()}
            className="self-start"
            onClick={() =>
              change(() => reviewEmergency(entry.id, note), "Review recorded.")
            }
          >
            Record review
          </Button>
        </>
      ) : null}
    </li>
  );
}

const titles = {
  requests: "Access requests",
  live: "Active grants",
  reviews: "Emergency reviews",
} as const;

const sections = ["requests", "live", "reviews"] as const;

function AccessStatus({
  current,
  worker,
  showReveal,
  ...actions
}: Actions & { current: IdentityAccess; worker: Worker; showReveal: boolean }) {
  const mine = current.own.filter((entry) => entry.party_id === worker.partyId);
  const grant = mine.find((entry) => entry.state === "granted");
  const request = mine.find((entry) => entry.state === "requested");
  const queue = current.clearance ? current.queue : null;

  return (
    <>
      {current.clearance ? <p>You have clearance through your role.</p> : null}
      {grant ? (
        <p>
          {grant.expires_at
            ? `Your access ends ${new Date(grant.expires_at).toLocaleString()}`
            : "You have access until revoked."}
        </p>
      ) : null}
      {request ? <p>Waiting for review</p> : null}
      {showReveal && (current.clearance || grant) ? (
        <RevealDialog worker={worker} />
      ) : null}
      {!current.clearance && !grant ? (
        <RequestAccess
          partyId={worker.partyId}
          waiting={Boolean(request)}
          {...actions}
        />
      ) : null}
      {mine
        .filter(
          (item) =>
            (item.state === "granted" && !queue) || item.state === "requested",
        )
        .map((item) => (
          <Button
            type="button"
            key={item.id}
            variant="outline"
            className="self-start"
            disabled={actions.pending}
            onClick={() =>
              actions.change(() => endAccess(item.id), "Access updated.")
            }
          >
            {item.state === "requested" ? "Withdraw request" : "End my access"}
          </Button>
        ))}
      {queue
        ? sections.map((key) => {
            const entries = queue[key].filter(
              (entry) => entry.party_id === worker.partyId,
            );

            return entries.length ? (
              <section key={key}>
                <h3 className="font-medium">{titles[key]}</h3>
                <ul className="divide-y">
                  {entries.map((entry) => (
                    <GrantReview
                      entry={entry}
                      section={key}
                      key={entry.id}
                      {...actions}
                    />
                  ))}
                </ul>
              </section>
            ) : null;
          })
        : null}
    </>
  );
}

export function WorkerIdentityAccess({
  worker,
  showReveal,
}: {
  worker: Worker;
  showReveal: boolean;
}) {
  const id = useId();
  const [current, setCurrent] = useState<IdentityAccess | null>(null);
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const busy = useRef(false);

  async function read() {
    setCurrent(null);

    try {
      setCurrent(await readAccess(worker.partyId));
    } catch {
      setFailure("Couldn’t confirm access. Check again before making changes.");
    }
  }

  async function run(send?: () => Promise<void>, message = "") {
    if (busy.current) {
      return;
    }

    busy.current = true;
    setPending(true);
    setFailure("");
    setNotice("");

    try {
      if (send) {
        await send();
        setNotice(message);
      }

      await read();
    } catch (error) {
      if (isUnknownOutcome(error)) {
        setNotice(
          "Couldn’t confirm the change. Check the current access before trying again.",
        );
        await read();
      } else if (error instanceof z.ZodError) {
        setFailure(error.issues[0]?.message ?? "Check your entries.");
      } else {
        setFailure(
          error instanceof Error ? error.message : "Couldn’t change access.",
        );
      }
    } finally {
      setPending(false);
      busy.current = false;
    }
  }

  return (
    <section
      data-sentry-block
      aria-labelledby={id}
      className="flex flex-col gap-3 text-sm"
    >
      <h2 id={id} className="text-lg font-semibold">
        Protected identity
      </h2>
      <p role="status">{pending ? "Checking access…" : notice}</p>
      {failure ? (
        <p role="alert" className="text-destructive">
          {failure}
        </p>
      ) : null}
      {current ? (
        <AccessStatus
          current={current}
          worker={worker}
          showReveal={showReveal}
          pending={pending}
          change={(send, message) => {
            run(send, message).catch(globalThis.reportError);
          }}
        />
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() => {
            run().catch(globalThis.reportError);
          }}
        >
          {current ? "Refresh access" : "Check identity access"}
        </Button>
        {current ? (
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => {
              setCurrent(null);
              setNotice("");
              setFailure("");
            }}
          >
            Hide access details
          </Button>
        ) : null}
      </div>
    </section>
  );
}
