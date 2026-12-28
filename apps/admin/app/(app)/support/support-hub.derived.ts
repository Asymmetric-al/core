import { foldForSearch } from "@asym/lib/search-text";

import type { SupportTicketListReadModel } from "@asym/api/admin/support/loaders";
import type {
  SupportContact,
  SupportQueueSummary,
  SupportTicket,
  SupportTicketFilter,
  SupportTicketStatus,
} from "./support-hub.types";

export const SUPPORT_TICKET_STATUS_LABELS = {
  open: "Open",
  waiting: "Waiting",
  resolved: "Resolved",
  escalated: "Escalated",
} satisfies Record<SupportTicketStatus, string>;

export function formatSupportRelativeTime(
  input: string,
  nowInput: string | Date = new Date(),
) {
  const diffMs = new Date(nowInput).getTime() - new Date(input).getTime();
  const isFuture = diffMs < 0;
  const minutes = Math.max(1, Math.round(Math.abs(diffMs) / 60_000));

  if (minutes < 60) {
    return isFuture ? `in ${minutes}m` : `${minutes}m ago`;
  }

  const hours = Math.round(minutes / 60);

  if (Math.abs(diffMs) >= 86_400_000) {
    const days = Math.round(Math.abs(diffMs) / 86_400_000);
    const interval = days === 1 ? "1 day" : `${days} days`;

    return isFuture ? `in ${interval}` : `${interval} ago`;
  }

  return isFuture ? `in ${hours}h` : `${hours}h ago`;
}

function needsFollowUp(ticket: SupportTicket): boolean {
  return ticket.status !== "resolved";
}

export function filterSupportTickets(
  tickets: SupportTicket[],
  filter: SupportTicketFilter,
  contacts: SupportContact[] = [],
): SupportTicket[] {
  const search = foldForSearch(filter.search?.trim() ?? "");
  const contactById = new Map(contacts.map((contact) => [contact.id, contact]));

  return tickets.filter((ticket) => {
    if (filter.queueId && ticket.queueId !== filter.queueId) {
      return false;
    }

    if (filter.status && ticket.status !== filter.status) {
      return false;
    }

    if (filter.priority && ticket.priority !== filter.priority) {
      return false;
    }

    if (search) {
      const contact = ticket.contactId
        ? contactById.get(ticket.contactId)
        : undefined;

      const searchable = [
        ticket.subject,
        ticket.summary,
        ticket.assignedTo ?? "",
        contact?.email ??
          ticket.contactEmail ??
          ticket.contactEmailSnapshot ??
          "",
        contact?.name ?? ticket.contactName ?? ticket.contactNameSnapshot ?? "",
        contact?.organization ?? "",
        contact?.relationship ?? "",
        ...ticket.tags,
      ].join(" ");

      return foldForSearch(searchable).includes(search);
    }

    return true;
  });
}

export function deriveSupportQueueSummaries(
  model: SupportTicketListReadModel,
  _nowInput: string | Date = model.generatedAt,
): SupportQueueSummary[] {
  return model.queues.map((queue) => {
    const queueTickets = filterSupportTickets(model.tickets, {
      queueId: queue.id,
    });

    return {
      id: queue.id,
      label: queue.label,
      description: queue.description,
      total: queueTickets.length,
      urgent: queueTickets.filter((ticket) => ticket.priority === "urgent")
        .length,
      needsFollowUp: queueTickets.filter(needsFollowUp).length,
    };
  });
}
