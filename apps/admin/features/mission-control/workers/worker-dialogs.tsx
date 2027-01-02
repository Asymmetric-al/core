"use client";

import { normalizesToNothing } from "@asym/api/admin/workers/safety-text";
import { useMC } from "@asym/lib/mission-control/context";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@asym/ui/components/shadcn/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { cn } from "@asym/ui/lib/utils";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import {
  notMailedLine,
  notMailedSentence,
  notMailedTitle,
} from "../invitation-not-mailed";
import { isUnknownOutcome } from "../route-answer";
import { UnconfirmedWriteAlert } from "../unconfirmed-write-alert";
import {
  isUnconfirmedWrite,
  useRereadAfterUnknown,
  WHOLE,
} from "../use-reread-after-unknown";
import type { AccountsFor, ReadSource } from "../use-reread-after-unknown";
import { RestrictionPreview } from "./restriction-pages";
import { RealPhoto } from "./real-photo-image";
import {
  PseudonymConfirmation,
  StoredAliasChoice,
  useAliasConfirmation,
} from "./worker-alias";
import styles from "./worker-dialogs.module.css";
import {
  DO_NOT_PUBLISH_NOTE,
  REASON_GUIDANCE,
  RestrictionEffects,
} from "./worker-display";
import {
  LEVEL_LABELS,
  SECURITY_CHANGE,
  SECURITY_LEVELS,
  isIdentityProtected,
  WORKERS_QUERY_KEY,
  WorkerRequestError,
  invitationQueryKey,
  readInvitations,
  revealWorkerIdentity,
  useCreateWorker,
  useInviteWorker,
  useWorkerLegalEntities,
  useWorkerCommand,
  workerQueryKey,
} from "./workers-api";
import type {
  CreateWorkerBody,
  OpenedIdentity,
  SecurityLevel,
  Worker,
  WorkerCommand,
  WorkerInvitation,
  WorkerLegalEntity,
} from "./workers-api";

import type { MembershipInvitationSummary } from "@asym/api/admin/members/invitation-answer";

const REASON_MAX = 500;
const FAILURE_TEXT = "Something went wrong. Nothing was changed.";
const REASON_MISSING = "Give a reason.";
const ALIAS_MISSING = "A restricted or high-risk worker needs a public alias.";

const ALIAS_CHOICE_MISSING =
  "Choose whether to keep this public alias or use a different one.";

const NOTHING_CHOSEN = "Choose what to change.";
const DISPLAY_NAME_MISSING = "Give a display name.";
const LEGAL_NAME_MISSING = "Give the worker's legal name.";
const NAME_MAX = 200;
const EMAIL_INVALID = "Give a valid e-mail address.";
const ENTITY_MISSING = "Choose the legal entity this worker serves under.";

const ENTITY_REFUSALS = new Set([
  "LEGAL_ENTITY_REQUIRED",
  "LEGAL_ENTITY_NOT_FOUND",
]);

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ENTITIES_LOADING = "Loading the legal entities…";
const ENTITIES_LOADING_PROBLEM = "Wait until the legal entities have loaded.";
const ENTITIES_FAILED = "The legal entities could not be loaded.";

const ENTITIES_FAILED_PROBLEM =
  "Load the legal entities again before adding the worker.";

const ENTITIES_RETRY = "Load the legal entities again";
const ENTITIES_NONE = "No legal entity is listed for this organization.";

const ENTITIES_NONE_PROBLEM =
  "A worker needs a legal entity. Load the legal entities again once one is listed.";

const ENTITY_GONE =
  "The legal entity you chose is no longer listed. Choose one again.";

type FieldName =
  | "reason"
  | "alias"
  | "level"
  | "displayName"
  | "legalName"
  | "email"
  | "photo"
  | "legalEntityList"
  | "legalEntity";

type Problem = { field: FieldName; message: string; focus: string };

type RestrictBody = Extract<WorkerCommand, { kind: "restrict" }>["body"];

type LiftBody = Extract<WorkerCommand, { kind: "lift" }>["body"];

export function useFieldErrors() {
  const [errors, setErrors] = useState<Partial<Record<FieldName, string>>>({});

  const check = (problems: Problem[]) => {
    setErrors(
      Object.fromEntries(
        problems.map((problem) => [problem.field, problem.message]),
      ),
    );
    const first = problems[0];

    if (first) {
      document.querySelector<HTMLElement>(`[id="${first.focus}"]`)?.focus();
    }

    return problems.length === 0;
  };

  const clear = (field: FieldName) =>
    setErrors((current) => {
      if (!(field in current)) {
        return current;
      }

      return Object.fromEntries(
        Object.entries(current).filter(([key]) => key !== field),
      );
    });

  return { errors, check, clear, reset: () => setErrors({}) };
}

function useFocusAfterPending(pending: boolean) {
  const target = useRef<string | null>(null);
  useEffect(() => {
    if (pending || !target.current) {
      return;
    }

    document.querySelector<HTMLElement>(`[id="${target.current}"]`)?.focus();
    target.current = null;
  }, [pending]);

  return target;
}

export const reasonProblem = (reason: string, id: string): Problem[] =>
  normalizesToNothing(reason)
    ? [{ field: "reason", message: REASON_MISSING, focus: id }]
    : [];

function submissionError(cause: unknown) {
  if (cause instanceof WorkerRequestError) {
    return { code: cause.code, message: cause.message };
  }

  return {
    code: null,
    message: isUnknownOutcome(cause) ? cause.message : FAILURE_TEXT,
  };
}

type Reread = Pick<
  ReturnType<typeof useRereadAfterUnknown>,
  "afterWriteError" | "held" | "holds" | "write" | "readFailed" | "readAgain"
>;

type LatchTarget = { thing: string } | { thingNow: () => string };

const WHOLE_TARGET: LatchTarget = { thing: WHOLE };

function latchedWrite(reread: Reread | undefined, target: LatchTarget) {
  if ("thingNow" in target) {
    return reread?.write;
  }

  return reread?.held(target.thing) ? reread.holds[target.thing] : undefined;
}

export function useLatchedSubmit(
  reread?: Reread,
  target: LatchTarget = WHOLE_TARGET,
  shownBy?: (thing: string) => AccountsFor,
) {
  const inFlightRef = useRef(false);
  const [pending, setPending] = useState(false);

  const [error, setError] = useState<ReturnType<typeof submissionError> | null>(
    null,
  );

  const run = async (action: () => Promise<void>) => {
    if (inFlightRef.current) {
      return;
    }

    inFlightRef.current = true;
    setPending(true);
    setError(null);

    try {
      await action();
    } catch (error_) {
      if (reread && isUnconfirmedWrite(error_)) {
        const written = "thingNow" in target ? target.thingNow() : target.thing;
        reread.afterWriteError(error_, written, shownBy?.(written));
      } else {
        setError(submissionError(error_));
      }
    } finally {
      inFlightRef.current = false;
      setPending(false);
    }
  };

  const write = latchedWrite(reread, target);

  return {
    inFlightRef,
    pending,
    held: write !== undefined,
    write,
    readFailed: write !== undefined && reread?.readFailed === true,
    readAgain: reread?.readAgain,
    error,
    setError,
    run,
  };
}

type Latch = ReturnType<typeof useLatchedSubmit>;

export function ReasonField({
  id,
  value,
  onChange,
  disabled,
  error,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  error?: string;
}) {
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>Reason</FieldLabel>
      <Textarea
        id={id}
        value={value}
        maxLength={REASON_MAX}
        rows={3}
        required
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={
          error ? `${id}-guidance ${id}-error` : `${id}-guidance`
        }
        onChange={(event) => onChange(event.target.value)}
      />
      <FieldDescription id={`${id}-guidance`}>
        {REASON_GUIDANCE}
      </FieldDescription>
      {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
    </Field>
  );
}

function TextField({
  id,
  label,
  value,
  onChange,
  disabled,
  maxLength,
  description,
  error,
  type = "text",
  required = false,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  maxLength: number;
  description?: string;
  error?: string;
  type?: "text" | "email";
  required?: boolean;
}) {
  const describedBy = [
    description ? `${id}-help` : null,
    error ? `${id}-error` : null,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        type={type}
        value={value}
        maxLength={maxLength}
        autoComplete="off"
        required={required}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {description ? (
        <FieldDescription id={`${id}-help`}>{description}</FieldDescription>
      ) : null}
      {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
    </Field>
  );
}

export function ActionDialog({
  trigger,
  triggerLabel,
  triggerVariant = "outline",
  title,
  description,
  submitLabel,
  latch,
  heldTitle,
  readLabel = "Reload worker details",
  open,
  onOpenChange,
  onSubmit,
  footer,
  children,
}: {
  trigger: string;
  triggerLabel: string;
  triggerVariant?: "outline" | "default";
  title: string;
  description?: string;
  submitLabel: string;
  latch: Latch;
  heldTitle?: string;
  readLabel?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { pending, held, error } = latch;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && pending) {
          return;
        }

        onOpenChange(next);
      }}
    >
      <DialogTrigger
        render={
          <Button variant={triggerVariant} size="sm" aria-label={triggerLabel}>
            {trigger}
          </Button>
        }
      />
      <DialogContent scrollable className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? (
            <DialogDescription>{description}</DialogDescription>
          ) : null}
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();

            if (!pending && !held) {
              onSubmit();
            }
          }}
        >
          {children}
          {heldTitle ? (
            <UnconfirmedWriteAlert
              title={heldTitle}
              readLabel={readLabel}
              write={latch.write}
              readFailed={latch.readFailed}
              onReadAgain={latch.readAgain}
            />
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error.message}
            </p>
          ) : null}
          <DialogFooter>
            {footer ?? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending}
                  onClick={() => onOpenChange(false)}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={pending || held}>
                  {submitLabel}
                </Button>
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const CHANGE_UNKNOWN_TITLE = "Change may have been saved";

function useCommandDialog(worker: Worker, read: ReadSource) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");

  const reread = useRereadAfterUnknown(
    workerQueryKey(worker.assignmentId),
    read,
  );

  const latch = useLatchedSubmit(reread, { thing: SECURITY_CHANGE });
  const fields = useFieldErrors();
  const command = useWorkerCommand(worker.assignmentId);

  const send = (
    next: WorkerCommand,
    showsRefusal?: (error: WorkerRequestError) => boolean,
  ) =>
    latch.run(async () => {
      try {
        await command.mutateAsync(next);
      } catch (error) {
        if (error instanceof WorkerRequestError && showsRefusal?.(error)) {
          return;
        }

        throw error;
      }

      setOpen(false);
      setReason("");
    });

  const openChange = (next: boolean) => {
    setOpen(next);

    if (!next) {
      latch.setError(null);
      setReason("");
    }

    fields.reset();
  };

  const changeReason = (next: string) => {
    setReason(next);
    fields.clear("reason");
  };

  return {
    open,
    openChange,
    reason,
    setReason: changeReason,
    latch,
    send,
    fields,
  };
}

function LevelChoice({
  id,
  levels,
  value,
  onChange,
  disabled,
  legend,
  error,
}: {
  id: string;
  levels: readonly SecurityLevel[];
  value: SecurityLevel | null;
  onChange: (level: SecurityLevel) => void;
  disabled: boolean;
  legend: string;
  error?: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <p id={`${id}-legend`} className="text-sm font-medium">
        {legend}
      </p>
      <RadioGroup
        aria-labelledby={`${id}-legend`}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        disabled={disabled}
        value={value ?? ""}
        onValueChange={(next) => {
          const level = SECURITY_LEVELS.find((candidate) => candidate === next);

          if (level) {
            onChange(level);
          }
        }}
      >
        {levels.map((level) => (
          <Field key={level} orientation="horizontal">
            <RadioGroupItem id={`${id}-${level}`} value={level} />
            <FieldContent>
              <FieldLabel htmlFor={`${id}-${level}`}>
                {LEVEL_LABELS[level]}
              </FieldLabel>
            </FieldContent>
          </Field>
        ))}
      </RadioGroup>
      {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
    </div>
  );
}

export function ConfirmLevelDialog({
  worker,
  read,
}: {
  worker: Worker;
  read: ReadSource;
}) {
  const id = useId();
  const dialog = useCommandDialog(worker, read);

  return (
    <ActionDialog
      trigger="Confirm level"
      triggerLabel={`Confirm level for ${worker.displayName}`}
      title={`Confirm ${worker.displayName}'s security level`}
      description={
        dialog.latch.held
          ? "The current level is not confirmed yet. Confirm it once what is stored has been read."
          : `The level stays ${LEVEL_LABELS[worker.securityLevel]}. Confirming marks it reviewed.${
              worker.securityLevel === "standard" && !worker.doNotPublish
                ? " Their updates and profile revisions may then publish without review, if their publication policy allows it."
                : ""
            }`
      }
      submitLabel={dialog.latch.pending ? "Confirming…" : "Confirm level"}
      latch={dialog.latch}
      heldTitle={CHANGE_UNKNOWN_TITLE}
      open={dialog.open}
      onOpenChange={dialog.openChange}
      onSubmit={() => {
        if (
          !dialog.fields.check(reasonProblem(dialog.reason, `${id}-reason`))
        ) {
          return;
        }

        dialog
          .send({
            kind: "confirm",
            body: { level: worker.securityLevel, reason: dialog.reason },
          })
          .catch(globalThis.reportError);
      }}
    >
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

function restrictionSummary(worker: Worker, body: RestrictBody) {
  if (!body.level && !body.alias && !body.doNotPublish) {
    return null;
  }

  const level = body.level ?? worker.securityLevel;

  const summary = [
    body.level
      ? `Raise the level to ${LEVEL_LABELS[level]}.`
      : `The level stays ${LEVEL_LABELS[level]}.`,
  ];

  if (body.alias) {
    summary.push(
      body.alias === worker.publicAlias
        ? "Keep the public alias."
        : "Save the public alias.",
    );
  }

  if (body.aliasIsPseudonym) {
    summary.push("Confirm it as a pseudonym.");
  }

  if (body.doNotPublish) {
    summary.push("Turn on Do not publish.");
  } else if (
    !worker.doNotPublish &&
    (level === "standard" || level === "sensitive")
  ) {
    summary.push("This won’t withdraw the public profile or updates.");
  }

  return summary.join(" ");
}

const isRestricted = (level: SecurityLevel | null) =>
  level !== null && isIdentityProtected(level);

type AliasChoice = { keeps: string } | "other" | null;

function chosenAlias(
  stored: string | null,
  choice: AliasChoice,
  typed: string | undefined,
): "keep" | "other" | null {
  if (choice !== null && choice !== "other" && choice.keeps === stored) {
    return "keep";
  }

  return choice === "other" || typed !== undefined ? "other" : null;
}

function donorSentence(worker: Worker) {
  if (worker.doNotPublish) {
    return null;
  }

  return worker.publicAlias
    ? `Donors see this worker as ${worker.publicAlias} today.`
    : "Donors see this worker's own name today, because no public alias is stored.";
}

export function RestrictDialog({
  worker,
  read,
}: {
  worker: Worker;
  read: ReadSource;
}) {
  const id = useId();
  const dialog = useCommandDialog(worker, read);

  const levels = SECURITY_LEVELS.slice(
    SECURITY_LEVELS.indexOf(worker.securityLevel),
  );

  const [choice, setChoice] = useState<{
    level: SecurityLevel;
    basis: SecurityLevel;
  }>({ level: worker.securityLevel, basis: worker.securityLevel });

  const level =
    choice.basis === worker.securityLevel && levels.includes(choice.level)
      ? choice.level
      : worker.securityLevel;

  const [alias, setAlias] = useState("");
  const [aliasChoice, setAliasChoice] = useState<AliasChoice>(null);
  const [doNotPublish, setDoNotPublish] = useState(false);

  const typedAlias = normalizesToNothing(alias) ? undefined : alias;
  const rises = level !== worker.securityLevel && isRestricted(level);

  const storedAlias =
    rises && !dialog.latch.held ? worker.publicAlias || null : null;

  const kept =
    storedAlias === null
      ? "other"
      : chosenAlias(storedAlias, aliasChoice, typedAlias);

  const nextAlias =
    kept === "keep" && storedAlias !== null ? storedAlias : typedAlias;

  const confirmation = useAliasConfirmation(nextAlias, level);
  const focusAfterPending = useFocusAfterPending(dialog.latch.pending);

  const clearAliasRefusal = () => {
    confirmation.clear();
    dialog.fields.clear("alias");
  };

  const choose = (next: SecurityLevel) => {
    setChoice({ level: next, basis: worker.securityLevel });
    clearAliasRefusal();
  };

  const body: RestrictBody = { reason: dialog.reason };

  if (level !== worker.securityLevel) {
    body.level = level;
  }

  if (nextAlias !== undefined) {
    body.alias = nextAlias;
  }

  if (confirmation.confirmed) {
    body.aliasIsPseudonym = true;
  }

  if (doNotPublish) {
    body.doNotPublish = true;
  }

  const summary = restrictionSummary(worker, body);

  const needsAlias =
    isRestricted(level) && !body.alias && (rises || !worker.publicAlias);

  const aliasFocus =
    storedAlias !== null && kept !== "other"
      ? `${id}-stored-alias-keep`
      : `${id}-alias`;

  const donorsSee = rises && !dialog.latch.held ? donorSentence(worker) : null;

  let aliasHelp = "Required for a restricted or high-risk worker.";

  if (dialog.latch.held) {
    aliasHelp = "Leave empty to keep the alias that is stored.";
  } else if (worker.publicAlias && !rises) {
    aliasHelp = `Leave empty to keep ${worker.publicAlias}.`;
  }

  const openChange = (next: boolean) => {
    if (next) {
      choose(worker.securityLevel);
      setAlias("");
      setAliasChoice(null);
      setDoNotPublish(false);
    }

    dialog.openChange(next);
  };

  return (
    <ActionDialog
      trigger="Restrict"
      triggerLabel={`Restrict ${worker.displayName}`}
      title={`Restrict ${worker.displayName}`}
      submitLabel={dialog.latch.pending ? "Saving…" : "Restrict"}
      latch={
        summary && dialog.latch.error?.code === "NOTHING_TO_CHANGE"
          ? { ...dialog.latch, error: null }
          : dialog.latch
      }
      heldTitle={CHANGE_UNKNOWN_TITLE}
      open={dialog.open}
      onOpenChange={openChange}
      onSubmit={() => {
        const problems: Problem[] = [
          ...(needsAlias
            ? [
                {
                  field: "alias" as const,
                  message: kept === null ? ALIAS_CHOICE_MISSING : ALIAS_MISSING,
                  focus: aliasFocus,
                },
              ]
            : []),
          ...reasonProblem(dialog.reason, `${id}-reason`),
        ];

        if (!dialog.fields.check(problems)) {
          return;
        }

        dialog
          .send({ kind: "restrict", body }, (refusal) => {
            if (!confirmation.refused(refusal)) {
              return false;
            }

            focusAfterPending.current = aliasFocus;
            dialog.fields.check([
              { field: "alias", message: refusal.message, focus: aliasFocus },
            ]);

            return true;
          })
          .catch(globalThis.reportError);
      }}
    >
      <LevelChoice
        id={`${id}-level`}
        legend={
          dialog.latch.held
            ? "Level"
            : `Level (currently ${LEVEL_LABELS[worker.securityLevel]})`
        }
        levels={levels}
        value={level}
        onChange={choose}
        disabled={dialog.latch.pending}
      />
      {donorsSee ? <p className="text-sm wrap-anywhere">{donorsSee}</p> : null}
      {storedAlias === null ? null : (
        <StoredAliasChoice
          id={`${id}-stored-alias`}
          alias={storedAlias}
          value={kept}
          onChange={(next) => {
            setAliasChoice(next === "keep" ? { keeps: storedAlias } : "other");
            clearAliasRefusal();
          }}
          disabled={dialog.latch.pending}
          error={kept === "other" ? undefined : dialog.fields.errors.alias}
        />
      )}
      {kept === "other" ? (
        <TextField
          id={`${id}-alias`}
          label={
            storedAlias === null ? "Public alias" : "Different public alias"
          }
          value={alias}
          onChange={(next) => {
            setAlias(next);
            clearAliasRefusal();
          }}
          disabled={dialog.latch.pending}
          maxLength={NAME_MAX}
          description={aliasHelp}
          error={dialog.fields.errors.alias}
        />
      ) : null}
      <PseudonymConfirmation
        id={`${id}-pseudonym`}
        confirmation={confirmation}
        disabled={dialog.latch.pending}
      />
      {worker.doNotPublish ? null : (
        <Field orientation="horizontal">
          <Checkbox
            id={`${id}-dnp`}
            checked={doNotPublish}
            disabled={dialog.latch.pending}
            aria-describedby={`${id}-dnp-note`}
            onCheckedChange={(checked) => setDoNotPublish(checked)}
          />
          <FieldContent>
            <FieldLabel htmlFor={`${id}-dnp`}>Do not publish</FieldLabel>
            <FieldDescription id={`${id}-dnp-note`}>
              {DO_NOT_PUBLISH_NOTE}
            </FieldDescription>
          </FieldContent>
        </Field>
      )}
      <RestrictionPreview
        assignmentId={worker.assignmentId}
        change={{
          level: body.level,
          alias: body.alias,
          doNotPublish: body.doNotPublish,
        }}
      />
      <RestrictionEffects />
      <ReasonField
        id={`${id}-reason`}
        value={dialog.reason}
        onChange={dialog.setReason}
        disabled={dialog.latch.pending}
        error={dialog.fields.errors.reason}
      />
      {dialog.latch.held ? null : (
        <p role="status" className="text-sm">
          {summary ??
            "No change selected. A reason alone won’t change these settings."}
        </p>
      )}
    </ActionDialog>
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

  const openChange = (next: boolean) => {
    if (next) {
      setChoice({ level: null, basis: worker.securityLevel });
      setClear(false);
    }

    dialog.openChange(next);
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
      onSubmit={() => {
        const firstLevel = levels[0];

        const problems: Problem[] = [
          ...(level === null && !clear
            ? [
                {
                  field: "level" as const,
                  message: NOTHING_CHOSEN,
                  focus: firstLevel
                    ? `${id}-level-${firstLevel}`
                    : `${id}-clear`,
                },
              ]
            : []),
          ...reasonProblem(dialog.reason, `${id}-reason`),
        ];

        if (!dialog.fields.check(problems)) {
          return;
        }

        const body: LiftBody = { reason: dialog.reason };

        if (level) {
          body.level = level;
        }

        if (clear) {
          body.clearDoNotPublish = true;
        }

        dialog.send({ kind: "lift", body }).catch(globalThis.reportError);
      }}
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
            aria-invalid={
              levels.length === 0 && dialog.fields.errors.level
                ? true
                : undefined
            }
            aria-describedby={
              levels.length === 0 && dialog.fields.errors.level
                ? `${id}-clear-error`
                : undefined
            }
            onCheckedChange={(checked) => {
              setClear(checked);
              dialog.fields.clear("level");
            }}
          />
          <FieldContent>
            <FieldLabel htmlFor={`${id}-clear`}>
              Clear do not publish
            </FieldLabel>
            {levels.length === 0 && dialog.fields.errors.level ? (
              <FieldError id={`${id}-clear-error`}>
                {dialog.fields.errors.level}
              </FieldError>
            ) : null}
          </FieldContent>
        </Field>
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

export function RevealDialog({ worker }: { worker: Worker }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [identity, setIdentity] = useState<OpenedIdentity | null>(null);
  const latch = useLatchedSubmit();
  const fields = useFieldErrors();

  const close = () => {
    setIdentity(null);
    setReason("");
    latch.setError(null);
    fields.reset();
    setOpen(false);
  };

  return (
    <ActionDialog
      trigger="Show legal name"
      triggerLabel={`Show legal name for ${worker.displayName}`}
      title={`Show ${worker.displayName}'s legal name`}
      submitLabel={latch.pending ? "Showing…" : "Show legal name"}
      latch={latch}
      open={open}
      onOpenChange={(next) => (next ? setOpen(true) : close())}
      footer={
        identity ? (
          <Button type="button" onClick={close}>
            Hide
          </Button>
        ) : undefined
      }
      onSubmit={() => {
        if (identity !== null) {
          return;
        }

        if (!fields.check(reasonProblem(reason, `${id}-reason`))) {
          return;
        }

        latch
          .run(async () => {
            const revealed = await revealWorkerIdentity(worker.partyId, reason);

            setIdentity(revealed);
          })
          .catch(globalThis.reportError);
      }}
    >
      {identity ? (
        <div
          data-sentry-block
          className="flex flex-col gap-3 rounded-md border p-3"
        >
          <dl className="flex flex-col gap-2 text-sm">
            <div className="flex flex-col">
              <dt className="text-muted-foreground">Legal name</dt>
              <dd>{identity.legalName}</dd>
            </div>
            <div className="flex flex-col">
              <dt className="text-muted-foreground">Country</dt>
              <dd>{identity.realCountry ?? "None"}</dd>
            </div>
            <div className="flex flex-col">
              <dt className="text-muted-foreground">Location</dt>
              <dd>{identity.preciseLocation ?? "None"}</dd>
            </div>
          </dl>
          {identity.realPhotoAssetId ? (
            <RealPhoto
              assetId={identity.realPhotoAssetId}
              workerName={worker.displayName}
            />
          ) : null}
          <p className="text-xs text-muted-foreground">
            This view is recorded in the audit log.
          </p>
        </div>
      ) : (
        <ReasonField
          id={`${id}-reason`}
          value={reason}
          onChange={(next) => {
            setReason(next);
            fields.clear("reason");
          }}
          disabled={latch.pending}
          error={fields.errors.reason}
        />
      )}
    </ActionDialog>
  );
}

function EntityChoice({
  id,
  entities,
  value,
  onChange,
  disabled,
  error,
}: {
  id: string;
  entities: readonly WorkerLegalEntity[];
  value: string | null;
  onChange: (entity: string) => void;
  disabled: boolean;
  error?: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <p id={`${id}-legend`} className="text-sm font-medium">
        Legal entity
      </p>
      {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
      <RadioGroup
        aria-labelledby={`${id}-legend`}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        disabled={disabled}
        aria-required="true"
        value={value ?? ""}
        onValueChange={(next) => {
          const entity = entities.find((candidate) => candidate.id === next);

          if (entity) {
            onChange(entity.id);
          }
        }}
      >
        {entities.map((entity) => (
          <Field key={entity.id} orientation="horizontal">
            <RadioGroupItem id={`${id}-${entity.id}`} value={entity.id} />
            <FieldContent>
              <FieldLabel htmlFor={`${id}-${entity.id}`}>
                {entity.name}
              </FieldLabel>
            </FieldContent>
          </Field>
        ))}
      </RadioGroup>
    </div>
  );
}

const NEW_WORKER = {
  displayName: "",
  legalName: "",
  realCountry: "",
  preciseLocation: "",
  alias: "",
};

const filled = (value: string) => !normalizesToNothing(value);

export function CreateWorkerDialog({ read }: { read: ReadSource }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(NEW_WORKER);
  const [level, setLevel] = useState<SecurityLevel | null>(null);
  const [chosenEntity, setChosenEntity] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  const latch = useLatchedSubmit(
    useRereadAfterUnknown(WORKERS_QUERY_KEY, read),
  );

  const fields = useFieldErrors();
  const create = useCreateWorker();
  const { tenant } = useMC();
  const entitiesQuery = useWorkerLegalEntities(open, tenant?.id ?? null);
  const listFailed = entitiesQuery.isError;
  const listLoading = !listFailed && entitiesQuery.data === undefined;
  const listError = fields.errors.legalEntityList ?? fields.errors.legalEntity;
  const entities = listFailed ? [] : (entitiesQuery.data ?? []);

  const entity =
    chosenEntity !== null &&
    entities.some((candidate) => candidate.id === chosenEntity)
      ? chosenEntity
      : null;

  const listEmpty = !listLoading && !listFailed && entities.length === 0;

  const entityGone =
    chosenEntity !== null && entity === null && !listLoading && !listFailed;

  const choosesEntity =
    !listEmpty &&
    (entities.length > 1 ||
      chosenEntity !== null ||
      Boolean(fields.errors.legalEntity));

  const firstEntity = entities[0];
  const retryId = `${id}-entities-retry`;

  let entityFocus = `${id}-reason`;

  if (listFailed || listEmpty) {
    entityFocus = retryId;
  } else if (firstEntity) {
    entityFocus = `${id}-entity-${firstEntity.id}`;
  }

  const focusAfterPending = useFocusAfterPending(latch.pending);

  const nextAlias = filled(form.alias) ? form.alias : undefined;
  const confirmation = useAliasConfirmation(nextAlias, level);

  const clearAliasRefusal = () => {
    confirmation.clear();
    fields.clear("alias");
  };

  const reset = () => {
    confirmation.clear();
    setForm(NEW_WORKER);
    setLevel(null);
    setChosenEntity(null);
    setReason("");
    latch.setError(null);
    fields.reset();
  };

  const edit =
    (key: keyof typeof NEW_WORKER, field?: FieldName) => (value: string) => {
      setForm((current) => ({ ...current, [key]: value }));

      if (field) {
        fields.clear(field);
        clearAliasRefusal();
      }
    };

  const needsAlias = isRestricted(level) && nextAlias === undefined;

  let entityArea: ReactNode = (
    <div className="flex flex-col gap-2 text-sm">
      <p className="font-medium">Legal entity</p>
      <p className="text-muted-foreground" role="status">
        {firstEntity?.name}
      </p>
    </div>
  );

  if (listLoading) {
    entityArea = (
      <Field data-invalid={listError ? true : undefined}>
        <p role="status" className="text-sm text-muted-foreground">
          {ENTITIES_LOADING}
        </p>
        {listError ? <FieldError>{listError}</FieldError> : null}
      </Field>
    );
  } else if (listFailed || listEmpty) {
    entityArea = (
      <Field data-invalid={fields.errors.legalEntity ? true : undefined}>
        <div
          role={listFailed ? "alert" : undefined}
          className="flex flex-wrap items-center gap-2 text-sm"
        >
          <span>{listFailed ? ENTITIES_FAILED : ENTITIES_NONE}</span>
          <Button
            id={retryId}
            type="button"
            variant="outline"
            size="sm"
            disabled={entitiesQuery.isFetching}
            aria-describedby={
              fields.errors.legalEntity ? `${id}-entities-error` : undefined
            }
            onClick={() => {
              fields.clear("legalEntity");
              entitiesQuery.refetch().catch(globalThis.reportError);
            }}
          >
            {ENTITIES_RETRY}
          </Button>
        </div>
        {fields.errors.legalEntity ? (
          <FieldError id={`${id}-entities-error`}>
            {fields.errors.legalEntity}
          </FieldError>
        ) : null}
      </Field>
    );
  } else if (choosesEntity) {
    entityArea = (
      <EntityChoice
        id={`${id}-entity`}
        entities={entities}
        value={entity}
        onChange={(next) => {
          setChosenEntity(next);
          fields.clear("legalEntity");
        }}
        disabled={latch.pending}
        error={
          fields.errors.legalEntity ?? (entityGone ? ENTITY_GONE : undefined)
        }
      />
    );
  }

  return (
    <ActionDialog
      trigger="Add worker"
      triggerLabel="Add worker"
      triggerVariant="default"
      title="Add a worker"
      description="The worker has no login. Leave the level unchosen to add them as Standard, waiting for review."
      submitLabel={latch.pending ? "Adding…" : "Add worker"}
      latch={latch}
      heldTitle="Worker may have been added"
      readLabel="Reload worker list"
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          reset();
        }

        setOpen(next);
      }}
      onSubmit={() => {
        const entityProblems: Problem[] = [];

        if (listLoading) {
          entityProblems.push({
            field: "legalEntityList",
            message: ENTITIES_LOADING_PROBLEM,
            focus: `${id}-reason`,
          });
        } else if (listFailed || listEmpty) {
          entityProblems.push({
            field: "legalEntity",
            message: listFailed
              ? ENTITIES_FAILED_PROBLEM
              : ENTITIES_NONE_PROBLEM,
            focus: retryId,
          });
        } else if (choosesEntity && entity === null) {
          entityProblems.push({
            field: "legalEntity",
            message: entityGone ? ENTITY_GONE : ENTITY_MISSING,
            focus: entityFocus,
          });
        }

        const problems: Problem[] = [
          ...(filled(form.displayName)
            ? []
            : [
                {
                  field: "displayName" as const,
                  message: DISPLAY_NAME_MISSING,
                  focus: `${id}-display`,
                },
              ]),
          ...(filled(form.legalName)
            ? []
            : [
                {
                  field: "legalName" as const,
                  message: LEGAL_NAME_MISSING,
                  focus: `${id}-legal`,
                },
              ]),
          ...(needsAlias
            ? [
                {
                  field: "alias" as const,
                  message: ALIAS_MISSING,
                  focus: `${id}-alias`,
                },
              ]
            : []),
          ...reasonProblem(reason, `${id}-reason`),
          ...entityProblems,
        ];

        if (!fields.check(problems)) {
          return;
        }

        const body: CreateWorkerBody = {
          displayName: form.displayName,
          legalName: form.legalName,
          reason,
        };

        if (filled(form.realCountry)) {
          body.realCountry = form.realCountry;
        }

        if (filled(form.preciseLocation)) {
          body.preciseLocation = form.preciseLocation;
        }

        if (level) {
          body.level = level;
        }

        if (nextAlias !== undefined) {
          body.alias = nextAlias;
        }

        if (confirmation.confirmed) {
          body.aliasIsPseudonym = true;
        }

        if (entity !== null) {
          body.legalEntityId = entity;
        }

        latch
          .run(async () => {
            try {
              await create.mutateAsync(body);
            } catch (error) {
              if (
                error instanceof WorkerRequestError &&
                confirmation.refused(error)
              ) {
                focusAfterPending.current = `${id}-alias`;
                fields.check([
                  {
                    field: "alias",
                    message: error.message,
                    focus: focusAfterPending.current,
                  },
                ]);

                return;
              }

              if (
                error instanceof WorkerRequestError &&
                error.code !== null &&
                ENTITY_REFUSALS.has(error.code)
              ) {
                setChosenEntity(null);
                const reread = await entitiesQuery.refetch();
                const shown = reread.isError ? undefined : reread.data?.[0];
                focusAfterPending.current = shown
                  ? `${id}-entity-${shown.id}`
                  : retryId;
                fields.check([
                  {
                    field: "legalEntity",
                    message: error.message,
                    focus: focusAfterPending.current,
                  },
                ]);

                return;
              }

              throw error;
            }

            reset();
            setOpen(false);
          })
          .catch(globalThis.reportError);
      }}
    >
      <div
        className={cn(
          styles.createFields,
          "-mx-1 flex scroll-py-20 flex-col gap-4 overflow-y-auto p-1",
        )}
      >
        <TextField
          id={`${id}-display`}
          label="Display name"
          value={form.displayName}
          onChange={edit("displayName", "displayName")}
          disabled={latch.pending}
          maxLength={NAME_MAX}
          description="The name staff see in Mission Control."
          error={fields.errors.displayName}
          required
        />
        <div data-sentry-block className="flex flex-col gap-4">
          <TextField
            id={`${id}-legal`}
            label="Legal name"
            value={form.legalName}
            onChange={edit("legalName", "legalName")}
            disabled={latch.pending}
            maxLength={NAME_MAX}
            description="Shown again only through Show legal name, which is recorded."
            error={fields.errors.legalName}
            required
          />
          <TextField
            id={`${id}-country`}
            label="Country (optional)"
            value={form.realCountry}
            onChange={edit("realCountry")}
            disabled={latch.pending}
            maxLength={NAME_MAX}
          />
          <TextField
            id={`${id}-location`}
            label="Precise location (optional)"
            value={form.preciseLocation}
            onChange={edit("preciseLocation")}
            disabled={latch.pending}
            maxLength={REASON_MAX}
          />
        </div>
        <LevelChoice
          id={`${id}-level`}
          legend="Security level (optional)"
          levels={SECURITY_LEVELS}
          value={level}
          onChange={(next) => {
            setLevel(next);
            clearAliasRefusal();
          }}
          disabled={latch.pending}
        />
        <TextField
          id={`${id}-alias`}
          label="Public alias"
          value={form.alias}
          onChange={edit("alias", "alias")}
          disabled={latch.pending}
          maxLength={NAME_MAX}
          description="Required for a restricted or high-risk worker."
          error={fields.errors.alias}
        />
        <PseudonymConfirmation
          id={`${id}-pseudonym`}
          confirmation={confirmation}
          disabled={latch.pending}
        />
        <ReasonField
          id={`${id}-reason`}
          value={reason}
          onChange={(next) => {
            setReason(next);
            fields.clear("reason");
          }}
          disabled={latch.pending}
          error={fields.errors.reason}
        />
        <div className="min-h-24 shrink-0 wrap-anywhere">{entityArea}</div>
      </div>
    </ActionDialog>
  );
}

const INVITATIONS_READ: ReadSource<MembershipInvitationSummary[]> = {
  refetch: () =>
    readInvitations()
      .then((data) => ({ isSuccess: true, data }))
      .catch(() => ({ isSuccess: false })),
};

function inviteThing(email: string) {
  return `invite:${email.trim().toLowerCase()}`;
}

function listCannotShowWhoseInvitation(): AccountsFor {
  return () => ({
    explanation:
      "The invitation list cannot show which worker an invitation belongs to. This invitation is still unconfirmed.",
  });
}

export function InviteDialog({ worker }: { worker: Worker }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [reason, setReason] = useState("");
  const [created, setCreated] = useState<WorkerInvitation | null>(null);

  const latch = useLatchedSubmit(
    useRereadAfterUnknown(
      invitationQueryKey(worker.assignmentId),
      INVITATIONS_READ,
    ),
    { thingNow: () => inviteThing(email) },
    listCannotShowWhoseInvitation,
  );

  const fields = useFieldErrors();
  const invite = useInviteWorker(worker.assignmentId);

  const close = () => {
    setEmail("");
    setReason("");
    setCreated(null);
    latch.setError(null);
    fields.reset();
    setOpen(false);
  };

  const mailed = created?.delivery ?? null;
  let title = `Invite ${worker.displayName} to sign in`;

  let description =
    "The worker must sign in with this email address to accept the invitation and access their missionary workspace.";

  if (mailed === "mailed") {
    title = "Invitation sent";
    description =
      "They accept from the email, on the organization’s own address.";
  } else if (mailed === "not-mailed") {
    title = notMailedTitle(created?.reason);
    description = notMailedLine(created?.reason);
  }

  return (
    <ActionDialog
      trigger="Invite to sign in"
      triggerLabel={`Invite to sign in: ${worker.displayName}`}
      title={title}
      description={description}
      submitLabel={latch.pending ? "Creating…" : "Create invitation"}
      latch={latch}
      heldTitle="Invitation may have been created"
      readLabel="Reload invitations"
      open={open}
      onOpenChange={(next) => (next ? setOpen(true) : close())}
      footer={
        mailed ? (
          <Button type="button" onClick={close}>
            Done
          </Button>
        ) : undefined
      }
      onSubmit={() => {
        if (created) {
          return;
        }

        const problems: Problem[] = [
          ...(EMAIL_PATTERN.test(email.trim())
            ? []
            : [
                {
                  field: "email" as const,
                  message: EMAIL_INVALID,
                  focus: `${id}-email`,
                },
              ]),
          ...reasonProblem(reason, `${id}-reason`),
        ];

        if (!fields.check(problems)) {
          return;
        }

        latch
          .run(async () => {
            setCreated(
              await invite.mutateAsync({ email: email.trim(), reason }),
            );
          })
          .catch(globalThis.reportError);
      }}
    >
      <p role="status" className={mailed === "mailed" ? "text-sm" : "sr-only"}>
        {mailed === "mailed"
          ? `We’ve emailed ${created?.invitation.email ?? ""} a link to accept the invitation. It works once, until the invitation expires.`
          : ""}
      </p>
      {mailed === "not-mailed" ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>
            {notMailedSentence(created?.reason)}
          </AlertDescription>
        </Alert>
      ) : null}
      {mailed === null ? (
        <>
          <TextField
            id={`${id}-email`}
            label="E-mail address"
            type="email"
            value={email}
            onChange={(next) => {
              setEmail(next);
              fields.clear("email");
            }}
            disabled={latch.pending}
            maxLength={320}
            error={fields.errors.email}
            required
          />
          <ReasonField
            id={`${id}-reason`}
            value={reason}
            onChange={(next) => {
              setReason(next);
              fields.clear("reason");
            }}
            disabled={latch.pending}
            error={fields.errors.reason}
          />
        </>
      ) : null}
    </ActionDialog>
  );
}
