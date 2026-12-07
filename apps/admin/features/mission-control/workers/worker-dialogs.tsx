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
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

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
  type ReadSource,
} from "../use-reread-after-unknown";
import {
  DO_NOT_PUBLISH_NOTE,
  REASON_GUIDANCE,
  RestrictionEffects,
} from "./worker-display";
import {
  LEVEL_LABELS,
  SECURITY_CHANGE,
  SECURITY_LEVELS,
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
  type CreateWorkerBody,
  type RevealedIdentity,
  type SecurityLevel,
  type Worker,
  type WorkerCommand,
  type WorkerInvitation,
  type WorkerLegalEntity,
} from "./workers-api";

import type { MembershipInvitationSummary } from "@asym/api/admin/members/invitation-answer";

const REASON_MAX = 500;
const FAILURE_TEXT = "Something went wrong. Nothing was changed.";
const REASON_MISSING = "Give a reason.";
const ALIAS_MISSING = "A restricted or high-risk worker needs a public alias.";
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
  | "legalEntityList"
  | "legalEntity";
type Problem = { field: FieldName; message: string; focus: string };

function useFieldErrors() {
  const [errors, setErrors] = useState<Partial<Record<FieldName, string>>>({});
  const check = (problems: Problem[]) => {
    setErrors(
      Object.fromEntries(
        problems.map((problem) => [problem.field, problem.message]),
      ),
    );
    const first = problems[0];
    if (first) document.getElementById(first.focus)?.focus();
    return problems.length === 0;
  };
  const clear = (field: FieldName) =>
    setErrors((current) => {
      if (!(field in current)) return current;
      const next = { ...current };
      delete next[field];
      return next;
    });
  return { errors, check, clear, reset: () => setErrors({}) };
}

const reasonProblem = (reason: string, id: string): Problem[] =>
  normalizesToNothing(reason)
    ? [{ field: "reason", message: REASON_MISSING, focus: id }]
    : [];

function messageOf(error: unknown) {
  return error instanceof WorkerRequestError || isUnknownOutcome(error)
    ? error.message
    : FAILURE_TEXT;
}

type Reread = Pick<
  ReturnType<typeof useRereadAfterUnknown>,
  "afterWriteError" | "held" | "holds" | "write" | "readFailed" | "readAgain"
>;

function useLatchedSubmit(
  reread?: Reread,
  thing: string | (() => string) = WHOLE,
  shownBy?: (thing: string) => (data: unknown) => boolean,
) {
  const inFlightRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<void>) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setPending(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      if (reread && isUnconfirmedWrite(caught)) {
        const written = typeof thing === "string" ? thing : thing();
        reread.afterWriteError(caught, written, shownBy?.(written));
      } else {
        setError(messageOf(caught));
      }
    } finally {
      inFlightRef.current = false;
      setPending(false);
    }
  };
  const write =
    typeof thing !== "string"
      ? reread?.write
      : reread?.held(thing)
        ? reread.holds[thing]
        : undefined;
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

function ReasonField({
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

function ActionDialog({
  trigger,
  triggerLabel,
  triggerVariant = "outline",
  title,
  description,
  submitLabel,
  latch,
  heldTitle,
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
  description?: ReactNode;
  submitLabel: string;
  latch: Latch;
  heldTitle?: string;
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
        if (!next && pending) return;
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
            if (!pending && !held) onSubmit();
          }}
        >
          {children}
          {heldTitle ? (
            <UnconfirmedWriteAlert
              title={heldTitle}
              write={latch.write}
              readFailed={latch.readFailed}
              onReadAgain={latch.readAgain}
            />
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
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
  const latch = useLatchedSubmit(reread, SECURITY_CHANGE);
  const fields = useFieldErrors();
  const command = useWorkerCommand(worker.assignmentId);
  const send = (next: WorkerCommand) =>
    latch.run(async () => {
      await command.mutateAsync(next);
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
          if (level) onChange(level);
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
          : `The level stays ${LEVEL_LABELS[worker.securityLevel]}. Confirming marks it reviewed.`
      }
      submitLabel={dialog.latch.pending ? "Confirming…" : "Confirm level"}
      latch={dialog.latch}
      heldTitle={CHANGE_UNKNOWN_TITLE}
      open={dialog.open}
      onOpenChange={dialog.openChange}
      onSubmit={() => {
        if (!dialog.fields.check(reasonProblem(dialog.reason, `${id}-reason`)))
          return;
        void dialog.send({
          kind: "confirm",
          body: { level: worker.securityLevel, reason: dialog.reason },
        });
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
  const choose = (next: SecurityLevel) =>
    setChoice({ level: next, basis: worker.securityLevel });
  const [alias, setAlias] = useState("");
  const [doNotPublish, setDoNotPublish] = useState(false);
  const needsAlias =
    (level === "restricted" || level === "high_risk") &&
    !worker.publicAlias &&
    normalizesToNothing(alias);
  const openChange = (next: boolean) => {
    if (next) {
      choose(worker.securityLevel);
      setAlias("");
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
      latch={dialog.latch}
      heldTitle={CHANGE_UNKNOWN_TITLE}
      open={dialog.open}
      onOpenChange={openChange}
      onSubmit={() => {
        const problems: Problem[] = [
          ...(needsAlias
            ? [
                {
                  field: "alias" as const,
                  message: ALIAS_MISSING,
                  focus: `${id}-alias`,
                },
              ]
            : []),
          ...reasonProblem(dialog.reason, `${id}-reason`),
        ];
        if (!dialog.fields.check(problems)) return;
        void dialog.send({
          kind: "restrict",
          body: {
            ...(level !== worker.securityLevel ? { level } : {}),
            ...(normalizesToNothing(alias) ? {} : { alias }),
            ...(doNotPublish ? { doNotPublish: true as const } : {}),
            reason: dialog.reason,
          },
        });
      }}
    >
      <LevelChoice
        id={`${id}-level`}
        legend="Level"
        levels={levels}
        value={level}
        onChange={choose}
        disabled={dialog.latch.pending}
      />
      <Field data-invalid={dialog.fields.errors.alias ? true : undefined}>
        <FieldLabel htmlFor={`${id}-alias`}>Public alias</FieldLabel>
        <Input
          id={`${id}-alias`}
          value={alias}
          maxLength={200}
          autoComplete="off"
          disabled={dialog.latch.pending}
          aria-invalid={dialog.fields.errors.alias ? true : undefined}
          aria-describedby={
            dialog.fields.errors.alias
              ? `${id}-alias-help ${id}-alias-error`
              : `${id}-alias-help`
          }
          onChange={(event) => {
            setAlias(event.target.value);
            dialog.fields.clear("alias");
          }}
        />
        <FieldDescription id={`${id}-alias-help`}>
          {dialog.latch.held
            ? "Leave empty to keep the alias that is stored."
            : worker.publicAlias
              ? `Leave empty to keep ${worker.publicAlias}.`
              : "Required for a restricted or high-risk worker."}
        </FieldDescription>
        {dialog.fields.errors.alias ? (
          <FieldError id={`${id}-alias-error`}>
            {dialog.fields.errors.alias}
          </FieldError>
        ) : null}
      </Field>
      {worker.doNotPublish ? null : (
        <Field orientation="horizontal">
          <Checkbox
            id={`${id}-dnp`}
            checked={doNotPublish}
            disabled={dialog.latch.pending}
            aria-describedby={`${id}-dnp-note`}
            onCheckedChange={(checked) => setDoNotPublish(checked === true)}
          />
          <FieldContent>
            <FieldLabel htmlFor={`${id}-dnp`}>Do not publish</FieldLabel>
            <FieldDescription id={`${id}-dnp-note`}>
              {DO_NOT_PUBLISH_NOTE}
            </FieldDescription>
          </FieldContent>
        </Field>
      )}
      <RestrictionEffects />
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
        if (!dialog.fields.check(problems)) return;
        void dialog.send({
          kind: "lift",
          body: {
            ...(level ? { level } : {}),
            ...(clear ? { clearDoNotPublish: true as const } : {}),
            reason: dialog.reason,
          },
        });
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
              setClear(checked === true);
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
  const [identity, setIdentity] = useState<RevealedIdentity | null>(null);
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
        if (identity !== null) return;
        if (!fields.check(reasonProblem(reason, `${id}-reason`))) return;
        void latch.run(async () => {
          const revealed = await revealWorkerIdentity(
            worker.assignmentId,
            reason,
          );
          setIdentity(revealed);
        });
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
      <RadioGroup
        aria-labelledby={`${id}-legend`}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        disabled={disabled}
        aria-required="true"
        value={value ?? ""}
        onValueChange={(next) => {
          const entity = entities.find((candidate) => candidate.id === next);
          if (entity) onChange(entity.id);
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
      {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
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
  const entityFocus =
    listFailed || listEmpty
      ? retryId
      : firstEntity
        ? `${id}-entity-${firstEntity.id}`
        : `${id}-reason`;
  const focusAfterPending = useRef<string | null>(null);
  useEffect(() => {
    if (latch.pending || !focusAfterPending.current) return;
    document.getElementById(focusAfterPending.current)?.focus();
    focusAfterPending.current = null;
  }, [latch.pending]);
  const reset = () => {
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
      if (field) fields.clear(field);
    };
  const needsAlias =
    (level === "restricted" || level === "high_risk") && !filled(form.alias);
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
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        setOpen(next);
      }}
      onSubmit={() => {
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
          ...(listLoading
            ? [
                {
                  field: "legalEntityList" as const,
                  message: ENTITIES_LOADING_PROBLEM,
                  focus: `${id}-reason`,
                },
              ]
            : listFailed || listEmpty
              ? [
                  {
                    field: "legalEntity" as const,
                    message: listFailed
                      ? ENTITIES_FAILED_PROBLEM
                      : ENTITIES_NONE_PROBLEM,
                    focus: retryId,
                  },
                ]
              : choosesEntity && entity === null
                ? [
                    {
                      field: "legalEntity" as const,
                      message: entityGone ? ENTITY_GONE : ENTITY_MISSING,
                      focus: entityFocus,
                    },
                  ]
                : []),
          ...reasonProblem(reason, `${id}-reason`),
        ];
        if (!fields.check(problems)) return;
        const body: CreateWorkerBody = {
          displayName: form.displayName,
          legalName: form.legalName,
          ...(filled(form.realCountry)
            ? { realCountry: form.realCountry }
            : {}),
          ...(filled(form.preciseLocation)
            ? { preciseLocation: form.preciseLocation }
            : {}),
          ...(level ? { level } : {}),
          ...(filled(form.alias) ? { alias: form.alias } : {}),
          ...(entity !== null ? { legalEntityId: entity } : {}),
          reason,
        };
        void latch.run(async () => {
          try {
            await create.mutateAsync(body);
          } catch (caught) {
            if (
              caught instanceof WorkerRequestError &&
              caught.code !== null &&
              ENTITY_REFUSALS.has(caught.code)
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
                  message: caught.message,
                  focus: focusAfterPending.current,
                },
              ]);
              return;
            }
            throw caught;
          }
          reset();
          setOpen(false);
        });
      }}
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
      <div className="-mx-1 h-24 shrink-0 overflow-y-auto px-1 wrap-anywhere">
        {listLoading ? (
          <Field data-invalid={listError ? true : undefined}>
            <p role="status" className="text-sm text-muted-foreground">
              {ENTITIES_LOADING}
            </p>
            {listError ? <FieldError>{listError}</FieldError> : null}
          </Field>
        ) : listFailed || listEmpty ? (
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
                  void entitiesQuery.refetch();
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
        ) : choosesEntity ? (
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
              fields.errors.legalEntity ??
              (entityGone ? ENTITY_GONE : undefined)
            }
          />
        ) : (
          <div className="flex flex-col gap-2 text-sm">
            <p className="font-medium">Legal entity</p>
            <p className="text-muted-foreground" role="status">
              {firstEntity?.name}
            </p>
          </div>
        )}
      </div>
      <LevelChoice
        id={`${id}-level`}
        legend="Security level (optional)"
        levels={SECURITY_LEVELS}
        value={level}
        onChange={(next) => {
          setLevel(next);
          fields.clear("alias");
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
    </ActionDialog>
  );
}

const INVITATIONS_READ: ReadSource<MembershipInvitationSummary[]> = {
  refetch: () =>
    readInvitations().then(
      (data) => ({ isSuccess: true, data }),
      () => ({ isSuccess: false }),
    ),
};

function inviteThing(email: string) {
  return `invite:${email.trim().toLowerCase()}`;
}

function waitingInvitation(
  things: string[],
  invitations: MembershipInvitationSummary[] | undefined,
  made: (invitation: MembershipInvitationSummary) => boolean = () => true,
) {
  return (
    invitations?.find(
      (invitation) =>
        made(invitation) &&
        invitation.status === "issued" &&
        invitation.role === "missionary" &&
        Date.parse(invitation.expires_at) > Date.now() &&
        things.includes(inviteThing(invitation.email)),
    )?.email ?? null
  );
}

function invitationsBefore(): Promise<ReadonlySet<string> | null> {
  return readInvitations().then(
    (invitations) => new Set(invitations.map((invitation) => invitation.id)),
    () => null,
  );
}

export function InviteDialog({ worker }: { worker: Worker }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [reason, setReason] = useState("");
  const [created, setCreated] = useState<WorkerInvitation | null>(null);
  const [waiting, setWaiting] = useState<string | null>(null);
  const before = useRef<ReadonlySet<string> | null>(null);
  const latch = useLatchedSubmit(
    useRereadAfterUnknown(
      invitationQueryKey(worker.assignmentId),
      INVITATIONS_READ,
      (things, invitations) =>
        setWaiting(waitingInvitation(things, invitations)),
    ),
    () => inviteThing(email),
    (thing) => {
      const existing = before.current;
      return (invitations) =>
        existing !== null &&
        waitingInvitation(
          [thing],
          invitations as MembershipInvitationSummary[] | undefined,
          (invitation) => !existing.has(invitation.id),
        ) !== null;
    },
  );
  const fields = useFieldErrors();
  const invite = useInviteWorker(worker.assignmentId);
  const close = () => {
    setEmail("");
    setReason("");
    setCreated(null);
    setWaiting(null);
    latch.setError(null);
    fields.reset();
    setOpen(false);
  };
  const mailed = created?.delivery ?? null;
  return (
    <ActionDialog
      trigger="Invite to sign in"
      triggerLabel={`Invite to sign in: ${worker.displayName}`}
      title={
        waiting
          ? "Invitation already waiting"
          : mailed === "mailed"
            ? "Invitation sent"
            : mailed === "not-mailed"
              ? notMailedTitle(created?.reason)
              : `Invite ${worker.displayName} to sign in`
      }
      description={
        waiting
          ? `An invitation to ${waiting} is already waiting to be accepted.`
          : mailed === "mailed"
            ? "They accept from the email, on the organization’s own address."
            : mailed === "not-mailed"
              ? notMailedLine(created?.reason)
              : "They accept with the account of this address and open their own record, with no claim step."
      }
      submitLabel={latch.pending ? "Creating…" : "Create invitation"}
      latch={latch}
      heldTitle="Invitation may have been created"
      open={open}
      onOpenChange={(next) => (next ? setOpen(true) : close())}
      footer={
        mailed || waiting ? (
          <Button type="button" onClick={close}>
            Done
          </Button>
        ) : undefined
      }
      onSubmit={() => {
        if (created || waiting) return;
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
        if (!fields.check(problems)) return;
        void latch.run(async () => {
          before.current = await invitationsBefore();
          setCreated(await invite.mutateAsync({ email: email.trim(), reason }));
        });
      }}
    >
      <p role="status" className={mailed === "mailed" ? "text-sm" : "sr-only"}>
        {mailed === "mailed"
          ? `We’ve emailed ${created?.invitation.email ?? ""} a link to accept the invitation. It works once, until the invitation expires.`
          : ""}
      </p>
      {waiting || mailed === "mailed" ? null : mailed === "not-mailed" ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>
            {notMailedSentence(created?.reason)}
          </AlertDescription>
        </Alert>
      ) : (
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
      )}
    </ActionDialog>
  );
}
