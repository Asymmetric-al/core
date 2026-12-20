import { loadSupportTicketDetail } from "@asym/api/admin/support/loaders";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertTitle,
  AlertDescription,
} from "@asym/ui/components/shadcn/alert";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";

import { shouldRethrowSupportLoadError } from "../../../../../features/support-hub/components/workspace/support-load-error";
import { SupportLoadErrorState } from "../../../../../features/support-hub/components/workspace/SupportLoadErrorState";
import { SupportSubNav } from "../../../../../features/support-hub/components/workspace/SupportSubNav";
import { formatSupportRelativeTime } from "../../support-hub.derived";
import { supportHubRoutes } from "../../support-hub.routes";

import type {
  SupportContact,
  SupportQueue,
  SupportTicket,
} from "@asym/api/admin/support/types";
import type { ReactNode } from "react";

interface SupportTicketDetailPageProps {
  params: Promise<{ id: string }>;
}

function SupportTicketStatusPage({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <PageShell title={title} description={description}>
      <SupportSubNav section="tickets" />
      {children}
    </PageShell>
  );
}

function SupportTicketNotFoundPage({ id }: { id: string }) {
  return (
    <SupportTicketStatusPage
      title="Support ticket not found"
      description="The requested support ticket could not be found."
    >
      <Card className="rounded-3xl">
        <CardHeader>
          <CardTitle>Missing ticket</CardTitle>
          <CardDescription>
            Ticket {id} does not exist in the current Support Hub data set.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ButtonLink
            variant="outline"
            render={
              <Link href={supportHubRoutes.tickets}>Back to tickets</Link>
            }
          />
        </CardContent>
      </Card>
    </SupportTicketStatusPage>
  );
}

export const metadata = { title: "Support ticket" };

function SupportTicketMetrics({
  ticket,
  queue,
  generatedAt,
}: {
  ticket: SupportTicket;
  queue: SupportQueue | undefined;
  generatedAt: string;
}) {
  return (
    <div className="grid grid-cols-2 gap-3 @xl/thread:grid-cols-4">
      {[
        [
          "Status",
          ticket.status.charAt(0).toUpperCase() +
            ticket.status.slice(1).replaceAll("_", " "),
        ],
        [
          "Priority",
          ticket.priority.charAt(0).toUpperCase() + ticket.priority.slice(1),
        ],
        ["Track", queue?.label ?? ticket.queueId],
        [
          "Follow-up",
          ticket.followUpAt
            ? formatSupportRelativeTime(ticket.followUpAt, generatedAt)
            : "Not scheduled",
        ],
      ].map(([label, value]) => (
        <div
          className="min-w-0 rounded-2xl bg-muted p-3 wrap-anywhere"
          key={label}
        >
          <p className="text-xs font-medium text-muted-foreground">{label}</p>
          <p className="mt-1 font-semibold">{value}</p>
        </div>
      ))}
    </div>
  );
}

function SupportTicketContactCard({
  contact,
  ticket,
}: {
  contact: SupportContact | undefined;
  ticket: SupportTicket;
}) {
  const email =
    contact?.email ?? ticket.contactEmail ?? ticket.contactEmailSnapshot;

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Contact context</CardTitle>
        <CardDescription>
          {contact?.relationship ?? "No linked contact"}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2 text-sm text-muted-foreground">
        <p className="font-semibold text-foreground">
          {contact?.name ??
            ticket.contactName ??
            ticket.contactNameSnapshot ??
            "Unknown contact"}
        </p>
        <p>
          {email ? (
            <a
              className="inline-flex max-w-full items-center underline underline-offset-4"
              href={`mailto:${email}`}
            >
              {email}
            </a>
          ) : (
            "No email recorded"
          )}
        </p>
        <p>{contact?.organization}</p>
        <p>{contact?.givingSummary}</p>
      </CardContent>
    </Card>
  );
}

function assignmentMessage(ticket: SupportTicket) {
  if (ticket.assignedToName) {
    return `${ticket.assignedToName} is responsible for the next response.`;
  }

  return ticket.assignedTo
    ? "A teammate is assigned. Name unavailable."
    : "No one is assigned to respond.";
}

export default async function SupportTicketDetailPage({
  params,
}: SupportTicketDetailPageProps) {
  const { id } = await params;
  let model;

  try {
    model = await loadSupportTicketDetail(id);
  } catch (error) {
    if (shouldRethrowSupportLoadError(error)) {
      throw error;
    }

    return (
      <SupportTicketStatusPage
        title="Support ticket unavailable"
        description="This support ticket couldn’t be loaded right now."
      >
        <SupportLoadErrorState
          title="Support ticket couldn’t be loaded"
          description="This support ticket is temporarily unavailable. Try again in a moment."
          actions={
            <ButtonLink
              variant="outline"
              render={
                <Link href={supportHubRoutes.tickets}>Back to tickets</Link>
              }
            />
          }
        />
      </SupportTicketStatusPage>
    );
  }

  const { ticket } = model;

  if (!ticket) {
    return <SupportTicketNotFoundPage id={id} />;
  }

  const contact = ticket.contactId
    ? model.contacts.find((item) => item.id === ticket.contactId)
    : undefined;

  const queue = model.queues.find((item) => item.id === ticket.queueId);

  return (
    <PageShell
      title={ticket.subject}
      description={`${ticket.id} · ${queue?.label ?? ticket.queueId} · ${ticket.status.charAt(0).toUpperCase() + ticket.status.slice(1).replaceAll("_", " ")}`}
      actions={
        <ButtonLink
          variant="outline"
          render={<Link href={supportHubRoutes.tickets}>Back to tickets</Link>}
        />
      }
    >
      <Alert variant="info" className="mb-4">
        <AlertTitle>View only for now</AlertTitle>
        <AlertDescription>
          Status changes, assignment, and replies aren’t available from this
          ticket page yet.
        </AlertDescription>
      </Alert>
      <SupportSubNav section="tickets" />
      <div className="mt-6 grid grid-cols-1 gap-6 wrap-anywhere lg:grid-cols-[minmax(0,1fr)_minmax(16rem,30%)]">
        <Card className="min-w-0 rounded-3xl">
          <CardHeader>
            <CardTitle>Thread summary</CardTitle>
            <CardDescription>{ticket.summary}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="@container/thread">
              <SupportTicketMetrics
                ticket={ticket}
                queue={queue}
                generatedAt={model.generatedAt}
              />
            </div>

            <div className="rounded-2xl border border-border p-4">
              <p className="text-sm font-bold">Latest activity</p>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">
                {assignmentMessage(ticket)} Tags:{" "}
                {ticket.tags.join(", ") || "none"}.
              </p>
            </div>
          </CardContent>
        </Card>

        <aside className="min-w-0 space-y-4">
          <SupportTicketContactCard contact={contact} ticket={ticket} />
        </aside>
      </div>
    </PageShell>
  );
}
