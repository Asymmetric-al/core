"use client";

import type {
  SupportAddressPath,
  SupportAddressSetup,
  SupportMailService,
} from "@asym/api/admin/support-hub/address-setup-answers";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldDescription,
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
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode, Ref, RefObject } from "react";
import { flushSync } from "react-dom";

import type { RepeatableCommand } from "../../hooks/use-repeatable-command";
import {
  inboxesFor,
  MAIL_SERVICES,
  missingParts,
  otherPath,
  refusedField,
  withInbox,
} from "../../lib/address-draft";
import type {
  AddressDraft,
  AddressField,
  AddressInbox,
  AddressProblems,
  SaveAddressSetup,
} from "../../lib/address-draft";
import {
  readAddressRefusal,
  readWrongAddress,
} from "../../lib/address-refusal";
import type { AddressRefusal } from "../../lib/address-refusal";
import { INBOX_SETTINGS, setupHref } from "../../lib/address-links";
import { CommandNotice } from "./CommandNotice";

const SERVICES: SupportMailService[] = ["google", "microsoft", "other"];

const WORDS: Record<
  SupportAddressPath,
  { label: string; about: string; other: string; switched: string }
> = {
  existing: {
    label: "Address people write to",
    about:
      "For example, care@example.org. If this mailbox also gets private mail, use a new address instead.",
    other: "Use a new address instead",
    switched: "You’re connecting an existing address now.",
  },
  new: {
    label: "New address",
    about:
      "For example, care@support.example.org. Use a separate part of your domain, such as support.example.org, so that your other mail stays as it is. This isn’t a mailbox to sign in to: its mail opens in Support.",
    other: "Use an existing address instead",
    switched: "You’re setting up a new address now.",
  },
};

const OWN_ADDRESS = "This inbox already has this address.";

const inboxLabel = ({ name, address }: AddressInbox) =>
  address === null ? name : `${name} (${address})`;

function InboxField({
  ref,
  inboxes,
  value,
  error,
  readOnly,
  onChange,
}: {
  ref: Ref<HTMLButtonElement>;
  inboxes: AddressInbox[];
  value: string | null;
  error: string | undefined;
  readOnly: boolean;
  onChange: (inboxId: string) => void;
}) {
  const id = useId();

  return (
    <Field>
      <FieldLabel htmlFor={id}>Inbox</FieldLabel>
      <Select
        wrapLabels
        items={inboxes.map((inbox) => ({
          value: inbox.id,
          label: inboxLabel(inbox),
        }))}
        value={value}
        readOnly={readOnly}
        onValueChange={(next) => {
          if (next) {
            onChange(next);
          }
        }}
      >
        <div className="sm:max-w-sm">
          <SelectTrigger
            ref={ref}
            id={id}
            className="w-full"
            aria-invalid={Boolean(error)}
            aria-describedby={`${id}-about`}
          >
            <SelectValue placeholder="Choose an inbox" />
          </SelectTrigger>
        </div>
        <SelectContent>
          {inboxes.map((inbox) => (
            <SelectItem key={inbox.id} value={inbox.id}>
              {inboxLabel(inbox)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {error ? (
        <FieldError id={`${id}-about`}>{error}</FieldError>
      ) : (
        <FieldDescription id={`${id}-about`}>
          The people who cover this inbox read and answer its mail.
        </FieldDescription>
      )}
    </Field>
  );
}

function MailServiceField({
  ref,
  value,
  error,
  readOnly,
  onChange,
}: {
  ref: Ref<HTMLSpanElement>;
  value: SupportMailService | null;
  error: string | undefined;
  readOnly: boolean;
  onChange: (service: SupportMailService) => void;
}) {
  const id = useId();

  return (
    <FieldSet className="gap-3">
      <FieldLegend variant="label" id={`${id}-legend`} className="mb-0">
        Who runs this mailbox today?
      </FieldLegend>
      <RadioGroup
        aria-labelledby={`${id}-legend`}
        aria-describedby={error ? `${id}-error` : undefined}
        value={value}
        readOnly={readOnly}
        onValueChange={(next) => {
          const service = SERVICES.find((option) => option === next);

          if (service) {
            onChange(service);
          }
        }}
      >
        {SERVICES.map((service) => (
          <Field key={service} orientation="horizontal">
            <RadioGroupItem
              ref={service === "google" ? ref : undefined}
              id={`${id}-${service}`}
              value={service}
              aria-invalid={Boolean(error)}
            />
            <FieldLabel htmlFor={`${id}-${service}`}>
              {MAIL_SERVICES[service]}
            </FieldLabel>
          </Field>
        ))}
      </RadioGroup>
      {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
    </FieldSet>
  );
}

function WhereItIs({
  refusal,
  inboxes,
}: {
  refusal: AddressRefusal;
  inboxes: readonly AddressInbox[];
}) {
  if (refusal.setupId) {
    return (
      <ButtonLink
        variant="link"
        size="sm"
        className="self-start"
        render={<Link href={setupHref(refusal.setupId)} />}
      >
        Open that setup
      </ButtonLink>
    );
  }

  const inbox = inboxes.find(({ id }) => id === refusal.inboxId);

  return inbox ? (
    <ButtonLink
      variant="link"
      size="multiline"
      className="self-start"
      render={
        <Link
          href={
            inbox.activeSetupId
              ? setupHref(inbox.activeSetupId, "settings")
              : INBOX_SETTINGS
          }
        />
      }
    >
      {`Open the ${inbox.name} inbox`}
    </ButtonLink>
  ) : null;
}

const focusFirstProblem = (form: HTMLElement | null) =>
  form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();

const GO_TO = [
  ["inbox", "Go to the inbox"],
  ["address", "Go to the address"],
  ["mailService", "Go to the mail service"],
] as const;

function MissingFields({
  fields,
  problems,
}: {
  fields: Record<AddressField, RefObject<HTMLElement | null>>;
  problems: AddressProblems;
}) {
  const missing = GO_TO.filter(([name]) => problems[name]);

  if (missing.length < 2) {
    return null;
  }

  return (
    <Alert variant="destructive">
      <AlertTitle>Complete these fields to continue</AlertTitle>
      <AlertDescription>
        {missing.map(([name, label]) => (
          <Button
            key={name}
            type="button"
            variant="link"
            size="sm"
            onClick={() => fields[name].current?.focus()}
          >
            {label}
          </Button>
        ))}
      </AlertDescription>
    </Alert>
  );
}

const isAtField = (error: Error | null) =>
  refusedField(readAddressRefusal(error)) !== null ||
  readWrongAddress(error) !== null;

export type FormStart = "inbox" | "new-inbox" | null;

export function AddressForm({
  asksMailService = true,
  draft,
  inboxes,
  isOff = false,
  notice,
  onAddInbox,
  onChange,
  onSave,
  onSwitch,
  path,
  command,
  saved,
  startsAt,
}: {
  asksMailService?: boolean;
  draft: AddressDraft;
  inboxes: readonly AddressInbox[];
  isOff?: boolean;
  notice?: ReactNode;
  onAddInbox: () => void;
  onChange: (change: Partial<AddressDraft>) => void;
  onSave: (input: SaveAddressSetup, leaves: boolean) => void;
  onSwitch: () => void;
  path: SupportAddressPath;
  command: Omit<RepeatableCommand<SaveAddressSetup>, "run">;
  saved: Pick<SupportAddressSetup, "id" | "revision"> | null;
  startsAt: FormStart;
}) {
  const form = useRef<HTMLFormElement>(null);
  const inboxField = useRef<HTMLButtonElement>(null);
  const addressField = useRef<HTMLInputElement>(null);
  const serviceField = useRef<HTMLSpanElement>(null);
  const newInbox = useRef<HTMLButtonElement>(null);
  const [problems, setProblems] = useState<AddressProblems>({});
  const [leaves, setLeaves] = useState(false);
  const announce = useStatusAnnouncer();

  useEffect(() => {
    const field = startsAt === "inbox" ? inboxField : newInbox;

    if (startsAt !== null) {
      field.current?.focus();
    }
  }, [startsAt]);

  const { error, isLocked, isPending, isUnconfirmed } = command;
  const refusal = readAddressRefusal(error);
  const field = refusedField(refusal);
  const wrongAddress = readWrongAddress(error);
  const refused = field === null ? undefined : error?.message;

  useEffect(() => {
    if (isAtField(error)) {
      focusFirstProblem(form.current);
    }
  }, [error]);

  const offered = inboxesFor(path, inboxes);
  const inbox = offered.find(({ id }) => id === draft.inboxId);
  const ownAddress = path === "existing" ? (inbox?.address ?? null) : null;
  const words = WORDS[path];
  const isReadOnly = isLocked || isOff;

  const change = (next: Partial<AddressDraft>) => {
    onChange(next);
    setProblems((current) => ({
      ...current,
      ...(next.inboxId && { inbox: undefined }),
      ...(next[path]?.trim() && { address: undefined }),
      ...(next.mailService && { mailService: undefined }),
    }));
    command.forget();
  };

  const send = (thenLeaves: boolean) => {
    if (isPending) {
      return;
    }

    if (isUnconfirmed) {
      command.sendAgain();

      return;
    }

    const input: SaveAddressSetup = {
      setupId: saved?.id ?? null,
      expectedRevision: saved?.revision ?? null,
      inboxId: inbox?.id ?? null,
      path,
      publicAddress: draft[path].trim() || null,
      mailService: path === "existing" ? draft.mailService : null,
    };

    const missing = thenLeaves ? {} : missingParts(input, asksMailService);
    flushSync(() => setProblems(missing));

    if (Object.keys(missing).length > 0) {
      focusFirstProblem(form.current);

      return;
    }

    setLeaves(thenLeaves);
    onSave(input, thenLeaves);
  };

  const wordsOf = (thenLeaves: boolean, usual: string) => {
    if (leaves !== thenLeaves || !isLocked) {
      return usual;
    }

    return isPending ? "Saving…" : "Send again";
  };

  return (
    <form
      ref={form}
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        send(false);
      }}
    >
      <MissingFields
        problems={problems}
        fields={{
          inbox: inboxField,
          address: addressField,
          mailService: serviceField,
        }}
      />
      <div className="flex flex-col gap-2">
        <InboxField
          ref={inboxField}
          inboxes={offered}
          value={inbox?.id ?? null}
          error={problems.inbox ?? (field === "inbox" ? refused : undefined)}
          readOnly={isReadOnly}
          onChange={(inboxId) => change(withInbox(draft, inboxes, inboxId))}
        />
        {refusal && field === "inbox" ? (
          <WhereItIs refusal={refusal} inboxes={inboxes} />
        ) : null}
        <Button
          ref={newInbox}
          type="button"
          variant="link"
          size="sm"
          className="self-start"
          disabled={isReadOnly}
          focusableWhenDisabled
          onClick={onAddInbox}
        >
          Add a new inbox
        </Button>
      </div>
      <div className="flex flex-col gap-2">
        <LabeledField
          className="sm:max-w-lg"
          label={words.label}
          description={ownAddress === null ? words.about : OWN_ADDRESS}
          error={
            problems.address ??
            wrongAddress ??
            (field === "address" ? refused : undefined)
          }
        >
          <Input
            ref={addressField}
            type="text"
            inputMode="email"
            dir="ltr"
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            value={draft[path]}
            readOnly={isReadOnly || ownAddress !== null}
            onChange={(event) => change({ [path]: event.target.value })}
          />
        </LabeledField>
        {refusal && field === "address" ? (
          <WhereItIs refusal={refusal} inboxes={inboxes} />
        ) : null}
      </div>
      {path === "existing" && asksMailService ? (
        <MailServiceField
          ref={serviceField}
          value={draft.mailService}
          error={problems.mailService}
          readOnly={isReadOnly}
          onChange={(mailService) => change({ mailService })}
        />
      ) : null}
      {field === null && wrongAddress === null ? (
        <CommandNotice command={command} title="This isn’t saved" />
      ) : null}
      {notice}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          disabled={isPending || isOff || (isUnconfirmed && leaves)}
          focusableWhenDisabled
        >
          {wordsOf(false, "Continue")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={isPending || isOff || (isUnconfirmed && !leaves)}
          focusableWhenDisabled
          onClick={() => send(true)}
        >
          {wordsOf(true, "Save and leave")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={isReadOnly}
          focusableWhenDisabled
          onClick={() => {
            setProblems({});
            command.forget();
            onSwitch();
            announce(WORDS[otherPath(path)].switched);
          }}
        >
          {words.other}
        </Button>
      </div>
    </form>
  );
}
