"use client";

import { normalizesToNothing } from "@asym/api/admin/workers/safety-text";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useId, useState } from "react";

import { useCountryRisk, useLowerWorker } from "./country-risk-api";
import {
  ActionDialog,
  CHANGE_UNKNOWN_TITLE,
  LevelChoice,
  ReasonField,
  reasonProblem,
  useCommandDialog,
} from "./worker-dialogs";
import type { Problem } from "./worker-dialogs";
import { SECURITY_LEVELS } from "./workers-api";
import type { SecurityLevel, Worker } from "./workers-api";
import type { ReadSource } from "../use-reread-after-unknown";

const NOTHING_CHOSEN = "Choose what to change.";
const EVIDENCE_MAX = 1000;

const LATEST_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Pacific/Kiritimati",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

type Agreement = { consentedOn: string; consentEvidence: string };

const NO_AGREEMENT: Agreement = { consentedOn: "", consentEvidence: "" };

function agreementProblems(
  { consentedOn, consentEvidence }: Agreement,
  id: string,
): Problem[] {
  const problems: Problem[] = [];

  if (consentedOn === "" || consentedOn > LATEST_DAY.format(new Date())) {
    problems.push({
      field: "consentedOn",
      message:
        consentedOn === ""
          ? "Say when the worker agreed."
          : "This date is still to come.",
      focus: `${id}-agreed`,
    });
  }

  if (normalizesToNothing(consentEvidence)) {
    problems.push({
      field: "consentEvidence",
      message: "Say where the worker’s agreement is recorded.",
      focus: `${id}-evidence`,
    });
  }

  return problems;
}

function AgreementFields({
  id,
  value,
  onChange,
  disabled,
  errors,
}: {
  id: string;
  value: Agreement;
  onChange: (field: keyof Agreement, next: string) => void;
  disabled: boolean;
  errors: Partial<Record<keyof Agreement, string>>;
}) {
  return (
    <fieldset className="flex flex-col gap-4 rounded-md border p-4">
      <legend className="px-1 text-sm font-medium">
        The worker’s agreement
      </legend>
      <p className="text-sm text-muted-foreground">
        Ask the worker first. Lowering their protection needs their agreement,
        your Security Clearance and your password. What you write here is your
        record, not proof from the worker.
      </p>
      <Field data-invalid={errors.consentedOn ? true : undefined}>
        <FieldLabel htmlFor={`${id}-agreed`}>Date the worker agreed</FieldLabel>
        <Input
          id={`${id}-agreed`}
          type="date"
          required
          value={value.consentedOn}
          disabled={disabled}
          aria-invalid={errors.consentedOn ? true : undefined}
          aria-describedby={
            errors.consentedOn ? `${id}-agreed-error` : undefined
          }
          onChange={(event) => onChange("consentedOn", event.target.value)}
        />
        {errors.consentedOn ? (
          <FieldError id={`${id}-agreed-error`}>
            {errors.consentedOn}
          </FieldError>
        ) : null}
      </Field>
      <Field data-invalid={errors.consentEvidence ? true : undefined}>
        <FieldLabel htmlFor={`${id}-evidence`}>
          Where the agreement is recorded
        </FieldLabel>
        <Textarea
          id={`${id}-evidence`}
          rows={2}
          required
          maxLength={EVIDENCE_MAX}
          value={value.consentEvidence}
          disabled={disabled}
          aria-invalid={errors.consentEvidence ? true : undefined}
          aria-describedby={
            errors.consentEvidence
              ? `${id}-evidence-help ${id}-evidence-error`
              : `${id}-evidence-help`
          }
          onChange={(event) => onChange("consentEvidence", event.target.value)}
        />
        <FieldDescription id={`${id}-evidence-help`}>
          For example, a signed form and where it is kept. Do not write a name,
          a place or contact details.
        </FieldDescription>
        {errors.consentEvidence ? (
          <FieldError id={`${id}-evidence-error`}>
            {errors.consentEvidence}
          </FieldError>
        ) : null}
      </Field>
    </fieldset>
  );
}

export function LiftDialog({
  worker,
  read,
}: {
  worker: Worker;
  read: ReadSource;
}) {
  const id = useId();
  const dialog = useCommandDialog(worker, read);
  const lower = useLowerWorker(worker.partyId);
  const risk = useCountryRisk(dialog.open && worker.doNotPublish);

  const levels = SECURITY_LEVELS.slice(
    0,
    SECURITY_LEVELS.indexOf(worker.securityLevel),
  );

  const [choice, setChoice] = useState<{
    level: SecurityLevel | null;
    basis: SecurityLevel;
  }>({ level: null, basis: worker.securityLevel });

  const level =
    choice.basis === worker.securityLevel &&
    choice.level !== null &&
    levels.includes(choice.level)
      ? choice.level
      : null;

  const [clear, setClear] = useState(false);
  const [agreement, setAgreement] = useState(NO_AGREEMENT);
  const clears = clear && worker.doNotPublish;

  const countryHold =
    risk.data?.reviews.open.some(
      (review) =>
        review.party_id === worker.partyId && review.kind === "alias_required",
    ) === true;

  const needsAgreement = level !== null || (clears && countryHold);
  const clearError = levels.length === 0 ? dialog.fields.errors.level : null;

  const openChange = (next: boolean) => {
    if (next) {
      setChoice({ level: null, basis: worker.securityLevel });
      setClear(false);
      setAgreement(NO_AGREEMENT);
    }

    dialog.openChange(next);
  };

  const submit = () => {
    const problems: Problem[] = [
      ...(level === null && !clears
        ? [
            {
              field: "level" as const,
              message: NOTHING_CHOSEN,
              focus: levels[0] ? `${id}-level-${levels[0]}` : `${id}-clear`,
            },
          ]
        : []),
      ...(needsAgreement ? agreementProblems(agreement, id) : []),
      ...reasonProblem(dialog.reason, `${id}-reason`),
    ];

    if (!dialog.fields.check(problems)) {
      return;
    }

    const sent = needsAgreement
      ? dialog.run(async () => {
          await lower.mutateAsync({
            expectedLevel: worker.securityLevel,
            level: level ?? worker.securityLevel,
            clearDoNotPublish: clears,
            ...agreement,
            reason: dialog.reason,
          });
        })
      : dialog.send({
          kind: "lift",
          body: { clearDoNotPublish: true, reason: dialog.reason },
        });

    sent.catch(globalThis.reportError);
  };

  return (
    <ActionDialog
      trigger="Lift restriction"
      triggerLabel={`Lift restriction for ${worker.displayName}`}
      title={`Lift ${worker.displayName}'s restriction`}
      description="Once a missionary is confirmed as Standard and not marked do not publish, their updates can publish without review if their publication policy allows it."
      submitLabel={dialog.latch.pending ? "Saving…" : "Lift restriction"}
      latch={dialog.latch}
      heldTitle={CHANGE_UNKNOWN_TITLE}
      open={dialog.open}
      onOpenChange={openChange}
      onSubmit={submit}
    >
      {levels.length > 0 ? (
        <LevelChoice
          id={`${id}-level`}
          legend="Lower the level to"
          levels={levels}
          value={level}
          onChange={(next) => {
            setChoice({ level: next, basis: worker.securityLevel });
            dialog.fields.clear("level");
          }}
          disabled={dialog.latch.pending}
          error={dialog.fields.errors.level}
        />
      ) : null}
      {worker.doNotPublish ? (
        <Field orientation="horizontal">
          <Checkbox
            id={`${id}-clear`}
            checked={clear}
            disabled={dialog.latch.pending}
            aria-invalid={clearError ? true : undefined}
            aria-describedby={clearError ? `${id}-clear-error` : undefined}
            onCheckedChange={(checked) => {
              setClear(checked);
              dialog.fields.clear("level");
            }}
          />
          <FieldContent>
            <FieldLabel htmlFor={`${id}-clear`}>
              Clear do not publish
            </FieldLabel>
            {clearError ? (
              <FieldError id={`${id}-clear-error`}>{clearError}</FieldError>
            ) : null}
          </FieldContent>
        </Field>
      ) : null}
      {needsAgreement ? (
        <AgreementFields
          id={id}
          value={agreement}
          onChange={(field, next) => {
            setAgreement((current) => ({ ...current, [field]: next }));
            dialog.fields.clear(field);
          }}
          disabled={dialog.latch.pending}
          errors={dialog.fields.errors}
        />
      ) : null}
      <p className="text-sm">
        Pages this restriction took down stay down. Publish each one again in
        Web Studio.
      </p>
      <ReasonField
        id={`${id}-reason`}
        value={dialog.reason}
        onChange={dialog.setReason}
        disabled={dialog.latch.pending}
        error={dialog.fields.errors.reason}
      />
    </ActionDialog>
  );
}
