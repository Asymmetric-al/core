import { randomUUID } from "node:crypto";

import {
  SUPPORT_QUEUE_IDS,
  SUPPORT_TICKET_CHANNELS,
  SUPPORT_TICKET_PRIORITIES,
  SUPPORT_TICKET_STATUSES,
  supportHubReadModel,
} from "@asym/database/collections/support-workspace";
import { rpcArgs } from "@asym/database/types";
import type { Database } from "@asym/database/types";
import { z } from "zod";

import { ApiHttpError } from "../../shared/http-errors";
import { readAllAfterId } from "../../shared/read-all-pages";
import {
  likeContainsPattern,
  postgrestQuoted,
  postgrestTextArray,
} from "../shared/postgrest-filter-values";

import type {
  CreateSupportTicketInput,
  SupportHubReadModel,
  SupportContact,
  SupportTicket,
  SupportTicketListParams,
} from "./types";
import type { RequestSessionClient } from "../../shared/request-session-client";

export type SupportSupabaseClient = Pick<RequestSessionClient, "from" | "rpc">;

const queueIdSchema = z.enum(SUPPORT_QUEUE_IDS);
const ticketStatusSchema = z.enum(SUPPORT_TICKET_STATUSES);
const ticketPrioritySchema = z.enum(SUPPORT_TICKET_PRIORITIES);
const ticketChannelSchema = z.enum(SUPPORT_TICKET_CHANNELS);

const supportTicketRowSchema = z.object({
  id: z.string(),
  public_id: z.string(),
  tenant_id: z.string(),
  contact_id: z.string().nullable(),
  contact_name_snapshot: z.string().nullable(),
  contact_email_snapshot: z.string().nullable(),
  created_by: z.string(),
  assigned_to_profile_id: z.string().nullable(),
  queue_id: queueIdSchema,
  status: ticketStatusSchema,
  priority: ticketPrioritySchema,
  channel: ticketChannelSchema,
  subject: z.string(),
  summary: z.string(),
  tags: z
    .array(z.string())
    .nullable()
    .transform((value) => value ?? []),
  follow_up_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

type SupportTicketRow = Database["public"]["Tables"]["support_tickets"]["Row"];

function parseQueueId(value: string): SupportTicket["queueId"] {
  const parsed = queueIdSchema.safeParse(value);

  return parsed.success ? parsed.data : "donor_care";
}

function parseTicketStatus(value: string): SupportTicket["status"] {
  const parsed = ticketStatusSchema.safeParse(value);

  return parsed.success ? parsed.data : "open";
}

function parseTicketPriority(value: string): SupportTicket["priority"] {
  const parsed = ticketPrioritySchema.safeParse(value);

  return parsed.success ? parsed.data : "normal";
}

function parseTicketChannel(value: string): SupportTicket["channel"] {
  const parsed = ticketChannelSchema.safeParse(value);

  return parsed.success ? parsed.data : "form";
}

type SupportContactRow = {
  id: string;
  name: string;
  email: string;
  relationship: string;
  organization: string | null;
  last_seen_at: string | null;
  giving_summary: string | null;
};

function supportTagSearchVariants(value: string): string[] {
  const lower = value.toLowerCase();
  const upper = value.toUpperCase();
  const capitalized = `${lower.charAt(0).toUpperCase()}${lower.slice(1)}`;

  return [...new Set([value, lower, upper, capitalized])];
}

type SupportQueryError = {
  code?: string | null;
  message?: string | null;
  status?: number | null;
};

function isUnavailableSupportError(error: SupportQueryError) {
  if (error.status === 503) {
    return true;
  }

  const code = error.code ?? "";

  if (
    code === "PGRST202" ||
    code === "PGRST205" ||
    code === "42P01" ||
    code.startsWith("08") ||
    code.startsWith("57P")
  ) {
    return true;
  }

  const lowerMessage = (error.message ?? "").toLowerCase();

  return (
    lowerMessage.includes("schema cache") ||
    lowerMessage.includes("does not exist") ||
    lowerMessage.includes("undefined_table") ||
    lowerMessage.includes("could not find the table") ||
    lowerMessage.includes("connection failure") ||
    lowerMessage.includes("connection refused") ||
    lowerMessage.includes("temporarily unavailable")
  );
}

function supportReadError(
  error: SupportQueryError,
  unavailableMessage: string,
) {
  if (
    error.status === 401 ||
    error.code === "PGRST301" ||
    error.code === "PGRST302"
  ) {
    return new ApiHttpError(401, "Unauthorized.");
  }

  if (
    error.status === 403 ||
    error.code === "42501" ||
    /\bpermission denied\b/i.test(error.message ?? "")
  ) {
    return new ApiHttpError(403, "Forbidden.");
  }

  if (isUnavailableSupportError(error)) {
    return new ApiHttpError(503, unavailableMessage);
  }

  return new ApiHttpError(500, error.message || unavailableMessage);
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
    queueId: parseQueueId(row.queue_id),
    status: parseTicketStatus(row.status),
    priority: parseTicketPriority(row.priority),
    channel: parseTicketChannel(row.channel),
    followUpAt: row.follow_up_at ?? undefined,
    updatedAt: row.updated_at,
    summary: row.summary,
    tags: row.tags ?? [],
    assignedTo: row.assigned_to_profile_id ?? undefined,
  };
}

async function readSupportRows<TRow extends { id: string }>(
  page: (
    afterId: string | null,
    pageSize: number,
  ) => PromiseLike<{ data: TRow[] | null; error: SupportQueryError | null }>,
  unavailableMessage: string,
): Promise<TRow[]> {
  return await readAllAfterId(async (afterId, pageSize) => {
    const { data, error } = await page(afterId, pageSize);

    if (error) {
      throw supportReadError(error, unavailableMessage);
    }

    return { data, error: null };
  });
}

function byNewest<TRow extends { id: string }>(
  instantOf: (row: TRow) => string | null,
) {
  return (left: TRow, right: TRow) => {
    const leftAt = instantOf(left);
    const rightAt = instantOf(right);

    if (leftAt === rightAt) {
      return left.id < right.id ? -1 : 1;
    }

    if (leftAt === null) {
      return -1;
    }

    if (rightAt === null) {
      return 1;
    }

    return leftAt < rightAt ? 1 : -1;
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

export async function listSupportContacts(
  supabase: SupportSupabaseClient,
  tenantId: string,
): Promise<SupportContact[]> {
  const rows = await readSupportRows((afterId, pageSize) => {
    const query = supabase
      .from("support_contacts")
      .select("*")
      .eq("tenant_id", tenantId)
      .order("id", { ascending: true })
      .limit(pageSize);

    return afterId === null ? query : query.gt("id", afterId);
  }, "Support contacts are temporarily unavailable. Try again.");

  return rows.sort(byNewest((row) => row.last_seen_at)).map(mapContactRow);
}

export function getSupportTicketListMetadata() {
  return {
    generatedAt: new Date().toISOString(),
    queues: structuredClone(supportHubReadModel.queues),
  };
}

export async function getSupportMetadata(
  supabase: SupportSupabaseClient,
  tenantId: string,
): Promise<SupportHubReadModel> {
  const contacts = await listSupportContacts(supabase, tenantId);

  return {
    ...getSupportTicketListMetadata(),
    tickets: [],
    contacts,
    macros: [],
    knowledge: [],
  };
}

type TicketPage = { afterId: string | null; pageSize: number };

function searchedTicketPage(
  supabase: SupportSupabaseClient,
  tenantId: string,
  term: string,
  params: SupportTicketListParams,
  { afterId, pageSize }: TicketPage,
) {
  return supabase
    .rpc("search_support_tickets", {
      p_tenant_id: tenantId,
      p_term: term,
      p_tags: supportTagSearchVariants(term),
      p_queue_id: params.queueId ?? null,
      p_status: params.status ?? null,
      p_after_id: afterId,
      p_limit: pageSize,
    })
    .select("*")
    .eq("tenant_id", tenantId)
    .order("id", { ascending: true });
}

function ticketPage(
  supabase: SupportSupabaseClient,
  tenantId: string,
  term: string,
  params: SupportTicketListParams,
  { afterId, pageSize }: TicketPage,
) {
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

  if (term) {
    const pattern = postgrestQuoted(likeContainsPattern(term));

    query = query.or(
      [
        `subject.ilike.${pattern}`,
        `summary.ilike.${pattern}`,
        `contact_name_snapshot.ilike.${pattern}`,
        `contact_email_snapshot.ilike.${pattern}`,
        ...supportTagSearchVariants(term).map(
          (tag) => `tags.cs.${postgrestTextArray([tag])}`,
        ),
      ].join(","),
    );
  }

  if (afterId !== null) {
    query = query.gt("id", afterId);
  }

  return query.order("id", { ascending: true }).limit(pageSize);
}

export async function listSupportTickets(
  supabase: SupportSupabaseClient,
  tenantId: string,
  params: SupportTicketListParams = {},
): Promise<SupportTicket[]> {
  const term = params.search?.trim() ?? "";
  let searchedByDatabase = term !== "";

  const rows = await readSupportRows(async (afterId, pageSize) => {
    const page = { afterId, pageSize };

    if (searchedByDatabase) {
      const answer = await searchedTicketPage(
        supabase,
        tenantId,
        term,
        params,
        page,
      );

      if (afterId !== null || answer.error?.code !== "PGRST202") {
        return answer;
      }

      searchedByDatabase = false;
    }

    return await ticketPage(supabase, tenantId, term, params, page);
  }, "Support tickets are temporarily unavailable. Try again.");

  return rows.sort(byNewest((row) => row.updated_at)).map(mapTicketRow);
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
    throw supportReadError(
      error,
      "This support ticket is temporarily unavailable. Try again.",
    );
  }

  if (!data) {
    return null;
  }

  const ticket = mapTicketRow(data);

  if (!ticket.assignedTo) {
    return ticket;
  }

  // The assignee is named when their login holds a membership in this
  // tenant, a revoked one included (AL-2675, NR-68).
  const { data: names, error: namesError } = await supabase.rpc(
    "support_member_names",
    {
      p_tenant_id: tenantId,
      p_profile_ids: [ticket.assignedTo],
    },
  );

  const profile = !namesError && Array.isArray(names) ? names[0] : undefined;

  const assignedToName = profile
    ? [profile.first_name, profile.last_name]
        .filter(Boolean)
        .join(" ")
        .trim() || undefined
    : undefined;

  return { ...ticket, assignedToName };
}

export async function createSupportTicket(
  supabase: SupportSupabaseClient,
  tenantId: string,
  _userId: string,
  input: CreateSupportTicketInput,
): Promise<SupportTicket> {
  if (input.contactId && !z.guid().safeParse(input.contactId).success) {
    throw new ApiHttpError(422, "Choose a valid saved contact.");
  }

  const publicId = createSupportTicketPublicId();

  const { data, error } = await supabase.rpc(
    "support_create_ticket",
    rpcArgs("support_create_ticket", {
      p_tenant_id: tenantId,
      p_public_id: publicId,
      p_contact_id: input.contactId ?? null,
      p_contact_name: input.contactName,
      p_contact_email: input.contactEmail || null,
      p_priority: input.priority,
      p_queue_id: input.queueId,
      p_subject: input.subject,
      p_summary: input.summary,
    }),
  );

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

  return mapTicketRow(supportTicketRowSchema.parse(data));
}
