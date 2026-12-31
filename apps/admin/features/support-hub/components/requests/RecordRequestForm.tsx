"use client";

import type { SupportCover } from "@asym/api/admin/support-hub/answers";
import {
  TenantLink as Link,
  useTenantRouter,
} from "@asym/auth/tenant-navigation";
import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
import { UnsavedChangesGuard } from "@asym/ui/components/primitives/unsaved-changes-guard";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { ExternalLink } from "lucide-react";
import * as React from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";

import type { useSupportInboxCover } from "../../hooks/use-support-inbox-settings";
import { useRecordSupportRequest } from "../../hooks/use-support-mutations";
import {
  isSupportNotFoundError,
  readSupportConflict,
  supportWriteFailure,
} from "../../lib/api-client";
import { REQUEST_CHANNEL_LABELS } from "../../lib/conversation-origin";
import type { RequestChannel } from "../../lib/conversation-origin";
import {
  checkRequest,
  emptyRequest,
  hasTypedRequest,
  UNCOVERED,
} from "../../lib/request-draft";
import type {
  RequestDraft,
  RequestProblems,
  SentRequest,
} from "../../lib/request-draft";
import { NO_NAME } from "../settings/inbox/PeopleChoice";
import { SettingsListState } from "../settings/SettingsListState";
import { useWarnBeforeUnload } from "../../../../app/(app)/settings/editor-parts";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

type Inbox = SupportCover["inboxes"][number];

const CHANNELS: RequestChannel[] = ["phone", "in_person"];
const FAILED = "Couldn’t record this request. Try again.";

const HANDED_OVER =
  "This request was recorded and has left Support Hub since then.";

function ChannelChoice({
  value,
  error,
  readOnly,
  onChange,
}: {
  value: RequestChannel | null;
  error: string | undefined;
  readOnly: boolean;
  onChange: (channel: RequestChannel) => void;
}) {
  const id = React.useId();
  const errorId = `${id}-error`;

  return (
    <FieldSet className="gap-0">
      <FieldLegend variant="label" id={`${id}-legend`}>
        How they asked
      </FieldLegend>
      <RadioGroup
        aria-labelledby={`${id}-legend`}
        aria-describedby={error ? errorId : undefined}
        value={value}
        required
        readOnly={readOnly}
        onValueChange={(next) => {
          const channel = CHANNELS.find((option) => option === next);

          if (channel) {
            onChange(channel);
          }
        }}
      >
        <div className="flex flex-wrap gap-6">
          {CHANNELS.map((channel) => (
            <div key={channel}>
              <Field orientation="horizontal">
                <RadioGroupItem
                  id={`${id}-${channel}`}
                  value={channel}
                  aria-invalid={Boolean(error)}
                />
                <FieldLabel htmlFor={`${id}-${channel}`}>
                  {REQUEST_CHANNEL_LABELS[channel]}
                </FieldLabel>
              </Field>
            </div>
          ))}
        </div>
      </RadioGroup>
      {error ? (
        <FieldError id={errorId} className="mt-3">
          {error}
        </FieldError>
      ) : null}
    </FieldSet>
  );
}

function lookedAfterBy(people: Inbox["people"]) {
  const names = people.map(({ name }) => name ?? NO_NAME);

  return `Looked after by ${new Intl.ListFormat("en").format(names)}.`;
}

function CoverNextStep({
  id,
  hasAnother,
  isAdministrator,
}: {
  id: string;
  hasAnother: boolean;
  isAdministrator: boolean;
}) {
  const settle = isAdministrator
    ? "choose who covers it"
    : "ask an administrator to choose who covers it";

  return (
    <div className="flex flex-col items-start gap-1 text-sm">
      <p id={id} className="text-muted-foreground">
        {hasAnother ? `Choose another one, or ${settle}.` : `Please ${settle}.`}{" "}
        What you wrote stays here.
      </p>
      {isAdministrator ? (
        <Link
          href="/support/settings/inbox"
          target="_blank"
          rel="noreferrer"
          className={buttonVariants({ variant: "link" })}
        >
          Choose who covers it
          <span className="sr-only"> (opens in a new tab)</span>
          <ExternalLink aria-hidden="true" />
        </Link>
      ) : null}
    </div>
  );
}

function InboxChoice({
  inboxes,
  isAdministrator,
  value,
  error,
  readOnly,
  onChange,
}: {
  inboxes: Inbox[];
  isAdministrator: boolean;
  value: string | null;
  error: string | undefined;
  readOnly: boolean;
  onChange: (inboxId: string) => void;
}) {
  const id = React.useId();
  const fieldRef = React.useRef<HTMLButtonElement | null>(null);
  const chosen = inboxes.find((inbox) => inbox.id === value);
  const isUncovered = chosen?.people.length === 0;
  const wasUncovered = React.useRef(isUncovered);
  let about: string | null = null;

  React.useEffect(() => {
    if (
      wasUncovered.current &&
      !isUncovered &&
      document.activeElement === document.body
    ) {
      fieldRef.current?.focus();
    }

    wasUncovered.current = isUncovered;
  }, [isUncovered]);

  if (chosen) {
    about = isUncovered ? UNCOVERED : lookedAfterBy(chosen.people);
  }

  return (
    <Field>
      <FieldLabel htmlFor={id}>Inbox</FieldLabel>
      <Select
        wrapLabels
        items={inboxes.map((inbox) => ({ value: inbox.id, label: inbox.name }))}
        value={value}
        required
        readOnly={readOnly}
        onValueChange={(next) => {
          if (next) {
            onChange(next);
          }
        }}
      >
        <div className="sm:max-w-sm">
          <SelectTrigger
            ref={fieldRef}
            id={id}
            className="w-full"
            aria-invalid={Boolean(error)}
            aria-describedby={
              isUncovered ? `${id}-about ${id}-next` : `${id}-about`
            }
          >
            <SelectValue placeholder="Choose an inbox" />
          </SelectTrigger>
        </div>
        <SelectContent>
          {inboxes.map((inbox) => (
            <SelectItem key={inbox.id} value={inbox.id}>
              {inbox.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {error ? (
        <FieldError id={`${id}-about`}>{error}</FieldError>
      ) : (
        <p
          id={`${id}-about`}
          aria-live="polite"
          className="text-sm text-muted-foreground"
        >
          {about}
        </p>
      )}
      {isUncovered ? (
        <CoverNextStep
          id={`${id}-next`}
          hasAnother={inboxes.some(({ people }) => people.length > 0)}
          isAdministrator={isAdministrator}
        />
      ) : null}
    </Field>
  );
}

export function RecordRequestForm({
  cover,
}: {
  cover: ReturnType<typeof useSupportInboxCover>;
}) {
  const inboxes = cover.data?.inboxes ?? [];
  const router = useTenantRouter();
  const formRef = React.useRef<HTMLFormElement | null>(null);
  const requestId = React.useRef<string | null>(null);
  const [problems, setProblems] = React.useState<RequestProblems>({});
  const [failure, setFailure] = React.useState<string | null>(null);

  const [unconfirmed, setUnconfirmed] = React.useState<SentRequest | null>(
    null,
  );

  const newDraft = () =>
    emptyRequest(inboxes.length === 1 ? (inboxes[0]?.id ?? null) : null);

  const [draft, setDraft] = React.useState<RequestDraft>(newDraft);

  const startAnew = () => {
    requestId.current = null;
    setDraft(newDraft());
    setProblems({});
    setFailure(null);
    setUnconfirmed(null);
  };

  const record = useRecordSupportRequest(startAnew);

  const inbox = inboxes.find(({ id }) => id === draft.inboxId);
  const inboxId = inbox?.id ?? null;
  const isCovered = inbox !== undefined && inbox.people.length > 0;
  const [wasCovered, setWasCovered] = React.useState(isCovered);

  if (wasCovered !== isCovered) {
    setWasCovered(isCovered);

    if (isCovered && failure === UNCOVERED) {
      setFailure(null);
    }
  }

  const isLocked = record.isPending || unconfirmed !== null;
  const holdsWork = hasTypedRequest(draft);
  useWarnBeforeUnload(holdsWork);

  const change = (next: Partial<RequestDraft>) => {
    setDraft((current) => ({ ...current, ...next }));
    setProblems((current) => ({
      ...current,
      ...Object.fromEntries(
        Object.keys(next).map((field) => [field, undefined]),
      ),
    }));
    setFailure(null);
  };

  const refuse = (error: Error, request: SentRequest) => {
    if (unconfirmed && isSupportNotFoundError(error)) {
      startAnew();
      toast.info(HANDED_OVER);

      return;
    }

    const isUnknown = isUnknownOutcome(error);
    const conflict = readSupportConflict(error);
    const mayBeRecorded = isUnknown || (unconfirmed && conflict === null);

    const reason =
      conflict === "request_inbox_uncovered"
        ? UNCOVERED
        : supportWriteFailure(error, FAILED);

    setUnconfirmed(mayBeRecorded ? request : null);
    setFailure(isUnknown ? null : reason);
  };

  const send = (request: SentRequest) =>
    record.mutate(request, {
      onSuccess: ({ conversationId }) => {
        toast.success("Request recorded. No email was sent.");
        router.push(`/support?id=${encodeURIComponent(conversationId)}`);
      },
      onError: refuse,
    });

  const submit = () => {
    if (record.isPending) {
      return;
    }

    if (unconfirmed) {
      send(unconfirmed);

      return;
    }

    const covered = new Set(
      inboxes.flatMap(({ id, people }) => (people.length > 0 ? id : [])),
    );

    const check = checkRequest({ ...draft, inboxId }, covered, new Date());

    if (check.problems) {
      flushSync(() => setProblems(check.problems));
      formRef.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();

      return;
    }

    requestId.current ??= crypto.randomUUID();
    send({ ...check.request, requestId: requestId.current });
  };

  let action = "Record request";

  if (record.isPending) {
    action = "Recording…";
  } else if (unconfirmed) {
    action = "Send again";
  }

  return (
    <form
      ref={formRef}
      noValidate
      className="flex max-w-2xl flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <ChannelChoice
        value={draft.channel}
        error={problems.channel}
        readOnly={isLocked}
        onChange={(channel) => change({ channel })}
      />
      <LabeledField label="What it is about" error={problems.title}>
        <Input
          value={draft.title}
          required
          autoComplete="off"
          readOnly={isLocked}
          onChange={(event) => change({ title: event.target.value })}
        />
      </LabeledField>
      <LabeledField
        label="What they asked for"
        description="In your own words. Only staff see it."
        error={problems.account}
      >
        <Textarea
          value={draft.account}
          required
          rows={6}
          readOnly={isLocked}
          onChange={(event) => change({ account: event.target.value })}
        />
      </LabeledField>
      <LabeledField
        label="Who asked (optional)"
        description="Leave it empty if they gave no name."
        error={problems.personName}
      >
        <Input
          value={draft.personName}
          autoComplete="off"
          readOnly={isLocked}
          onChange={(event) => change({ personName: event.target.value })}
        />
      </LabeledField>
      <LabeledField
        label="How to reach them (optional)"
        description="A phone number, or whatever they told you. Nothing is sent to it."
        error={problems.callback}
      >
        <Input
          value={draft.callback}
          autoComplete="off"
          readOnly={isLocked}
          onChange={(event) => change({ callback: event.target.value })}
        />
      </LabeledField>
      <div
        role="group"
        aria-label="When they asked"
        className="grid gap-x-4 gap-y-2 sm:max-w-sm sm:grid-cols-2"
      >
        <LabeledField
          label="Day they asked (optional)"
          description="Leave it empty if you don’t know."
          error={problems.day}
        >
          <Input
            type="date"
            value={draft.day}
            readOnly={isLocked}
            onChange={(event) => change({ day: event.target.value })}
          />
        </LabeledField>
        <LabeledField
          label="Time (optional)"
          description={
            draft.time
              ? `In your time zone, ${new Intl.DateTimeFormat().resolvedOptions().timeZone}.`
              : undefined
          }
          error={problems.time}
        >
          <Input
            type="time"
            value={draft.time}
            readOnly={isLocked}
            onChange={(event) =>
              change({ time: event.target.value, day: draft.day })
            }
          />
        </LabeledField>
      </div>
      {cover.data ? (
        <InboxChoice
          inboxes={inboxes}
          isAdministrator={cover.data.staff !== null}
          value={inboxId}
          error={isCovered ? undefined : problems.inboxId}
          readOnly={isLocked}
          onChange={(next) => change({ inboxId: next })}
        />
      ) : (
        <SettingsListState
          noun="the inboxes"
          isLoading={cover.isLoading}
          isError={cover.isError}
          itemCount={0}
          onRetry={cover.refetch}
        >
          {null}
        </SettingsListState>
      )}
      {unconfirmed ? (
        <Alert variant="warning" role="status">
          <AlertTitle>Your request isn’t confirmed</AlertTitle>
          <AlertDescription>
            {failure ? <p>{failure}</p> : null}
            <p>
              It may have been recorded already. Send it again to find out: it
              is only recorded once.
            </p>
          </AlertDescription>
        </Alert>
      ) : null}
      {failure && !unconfirmed ? (
        <Alert variant="destructive">
          <AlertTitle>Nothing new was recorded</AlertTitle>
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-col items-start gap-2">
        <Button
          type="submit"
          disabled={record.isPending || (!cover.data && !unconfirmed)}
          focusableWhenDisabled
        >
          {action}
        </Button>
        <p className="text-sm text-muted-foreground">
          No email will be sent to the requester.
        </p>
      </div>
      <UnsavedChangesGuard
        when={holdsWork}
        description={
          isLocked
            ? "This request may have been recorded already. What you wrote here will be lost."
            : "This request isn’t recorded, and what you wrote will be lost."
        }
        follow={(href) => router.push(href)}
        onDiscard={startAnew}
      />
    </form>
  );
}
