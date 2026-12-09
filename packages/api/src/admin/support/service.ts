import { randomUUID } from "node:crypto";

import { supportHubReadModel } from "@asym/database/collections/support-workspace";
import { z } from "zod";

import { ApiHttpError } from "../../shared/http-errors";

import type {
  CreateSupportTicketInput,
  SupportHubReadModel,
  SupportContact,
  SupportTicket,
  SupportTicketListParams,
} from "./types";
import type { RequestSessionClient } from "../../shared/request-session-client";

export type SupportSupabaseClient = Pick<RequestSessionClient, "from" | "rpc">;

type SupportTicketRow = {
  id: string;
  public_id: string;
  tenant_id: string;
  contact_id: string | null;
  contact_name_snapshot: string | null;
  contact_email_snapshot: string | null;
  created_by: string;
  assigned_to_profile_id: string | null;
  queue_id: SupportTicket["queueId"];
  status: SupportTicket["status"];
  priority: SupportTicket["priority"];
  channel: SupportTicket["channel"];
  subject: string;
  summary: string;
  tags: string[] | null;
  follow_up_at: string | null;
  created_at: string;
  updated_at: string;
};

type SupportContactRow = {
  id: string;
  name: string;
  email: string;
  relationship: string;
  organization: string | null;
  last_seen_at: string | null;
  giving_summary: string | null;
};

function escapeSearchTerm(value: string) {
  return value.replace(/[%(),]/g, " ").trim();
}

function isMissingSupportTableError(error: {
  code?: string;
  message?: string;
}) {
  const message = error.message ?? "";
  const lowerMessage = message.toLowerCase();
  const mentionsSupportTable =
    /\b(?:public\.)?support_(?:contacts|tickets)\b/i.test(message);
  const hasMissingTableCode =
    error.code === "PGRST205" || error.code === "42P01";
  const hasMissingTableMessage =
    lowerMessage.includes("schema cache") ||
    lowerMessage.includes("does not exist") ||
    lowerMessage.includes("undefined_table") ||
    lowerMessage.includes("could not find the table") ||
    lowerMessage.includes("relation");

  return (
    mentionsSupportTable && (hasMissingTableCode || hasMissingTableMessage)
  );
}

function createSupportTicketPublicId() {
  const randomSuffix = randomUUID()
    .replaceAll("-", "")
    .slice(0, 12)
    .toUpperCase();

  return `SUP-${Date.now()}-${randomSuffix}`;
}

function mapTicketRow(row: SupportTicketRow): SupportTicket {
  return {
    id: row.public_id,
    subject: row.subject,
    contactId: row.contact_id ?? undefined,
    contactEmail: row.contact_email_snapshot ?? undefined,
    contactEmailSnapshot: row.contact_email_snapshot ?? undefined,
    contactName: row.contact_name_snapshot ?? undefined,
    contactNameSnapshot: row.contact_name_snapshot ?? undefined,
    queueId: row.queue_id,
    status: row.status,
    priority: row.priority,
    channel: row.channel,
    followUpAt: row.follow_up_at ?? undefined,
    updatedAt: row.updated_at,
    summary: row.summary,
    tags: row.tags ?? [],
    assignedTo: row.assigned_to_profile_id ?? undefined,
  };
}

function mapContactRow(row: SupportContactRow): SupportContact {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    relationship: row.relationship,
    organization: row.organization ?? undefined,
    lastSeenAt: row.last_seen_at ?? "",
    givingSummary: row.giving_summary ?? undefined,
  };
}

export async function getSupportSummary(
  supabase: SupportSupabaseClient,
  tenantId: string,
): Promise<SupportHubReadModel> {
  const [metadata, tickets] = await Promise.all([
    getSupportMetadata(supabase, tenantId),
    listSupportTickets(supabase, tenantId),
  ]);

  return {
    ...metadata,
    tickets,
  };
}

export async function getSupportMetadata(
  supabase: SupportSupabaseClient,
  tenantId: string,
): Promise<SupportHubReadModel> {
  const contacts = await listSupportContacts(supabase, tenantId);

  return {
    generatedAt: new Date().toISOString(),
    queues: structuredClone(supportHubReadModel.queues),
    tickets: [],
    contacts,
    macros: [],
    knowledge: [],
  };
}

export async function listSupportTickets(
  supabase: SupportSupabaseClient,
  tenantId: string,
  params: SupportTicketListParams = {},
): Promise<SupportTicket[]> {
  let query = supabase
    .from("support_tickets")
    .select("*")
    .eq("tenant_id", tenantId);

  if (params.queueId) {
    query = query.eq("queue_id", params.queueId);
  }

  if (params.status) {
    query = query.eq("status", params.status);
  }

  if (params.search) {
    const term = escapeSearchTerm(params.search);
    query = query.or(
      `subject.ilike.%${term}%,summary.ilike.%${term}%,contact_name_snapshot.ilike.%${term}%,contact_email_snapshot.ilike.%${term}%`,
    );
  }

  const { data, error } = await query.order("updated_at", {
    ascending: false,
  });
  if (error) {
    if (isMissingSupportTableError(error)) {
      return [];
    }

    throw new ApiHttpError(500, error.message);
  }

  return ((data ?? []) as SupportTicketRow[]).map(mapTicketRow);
}

export async function getSupportTicket(
  supabase: SupportSupabaseClient,
  tenantId: string,
  id: string,
): Promise<SupportTicket | null> {
  const { data, error } = await supabase
    .from("support_tickets")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("public_id", id)
    .maybeSingle();
  if (error) {
    if (isMissingSupportTableError(error)) {
      return null;
    }

    throw new ApiHttpError(500, error.message);
  }

  if (!data) return null;
  const ticket = mapTicketRow(data as SupportTicketRow);
  if (!ticket.assignedTo) return ticket;
  // The assignee is named when their login holds a membership in this
  // tenant, a revoked one included (AL-2675, NR-68).
  const { data: names, error: namesError } = await supabase.rpc(
    "support_member_names",
    {
      p_tenant_id: tenantId,
      p_profile_ids: [ticket.assignedTo],
    },
  );
  const profile =
    !namesError && Array.isArray(names)
      ? (names[0] as
          { first_name?: string | null; last_name?: string | null } | undefined)
      : undefined;
  const assignedToName = !profile
    ? undefined
    : [profile.first_name, profile.last_name]
        .filter(Boolean)
        .join(" ")
        .trim() || undefined;
  return { ...ticket, assignedToName };
}

export async function createSupportTicket(
  supabase: SupportSupabaseClient,
  tenantId: string,
  _userId: string,
  input: CreateSupportTicketInput,
): Promise<SupportTicket> {
  if (
    input.contactId &&
    !z.string().uuid().safeParse(input.contactId).success
  ) {
    throw new ApiHttpError(422, "Choose a valid saved contact.");
  }
  const publicId = createSupportTicketPublicId();
  const { data, error } = await supabase.rpc("support_create_ticket", {
    p_tenant_id: tenantId,
    p_public_id: publicId,
    p_contact_id: input.contactId ?? null,
    p_contact_name: input.contactName,
    p_contact_email: input.contactEmail || null,
    p_priority: input.priority,
    p_queue_id: input.queueId,
    p_subject: input.subject,
    p_summary: input.summary,
  });

  if (error) {
    if (error.code === "22023") {
      throw new ApiHttpError(422, "Choose a contact in this workspace.");
    }
    if (error.code === "42501") {
      throw new ApiHttpError(403, "Forbidden.");
    }
    console.error("Support ticket creation failed", {
      code: error.code,
      tenantId,
    });
    throw new ApiHttpError(500, "The ticket couldn’t be saved. Try again.");
  }

  return mapTicketRow(data as SupportTicketRow);
}

export async function listSupportContacts(
  supabase: SupportSupabaseClient,
  tenantId: string,
): Promise<SupportContact[]> {
  const { data, error } = await supabase
    .from("support_contacts")
    .select("*")
    .eq("tenant_id", tenantId)
    .order("last_seen_at", { ascending: false });
  if (error) {
    if (isMissingSupportTableError(error)) {
      return [];
    }

    throw new ApiHttpError(500, error.message);
  }

  return ((data ?? []) as SupportContactRow[]).map(mapContactRow);
}
