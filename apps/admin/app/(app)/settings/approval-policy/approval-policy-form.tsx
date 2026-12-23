"use client";

import {
  APPROVAL_OWNERSHIP_MODES,
  secondApproverAmountSchema,
} from "@asym/api/admin/contribution-operations/approval-policy-answer";
import type { ApprovalPolicySettings } from "@asym/api/admin/contribution-operations/approval-policy-answer";
import { parseMoneyToMinorUnits } from "@asym/api/money";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useMutation } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import type { SubmitEvent } from "react";
import { toast } from "sonner";

import { saveApprovalPolicy } from "./approval-policy-api";
import type { SavedApprovalPolicy } from "./approval-policy-api";

import {
  APPROVAL_MODE_HINTS,
  APPROVAL_MODE_LABELS,
  approvalPreview,
} from "@/features/approval-policy/approval-policy-text";
import { isUnknownOutcome } from "@/features/mission-control/route-answer";

type Mode = ApprovalPolicySettings["ownershipMode"];

const AMOUNT_PROBLEM =
  "Enter an amount above zero in digits only, like 1000.00, or leave this empty.";

const REASON_PROBLEM = "Give a reason of 3 to 500 characters.";

const CONFIRM_PROBLEM = "Confirm that you have read what this would do.";

function readAmount(value: string): number | null | undefined {
  if (!value.trim()) {
    return null;
  }

  try {
    const cents = parseMoneyToMinorUnits(value, "usd");

    return secondApproverAmountSchema.safeParse(cents).data;
  } catch {
    return undefined;
  }
}

function amountText(cents: number | null) {
  return cents === null ? "" : (cents / 100).toFixed(2);
}

function Consequences({
  preview,
}: {
  preview: ReturnType<typeof approvalPreview> | null;
}) {
  const heading = useId();

  return (
    <section aria-labelledby={heading} className="flex flex-col gap-4">
      <h2 id={heading} className="text-base font-medium">
        If you save this
      </h2>
      {preview?.warning ? (
        <Alert role="note">
          <AlertTitle>Not enough approvers</AlertTitle>
          <AlertDescription>{preview.warning}</AlertDescription>
        </Alert>
      ) : null}
      {preview ? (
        <dl className="flex flex-col gap-3">
          {preview.rows.map(({ title, text }) => (
            <div key={title} className="flex flex-col gap-0.5">
              <dt className="text-sm font-medium">{title}</dt>
              <dd className="text-sm text-muted-foreground">{text}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground">
          Correct the amount to see what it would do.
        </p>
      )}
    </section>
  );
}

export function ApprovalPolicyForm({
  settings,
  onSaved,
  onSettled,
}: {
  settings: ApprovalPolicySettings;
  onSaved: (saved: SavedApprovalPolicy) => void;
  onSettled: () => Promise<void>;
}) {
  const id = useId();
  const [typedMode, setTypedMode] = useState<Mode | null>(null);
  const [typedAmount, setTypedAmount] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [confirmedFor, setConfirmedFor] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  const mode = typedMode ?? settings.ownershipMode;

  const amountValue =
    typedAmount ?? amountText(settings.secondApproverAmountCents);

  const twoPeople = mode === "separation_of_duties";

  const amount = twoPeople
    ? settings.secondApproverAmountCents
    : readAmount(amountValue);

  const reasonValid = /^.{3,500}$/su.test(reason.trim());
  const shown = `${settings.revision} ${settings.approvers} ${settings.waiting}`;
  const confirmed = confirmedFor === shown;

  const save = useMutation({
    mutationFn: saveApprovalPolicy,
    onSuccess: (saved) => {
      onSaved(saved);
      setTypedMode(null);
      setTypedAmount(null);
      setReason("");
      setSubmitted(false);
      toast.success("Approval policy saved");
    },
    onSettled: async () => {
      setConfirmedFor(null);
      await onSettled();
    },
  });

  const edit = (update: () => void) => {
    update();
    setConfirmedFor(null);
    save.reset();
  };

  const preview =
    amount === undefined
      ? null
      : approvalPreview({
          draft: {
            ownershipMode: mode,
            stronger: settings.stronger,
            suppressed: settings.suppressed,
            secondApproverAmountCents: amount,
          },
          approvers: settings.approvers,
          waiting: settings.waiting,
        });

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (save.isPending) {
      return;
    }

    setSubmitted(true);

    if (amount === undefined) {
      amountRef.current?.focus();
    } else if (!reasonValid) {
      reasonRef.current?.focus();
    } else if (confirmed) {
      save.mutate({
        ownershipMode: mode,
        stronger: settings.stronger,
        suppressed: settings.suppressed,
        secondApproverAmountCents: amount,
        reason,
        confirmed,
        revision: settings.revision,
      });
    } else {
      confirmRef.current?.focus();
    }
  };

  const amountProblem = amount === undefined;
  const reasonProblem = submitted && !reasonValid;
  const confirmProblem = submitted && !confirmed && !save.isError;

  return (
    <form onSubmit={submit} className="flex flex-col gap-8" noValidate>
      <FieldGroup>
        <FieldSet disabled={save.isPending}>
          <FieldLegend variant="label">Who must approve</FieldLegend>
          <RadioGroup
            value={mode}
            disabled={save.isPending}
            onValueChange={(next) => {
              const chosen = APPROVAL_OWNERSHIP_MODES.find((m) => m === next);

              if (chosen) {
                edit(() => setTypedMode(chosen));
              }
            }}
          >
            {APPROVAL_OWNERSHIP_MODES.map((option) => (
              <Field key={option} orientation="horizontal">
                <RadioGroupItem
                  id={`${id}-${option}`}
                  value={option}
                  aria-describedby={`${id}-${option}-hint`}
                />
                <FieldContent>
                  <FieldLabel htmlFor={`${id}-${option}`}>
                    {APPROVAL_MODE_LABELS[option]}
                  </FieldLabel>
                  <FieldDescription id={`${id}-${option}-hint`}>
                    {APPROVAL_MODE_HINTS[option]}
                  </FieldDescription>
                </FieldContent>
              </Field>
            ))}
          </RadioGroup>
        </FieldSet>
        {twoPeople ? (
          <p className="text-sm text-muted-foreground">
            With this choice there is no amount to set.
          </p>
        ) : (
          <Field data-invalid={amountProblem || undefined}>
            <FieldLabel htmlFor={`${id}-amount`}>
              Amount that needs a second approver (USD, optional)
            </FieldLabel>
            <Input
              id={`${id}-amount`}
              ref={amountRef}
              value={amountValue}
              inputMode="decimal"
              autoComplete="off"
              disabled={save.isPending}
              aria-invalid={amountProblem || undefined}
              aria-describedby={
                amountProblem
                  ? `${id}-amount-error ${id}-amount-hint`
                  : `${id}-amount-hint`
              }
              onChange={(event) =>
                edit(() => setTypedAmount(event.target.value))
              }
            />
            {amountProblem ? (
              <FieldError id={`${id}-amount-error`}>
                {AMOUNT_PROBLEM}
              </FieldError>
            ) : null}
            <FieldDescription id={`${id}-amount-hint`}>
              Only amounts above this one need a second person. Leave it empty
              for no amount. It does not change alerts about large incoming
              gifts.
            </FieldDescription>
          </Field>
        )}
      </FieldGroup>
      <Consequences preview={preview} />
      <FieldGroup>
        <Field data-invalid={reasonProblem || undefined}>
          <FieldLabel htmlFor={`${id}-reason`}>Reason</FieldLabel>
          <Textarea
            id={`${id}-reason`}
            ref={reasonRef}
            value={reason}
            required
            disabled={save.isPending}
            aria-invalid={reasonProblem || undefined}
            aria-describedby={
              reasonProblem
                ? `${id}-reason-error ${id}-reason-hint`
                : `${id}-reason-hint`
            }
            onChange={(event) => edit(() => setReason(event.target.value))}
          />
          {reasonProblem ? (
            <FieldError id={`${id}-reason-error`}>{REASON_PROBLEM}</FieldError>
          ) : null}
          <FieldDescription id={`${id}-reason-hint`}>
            Core keeps a fingerprint that proves this text, not the text itself.
            Keep your own note of it.
          </FieldDescription>
        </Field>
        <Field
          orientation="horizontal"
          data-invalid={confirmProblem || undefined}
        >
          <Checkbox
            id={`${id}-confirm`}
            ref={confirmRef}
            checked={confirmed}
            disabled={save.isPending || amountProblem}
            aria-invalid={confirmProblem || undefined}
            aria-describedby={
              confirmProblem ? `${id}-confirm-error` : undefined
            }
            onCheckedChange={(checked) =>
              setConfirmedFor(checked ? shown : null)
            }
          />
          <FieldContent>
            <FieldLabel htmlFor={`${id}-confirm`}>
              I have read what this would do
            </FieldLabel>
            {confirmProblem ? (
              <FieldError id={`${id}-confirm-error`}>
                {CONFIRM_PROBLEM}
              </FieldError>
            ) : null}
          </FieldContent>
        </Field>
        {save.isError ? (
          <Alert variant="destructive" role="alert">
            <AlertTitle>
              {isUnknownOutcome(save.error)
                ? "The policy may have been saved"
                : "The policy wasn’t saved"}
            </AlertTitle>
            <AlertDescription>{save.error.message}</AlertDescription>
          </Alert>
        ) : null}
        <div>
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? "Saving policy…" : "Save policy"}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}
