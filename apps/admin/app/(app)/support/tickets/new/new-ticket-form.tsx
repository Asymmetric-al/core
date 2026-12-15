"use client";

import {
  supportTicketCreatedAnswerSchema,
  supportTicketListAnswerSchema,
} from "@asym/api/admin/support/ticket-answers";
import type { SupportTicketListAnswer } from "@asym/api/admin/support/ticket-answers";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { ownApiFetch } from "@asym/database/own-api";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import {
  Button,
  ButtonLink,
  buttonVariants,
} from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  Select,
  SelectContent,
  SelectControlLabel,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useId, useRef, useState } from "react";
import { z } from "zod";

import { CONVERSATION_PRIORITY_LABELS } from "../../../../../features/support-hub/lib/status-labels";
import { readFormText, runDetached } from "../../../_lib/route-guards";
import { supportHubRoutes } from "../../support-hub.routes";

import type {
  SupportQueue,
  SupportTicketPriority,
} from "@asym/database/collections/support-workspace";

import {
  isUnknownOutcome,
  readRoute,
  writeRoute,
} from "@/features/mission-control/route-answer";
import { READ_FAILED_TOO } from "@/features/mission-control/unconfirmed-write-alert";
import { useRereadAfterUnknown } from "@/features/mission-control/use-reread-after-unknown";
import type { ReadResult } from "@/features/mission-control/use-reread-after-unknown";

interface NewTicketFormProps {
  contacts: {
    email: string;
    id: string;
    name: string;
  }[];
  queues: SupportQueue[];
}

const priorities: SupportTicketPriority[] = ["low", "normal", "high", "urgent"];
const NEW_CONTACT = "new-contact";
const CREATE_REFUSED = "Unable to create support ticket.";

const UNKNOWN_TICKET_CREATE =
  "The ticket may have been created, but its answer couldn’t be read. Check the support tickets before you create it again.";

const TICKETS_UNREAD = "The support tickets couldn’t be read.";
const CREATES_KEY = ["admin", "support", "tickets", "create"] as const;
const CREATE_PREFIX = "create:";
const createAttemptSchema = z.tuple([z.string(), z.string(), z.string()]);

type StoredTicket = SupportTicketListAnswer[number];

interface CreateAttempt {
  subject: string;
  email: string;
  queueId: string;
}

interface CreateTicketPayload {
  contactId?: string;
  contactEmail: string;
  contactName: string;
  priority: string;
  queueId: string;
  subject: string;
  summary: string;
}

function createThing({ subject, email, queueId }: CreateAttempt) {
  return CREATE_PREFIX + JSON.stringify([subject, email, queueId]);
}

function attemptOf(thing: string): CreateAttempt | null {
  if (!thing.startsWith(CREATE_PREFIX)) {
    return null;
  }

  let fields: unknown;

  try {
    fields = JSON.parse(thing.slice(CREATE_PREFIX.length));
  } catch {
    return null;
  }

  const parsed = createAttemptSchema.safeParse(fields);

  if (!parsed.success) {
    return null;
  }

  const [subject, email, queueId] = parsed.data;

  return { subject, email, queueId };
}

function matchesAttempt(ticket: StoredTicket, attempt: CreateAttempt) {
  const email = (ticket.contactEmailSnapshot ?? ticket.contactEmail ?? "")
    .trim()
    .toLowerCase();

  return (
    ticket.subject.trim() === attempt.subject &&
    ticket.queueId === attempt.queueId &&
    email === attempt.email
  );
}

async function readTickets(): Promise<ReadResult<SupportTicketListAnswer>> {
  try {
    const tickets = await readRoute(
      () => ownApiFetch("/api/admin/support/tickets", { method: "GET" }),
      supportTicketListAnswerSchema,
      { refused: TICKETS_UNREAD, unread: TICKETS_UNREAD },
    );

    return { isSuccess: true, data: tickets };
  } catch {
    return { isSuccess: false };
  }
}

const TICKETS_READ = { refetch: readTickets };

export function NewTicketForm({ contacts, queues }: NewTicketFormProps) {
  const pendingActionLabelId = useId();

  const [error, setError] = useState<string | null>(null);

  const [fieldErrors, setFieldErrors] = useState<
    Partial<
      Record<
        | "contact"
        | "contactName"
        | "contactEmail"
        | "subject"
        | "summary"
        | "queueId"
        | "priority",
        string
      >
    >
  >({});

  const [createdId, setCreatedId] = useState("");

  const invalidProps = (field: keyof typeof fieldErrors) => ({
    "aria-invalid": Boolean(fieldErrors[field]),
    "aria-describedby": fieldErrors[field]
      ? `${pendingActionLabelId}-${field}-error`
      : undefined,
  });

  const clearFieldError = (field: keyof typeof fieldErrors) =>
    setFieldErrors((previous) => ({ ...previous, [field]: undefined }));

  const [success, setSuccess] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [found, setFound] = useState<{ ticket: StoredTicket | null } | null>(
    null,
  );

  const creates = useRereadAfterUnknown<SupportTicketListAnswer>(
    CREATES_KEY,
    TICKETS_READ,
    (things, tickets) => {
      const attempt = things.map(attemptOf).find((each) => each !== null);

      if (!attempt || !tickets) {
        return;
      }

      setFound({
        ticket:
          tickets.find((ticket) => matchesAttempt(ticket, attempt)) ?? null,
      });
    },
  );

  const createHeld = creates.unavailable;
  const submissionInFlight = useRef(false);
  const [contactValue, setContactValue] = useState<string | null>(null);
  const typingContact = contacts.length === 0 || contactValue === NEW_CONTACT;
  const [queueValue, setQueueValue] = useState<string | null>(null);

  const [priorityValue, setPriorityValue] =
    useState<SupportTicketPriority>("normal");

  async function handleSubmit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();

    if (submissionInFlight.current || createHeld) {
      return;
    }

    const form = event.currentTarget;
    setError(null);
    setSuccess(null);
    setFound(null);
    setCreatedId("");

    const formData = new FormData(form);
    const contactId = readFormText(formData, "contact");
    const contact = contacts.find((item) => item.id === contactId);

    const contactName = typingContact
      ? readFormText(formData, "contactName").trim()
      : (contact?.name ?? "");

    const contactEmail = typingContact
      ? readFormText(formData, "contactEmail").trim()
      : (contact?.email ?? "");

    const subject = readFormText(formData, "subject").trim();
    const summary = readFormText(formData, "summary").trim();
    const queueId = readFormText(formData, "queueId");
    const priority = readFormText(formData, "priority");

    const missing = {
      contact: typingContact || contact ? undefined : "Choose a contact.",
      contactName:
        typingContact && !contactName ? "Enter a contact name." : undefined,
      contactEmail:
        typingContact && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)
          ? "Enter a valid contact email."
          : undefined,
      subject: subject ? undefined : "Enter a subject.",
      summary: summary ? undefined : "Enter a summary.",
      queueId: queues.some((queue) => queue.id === queueId)
        ? undefined
        : "Choose a support track.",
      priority: priorities.some((value) => value === priority)
        ? undefined
        : "Choose a priority.",
    };

    setFieldErrors(missing);

    if (Object.values(missing).some(Boolean)) {
      return;
    }

    submissionInFlight.current = true;
    setIsSubmitting(true);

    const payload: CreateTicketPayload = typingContact
      ? {
          contactEmail,
          contactName,
          priority,
          queueId,
          subject,
          summary,
        }
      : {
          contactId,
          contactEmail,
          contactName,
          priority,
          queueId,
          subject,
          summary,
        };

    try {
      const ticket = await writeRoute(
        () =>
          ownApiFetch("/api/admin/support/tickets", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          }),
        supportTicketCreatedAnswerSchema,
        { refused: CREATE_REFUSED, unknown: UNKNOWN_TICKET_CREATE },
      );

      setCreatedId(ticket.id.trim());
      setSuccess(`Created ticket ${ticket.id}`.trim());
      form.reset();
    } catch (error_) {
      if (isUnknownOutcome(error_)) {
        creates.afterWriteError(
          error_,
          createThing({
            subject,
            email: contactEmail.trim().toLowerCase(),
            queueId,
          }),
        );
      } else {
        setError(error_ instanceof Error ? error_.message : CREATE_REFUSED);
      }
    } finally {
      submissionInFlight.current = false;
      setIsSubmitting(false);
    }
  }

  let statusAlert: React.ReactNode = null;

  if (creates.write) {
    statusAlert = (
      <Alert variant="warning">
        <AlertTitle>The ticket may have been created</AlertTitle>
        <AlertDescription>
          {creates.write.message}
          {creates.readFailed ? <p>{READ_FAILED_TOO}</p> : null}
          {creates.readFailed ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={creates.readAgain}
            >
              Read again
            </Button>
          ) : null}
          <Link
            href={supportHubRoutes.tickets}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            View tickets
          </Link>
        </AlertDescription>
      </Alert>
    );
  } else if (error) {
    statusAlert = (
      <Alert variant="destructive">
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  }

  let submitButtonLabel = "Create ticket";

  if (isSubmitting) {
    submitButtonLabel = "Creating…";
  } else if (found?.ticket) {
    submitButtonLabel = "Create another anyway";
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        runDetached(handleSubmit(event));
      }}
      onReset={() => {
        setFieldErrors({});
        setContactValue(null);
        setQueueValue(null);
        setPriorityValue("normal");
      }}
    >
      {statusAlert}
      {found ? (
        <Alert>
          <AlertDescription>
            {found.ticket
              ? `A stored ticket matches this one: ${found.ticket.id}.`
              : "No stored ticket matches this one."}
            {found.ticket ? (
              <Link
                href={supportHubRoutes.ticket(found.ticket.id)}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                View ticket
              </Link>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}
      {success ? (
        <Alert>
          <AlertDescription>
            {success}
            {createdId ? (
              <Link
                href={supportHubRoutes.ticket(createdId)}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                View ticket
              </Link>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {contacts.length > 0 ? (
        <Field data-invalid={Boolean(fieldErrors.contact)}>
          <Select
            items={[
              ...contacts.map((contact) => ({
                value: contact.id,
                label: contact.name,
              })),
              { value: NEW_CONTACT, label: "Someone new" },
            ]}
            value={contactValue}
            onValueChange={(value) => {
              clearFieldError("contact");
              clearFieldError("contactName");
              clearFieldError("contactEmail");

              if (value !== null) {
                setContactValue(value);
              }
            }}
            id="support-contact"
            name="contact"
            required
          >
            <SelectControlLabel>Contact</SelectControlLabel>
            <SelectTrigger {...invalidProps("contact")} className="w-full">
              <SelectValue placeholder="Select contact" />
            </SelectTrigger>
            <SelectContent>
              {contacts.map((contact) => (
                <SelectItem key={contact.id} value={contact.id}>
                  {contact.name}
                </SelectItem>
              ))}
              <SelectItem value={NEW_CONTACT}>Someone new</SelectItem>
            </SelectContent>
          </Select>
          <FieldError id={`${pendingActionLabelId}-contact-error`}>
            {fieldErrors.contact}
          </FieldError>
        </Field>
      ) : null}

      {typingContact ? (
        <>
          <Field data-invalid={Boolean(fieldErrors.contactName)}>
            <FieldLabel htmlFor="support-contact-name">Contact name</FieldLabel>
            <Input
              id="support-contact-name"
              name="contactName"
              autoComplete="name"
              required
              {...invalidProps("contactName")}
              onChange={() => clearFieldError("contactName")}
            />
            <FieldError id={`${pendingActionLabelId}-contactName-error`}>
              {fieldErrors.contactName}
            </FieldError>
          </Field>
          <Field data-invalid={Boolean(fieldErrors.contactEmail)}>
            <FieldLabel htmlFor="support-contact-email">
              Contact email
            </FieldLabel>
            <Input
              id="support-contact-email"
              name="contactEmail"
              type="email"
              autoComplete="email"
              required
              {...invalidProps("contactEmail")}
              onChange={() => clearFieldError("contactEmail")}
            />
            <FieldError id={`${pendingActionLabelId}-contactEmail-error`}>
              {fieldErrors.contactEmail}
            </FieldError>
          </Field>
        </>
      ) : null}

      <Field data-invalid={Boolean(fieldErrors.subject)}>
        <FieldLabel htmlFor="support-subject">Subject</FieldLabel>
        <Input
          id="support-subject"
          {...invalidProps("subject")}
          onChange={() => clearFieldError("subject")}
          name="subject"
          placeholder="Briefly describe the support request"
          required
        />
        <FieldError id={`${pendingActionLabelId}-subject-error`}>
          {fieldErrors.subject}
        </FieldError>
      </Field>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field data-invalid={Boolean(fieldErrors.queueId)}>
          <Select
            items={queues.map((queue) => ({
              value: queue.id,
              label: queue.label,
            }))}
            value={queueValue}
            onValueChange={(value) => {
              clearFieldError("queueId");

              if (value !== null) {
                setQueueValue(value);
              }
            }}
            id="support-queue"
            name="queueId"
            required
          >
            <SelectControlLabel>Support track</SelectControlLabel>
            <SelectTrigger {...invalidProps("queueId")} className="w-full">
              <SelectValue placeholder="Select support track" />
            </SelectTrigger>
            <SelectContent>
              {queues.map((queue) => (
                <SelectItem key={queue.id} value={queue.id}>
                  {queue.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldError id={`${pendingActionLabelId}-queueId-error`}>
            {fieldErrors.queueId}
          </FieldError>
        </Field>

        <Field data-invalid={Boolean(fieldErrors.priority)}>
          <Select
            items={priorities.map((priority) => ({
              value: priority,
              label: CONVERSATION_PRIORITY_LABELS[priority],
            }))}
            value={priorityValue}
            onValueChange={(value) => {
              clearFieldError("priority");

              if (value !== null) {
                setPriorityValue(value);
              }
            }}
            id="support-priority"
            name="priority"
            required
          >
            <SelectControlLabel>Priority</SelectControlLabel>
            <SelectTrigger {...invalidProps("priority")} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {priorities.map((priority) => (
                <SelectItem key={priority} value={priority}>
                  {CONVERSATION_PRIORITY_LABELS[priority]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldError id={`${pendingActionLabelId}-priority-error`}>
            {fieldErrors.priority}
          </FieldError>
        </Field>
      </div>

      <Field data-invalid={Boolean(fieldErrors.summary)}>
        <FieldLabel htmlFor="support-summary">Summary</FieldLabel>
        <Textarea
          id="support-summary"
          {...invalidProps("summary")}
          onChange={() => clearFieldError("summary")}
          name="summary"
          placeholder="Describe the request and the next best action."
          required
        />
        <FieldError id={`${pendingActionLabelId}-summary-error`}>
          {fieldErrors.summary}
        </FieldError>
      </Field>

      <div className="flex flex-wrap gap-2">
        <Button
          aria-labelledby={`${pendingActionLabelId}-10`}
          focusableWhenDisabled={isSubmitting}
          disabled={isSubmitting || createHeld}
          type="submit"
        >
          <span id={`${pendingActionLabelId}-10`}>{submitButtonLabel}</span>
        </Button>
        <ButtonLink
          variant="outline"
          render={<Link href={supportHubRoutes.tickets}>Cancel</Link>}
        />
      </div>
    </form>
  );
}
