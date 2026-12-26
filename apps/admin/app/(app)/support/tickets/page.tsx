import { loadSupportTicketList } from "@asym/api/admin/support/loaders";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { supportHubReadModel } from "@asym/database/collections/support-workspace";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import {
  Select,
  SelectContent,
  SelectControlLabel,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";

import { SUPPORT_TICKETS_PAGE_META } from "../../../../components/table-page-meta";
import { SupportTicketsTable } from "../../../../features/support-hub/components/tickets/SupportTicketsTable";
import {
  isSupportQueryValidationError,
  shouldRethrowSupportLoadError,
} from "../../../../features/support-hub/components/workspace/support-load-error";
import { SupportLoadErrorState } from "../../../../features/support-hub/components/workspace/SupportLoadErrorState";
import { SupportSubNav } from "../../../../features/support-hub/components/workspace/SupportSubNav";
import {
  SUPPORT_TICKET_STATUS_LABELS,
  deriveSupportQueueSummaries,
} from "../support-hub.derived";
import { supportHubRoutes } from "../support-hub.routes";

interface SupportTicketsPageProps {
  searchParams?: Promise<{
    queueId?: string;
    search?: string;
    status?: string;
  }>;
}

const ticketStatuses: readonly (keyof typeof SUPPORT_TICKET_STATUS_LABELS)[] = [
  "open",
  "waiting",
  "resolved",
  "escalated",
];

function SupportTicketFilterForm({
  params,
  queues,
}: {
  params: { queueId?: string; search?: string; status?: string };
  queues: readonly { id: string; label: string }[];
}) {
  return (
    <form
      role="search"
      aria-label="Filter tickets"
      className="grid grid-cols-2 items-start gap-3 lg:grid-cols-[minmax(0,1fr)_180px_180px_auto]"
    >
      <div className="col-span-2 sm:col-span-1">
        <Label className="sr-only" htmlFor="support-ticket-search">
          Search tickets
        </Label>
        <Input
          defaultValue={params.search ?? ""}
          id="support-ticket-search"
          name="search"
          placeholder="Search tickets"
          type="search"
        />
      </div>
      <div className="col-span-2 min-w-0 sm:col-span-1">
        <Select
          items={[
            { value: "", label: "All tracks" },
            ...queues.map((queue) => ({
              value: queue.id,
              label: queue.label,
            })),
          ]}
          defaultValue={
            queues.some((queue) => queue.id === params.queueId)
              ? params.queueId
              : ""
          }
          id="support-ticket-queue"
          name="queueId"
        >
          <SelectControlLabel className="sr-only">
            Support track
          </SelectControlLabel>
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="">All tracks</SelectItem>
            {queues.map((queue) => (
              <SelectItem key={queue.id} value={queue.id}>
                {queue.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="min-w-0">
        <Select
          items={[
            { value: "", label: "All statuses" },
            ...ticketStatuses.map((status) => ({
              value: status,
              label: SUPPORT_TICKET_STATUS_LABELS[status],
            })),
          ]}
          defaultValue={
            ticketStatuses.some((status) => status === params.status)
              ? params.status
              : ""
          }
          id="support-ticket-status"
          name="status"
        >
          <SelectControlLabel className="sr-only">Status</SelectControlLabel>
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="">All statuses</SelectItem>
            {ticketStatuses.map((status) => (
              <SelectItem key={status} value={status}>
                {SUPPORT_TICKET_STATUS_LABELS[status]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <Button type="submit">Filter</Button>
    </form>
  );
}

function toSearchParams(params: Record<string, string | undefined>) {
  const searchParams = new URLSearchParams();

  for (const [key, value] of Object.entries(params)) {
    if (value) {
      searchParams.set(key, value);
    }
  }

  return searchParams;
}

export default async function SupportTicketsPage({
  searchParams,
}: SupportTicketsPageProps) {
  const params = (await searchParams) ?? {};
  let model;

  try {
    model = await loadSupportTicketList(toSearchParams(params));
  } catch (error) {
    if (isSupportQueryValidationError(error)) {
      return (
        <PageShell
          title={SUPPORT_TICKETS_PAGE_META.title}
          description={SUPPORT_TICKETS_PAGE_META.description}
          density={SUPPORT_TICKETS_PAGE_META.density}
          actions={
            <ButtonLink
              variant="outline"
              render={
                <Link href={supportHubRoutes.tickets}>Reset filters</Link>
              }
            />
          }
        >
          <div className="space-y-4">
            <SupportSubNav section="tickets" />
            <SupportTicketFilterForm
              params={params}
              queues={supportHubReadModel.queues}
            />
            <Alert variant="destructive" role="alert">
              <AlertTitle>Invalid ticket filters</AlertTitle>
              <AlertDescription>
                Check your search text, track, or status filter, or reset
                filters to view all tickets.
              </AlertDescription>
            </Alert>
          </div>
        </PageShell>
      );
    }

    if (shouldRethrowSupportLoadError(error)) {
      throw error;
    }

    return (
      <PageShell
        title={SUPPORT_TICKETS_PAGE_META.title}
        description={SUPPORT_TICKETS_PAGE_META.description}
        density={SUPPORT_TICKETS_PAGE_META.density}
      >
        <div className="space-y-4">
          <SupportSubNav section="tickets" />
          <SupportLoadErrorState
            title="Support tickets couldn’t be loaded"
            description="Support tickets are temporarily unavailable. Try again in a moment."
          />
        </div>
      </PageShell>
    );
  }

  const queueSummaries = deriveSupportQueueSummaries(model);
  const tickets = model.tickets;

  const filtered = Boolean(
    params.search?.trim() || params.queueId || params.status,
  );

  return (
    <PageShell
      title={SUPPORT_TICKETS_PAGE_META.title}
      description={SUPPORT_TICKETS_PAGE_META.description}
      density={SUPPORT_TICKETS_PAGE_META.density}
      actions={
        <ButtonLink
          render={<Link href={supportHubRoutes.newTicket}>New ticket</Link>}
        />
      }
    >
      <div className="space-y-4">
        <SupportSubNav section="tickets" />
        <SupportTicketFilterForm params={params} queues={model.queues} />

        <section
          aria-label={
            filtered ? "Tickets matching filters" : "Tickets by track"
          }
        >
          {filtered ? (
            <p className="mb-2 text-sm text-muted-foreground">
              Tickets matching filters
            </p>
          ) : null}
          <dl className="grid gap-y-2 text-sm sm:grid-cols-3 sm:divide-x">
            {queueSummaries.map((queue) => (
              <div
                key={queue.id}
                className="grid grid-cols-1 content-start items-baseline gap-x-2 sm:px-4 sm:first:pl-0 sm:last:pr-0"
              >
                <dt className="font-medium">{queue.label}</dt>
                <dd className="col-start-2 font-semibold tabular-nums">
                  {queue.total}
                </dd>
                {filtered ? null : (
                  <dd className="col-span-2 text-xs text-muted-foreground">
                    {queue.description}
                  </dd>
                )}
              </div>
            ))}
          </dl>
        </section>
        <SupportTicketsTable
          tickets={tickets}
          queues={model.queues}
          filtered={filtered}
        />
      </div>
    </PageShell>
  );
}

export const metadata = { title: "Support tickets" };
