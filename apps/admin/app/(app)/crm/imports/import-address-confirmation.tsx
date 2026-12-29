"use client";

import { runDetached } from "../../_lib/route-guards";

import { importApi } from "@asym/database/hooks";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useId, useRef, useState } from "react";
import type { RefObject } from "react";

import { ImportConfirmDialog } from "./import-confirm-dialog";
import { formatImportDay } from "./import-model";
import { useImportCommand } from "./use-import-command";

import type { Status } from "@asym/database/types";

const LEFT_OUT =
  "Left out: churches and other organizations, shared addresses such as info@, addresses that somebody else in your records also uses, restricted people, and addresses changed since the import.";

function ConfirmAddresses({
  batchId,
  headingRef,
}: {
  batchId: string;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const id = useId();
  const savedRef = useRef(false);
  const [ticked, setTicked] = useState(false);
  const [tickMissing, setTickMissing] = useState(false);

  const { reason, setReason, busy, error, submit } = useImportCommand(
    batchId,
    async (given) => {
      const next = await importApi.confirm_import_addresses({
        p_batch_id: batchId,
        p_action: "confirm",
        p_reason: given,
      });

      savedRef.current = true;

      return next;
    },
  );

  async function confirm() {
    setTickMissing(!ticked);

    if (!ticked) {
      return;
    }

    await submit();

    if (savedRef.current) {
      headingRef.current?.focus();
    }
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        runDetached(confirm());
      }}
    >
      <Field data-invalid={tickMissing ? true : undefined}>
        <Field orientation="horizontal">
          <Checkbox
            id={`${id}-statement`}
            expandTouchTarget
            checked={ticked}
            aria-invalid={tickMissing ? true : undefined}
            aria-describedby={tickMissing ? `${id}-statement-error` : undefined}
            onCheckedChange={(next) => {
              setTicked(next);
              setTickMissing(false);
            }}
          />
          <FieldLabel htmlFor={`${id}-statement`}>
            These addresses came from the donors, or from our own contact with
            them. As far as we know, each one belongs to the donor on that
            record.
          </FieldLabel>
        </Field>
        {tickMissing ? (
          <FieldError id={`${id}-statement-error`}>
            Tick the statement first. If you&apos;re not sure, leave this for
            later. Your import isn&apos;t affected.
          </FieldError>
        ) : null}
      </Field>
      <Field data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor={`${id}-reason`}>How do you know?</FieldLabel>
        <Textarea
          id={`${id}-reason`}
          value={reason}
          maxLength={500}
          aria-required="true"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-reason-error` : `${id}-reason-help`}
          onChange={(event) => setReason(event.target.value)}
        />
        {error ? (
          <FieldError id={`${id}-reason-error`}>{error.message}</FieldError>
        ) : (
          <FieldDescription id={`${id}-reason-help`}>
            Kept with the import&apos;s record.
          </FieldDescription>
        )}
      </Field>
      <p className="text-sm text-muted-foreground">
        A donor must still open a one-time link sent to their address. Core
        doesn&apos;t email anyone now. {LEFT_OUT}
      </p>
      <Button
        type="submit"
        size="multiline"
        className="self-start"
        disabled={busy}
      >
        Let these donors claim their records
      </Button>
    </form>
  );
}

export function ImportAddressConfirmation({ status }: { status: Status }) {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const batchId = status.batch_id;
  const { addresses } = status;
  const confirmed = addresses !== null && addresses.withdrawn_at === null;

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-4 border-t border-border pt-6"
    >
      <h2
        ref={headingRef}
        id={headingId}
        tabIndex={-1}
        className="text-sm font-medium outline-none"
      >
        Online accounts for these donors
      </h2>
      {confirmed ? (
        <>
          <p role="status" className="text-sm">
            {`Donors from this import can claim their records. Confirmed on ${formatImportDay(addresses.confirmed_at)}.`}
          </p>
          <p className="text-sm text-muted-foreground">{LEFT_OUT}</p>
          <ImportConfirmDialog
            batchId={batchId}
            trigger="Stop new claims"
            title="Stop new claims from this import?"
            description="Donors who have already added their history keep it. Unused claim links stop working."
            action="Stop new claims"
            conflictNotice={null}
            focusAfterRef={headingRef}
            run={(reason) =>
              importApi.confirm_import_addresses({
                p_batch_id: batchId,
                p_action: "withdraw",
                p_reason: reason,
              })
            }
          />
        </>
      ) : (
        <>
          <p className="text-sm">
            {addresses?.withdrawn_at
              ? `New claims from this import were stopped on ${formatImportDay(addresses.withdrawn_at)}. Donors who have already added their history keep it.`
              : "Donors from this import can’t add their giving history to an online account yet. First tell us where their email addresses came from."}
          </p>
          <ConfirmAddresses batchId={batchId} headingRef={headingRef} />
        </>
      )}
    </section>
  );
}
