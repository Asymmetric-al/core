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
import { useId, useState } from "react";

import { ACCESS_SECTIONS, AccessQueueSection } from "./access-queue";
import type { AccessActions } from "./access-queue";
import { askForAccess, endAccess, openEmergency } from "./identity-access-api";
import { useIdentityAccess } from "./use-identity-access";
import { RevealDialog } from "./worker-dialogs";
import type { Worker } from "./workers-api";

function RequestAccess({
  partyId,
  pending,
  change,
  waiting,
}: AccessActions & { partyId: string; waiting: boolean }) {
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

function AccessStatus({
  current,
  worker,
  showReveal,
  ...actions
}: AccessActions & {
  current: IdentityAccess;
  worker: Worker;
  showReveal: boolean;
}) {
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
          key={request?.id ?? "new"}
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
        ? ACCESS_SECTIONS.map((section) => {
            const entries = queue[section].filter(
              (entry) => entry.party_id === worker.partyId,
            );

            return entries.length > 0 ? (
              <AccessQueueSection
                key={section}
                section={section}
                entries={entries}
                total={queue.counts[section]}
                {...actions}
              />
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

  const { current, failure, hide, notice, pending, run } = useIdentityAccess(
    worker.partyId,
  );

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
            onClick={hide}
          >
            Hide access details
          </Button>
        ) : null}
      </div>
    </section>
  );
}
