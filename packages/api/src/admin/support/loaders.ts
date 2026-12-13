import {
  getAuthContext,
  requestScopeOf,
  requireCapability,
} from "@asym/auth/context";
import { createClient } from "@asym/database/supabase/server";

import { parseSupportTicketListParams } from "./query";
import {
  getSupportMetadata,
  getSupportSummary,
  getSupportTicket,
  listSupportTickets,
  listSupportContacts,
} from "./service";
import type { SupportSupabaseClient } from "./service";

import type {
  SupportContact,
  SupportHubReadModel,
  SupportKnowledgeEntry,
  SupportMacro,
  SupportQueue,
  SupportTicket,
} from "./types";

interface SupportLoaderContext {
  supabase: SupportSupabaseClient;
  tenantId: string;
}

export interface SupportTicketDetailReadModel {
  contacts: SupportContact[];
  generatedAt: string;
  knowledge: SupportKnowledgeEntry[];
  macros: SupportMacro[];
  queues: SupportQueue[];
  ticket: SupportTicket | null;
}

async function getSupportLoaderContext(): Promise<SupportLoaderContext> {
  const auth = await getAuthContext();
  requireCapability(auth, "admin.dashboard.access");
  const supabase = await createClient(requestScopeOf(auth));

  return {
    supabase,
    tenantId: auth.tenantId,
  };
}

export async function loadSupportHubReadModel(): Promise<SupportHubReadModel> {
  const { supabase, tenantId } = await getSupportLoaderContext();

  return await getSupportSummary(supabase, tenantId);
}

export async function loadSupportTicketList(
  searchParams: URLSearchParams,
): Promise<SupportHubReadModel> {
  const { supabase, tenantId } = await getSupportLoaderContext();
  const params = parseSupportTicketListParams(searchParams);

  const [model, tickets] = await Promise.all([
    getSupportMetadata(supabase, tenantId),
    listSupportTickets(supabase, tenantId, params),
  ]);

  return {
    ...model,
    tickets,
  };
}

export async function loadSupportTicketDetail(
  id: string,
): Promise<SupportTicketDetailReadModel> {
  const { supabase, tenantId } = await getSupportLoaderContext();

  const [model, ticket] = await Promise.all([
    getSupportMetadata(supabase, tenantId),
    getSupportTicket(supabase, tenantId, id),
  ]);

  return {
    contacts: model.contacts,
    generatedAt: model.generatedAt,
    knowledge: model.knowledge,
    macros: model.macros,
    queues: model.queues,
    ticket,
  };
}

export async function loadSupportContacts(): Promise<SupportContact[]> {
  const { supabase, tenantId } = await getSupportLoaderContext();

  return await listSupportContacts(supabase, tenantId);
}

export async function loadSupportTicketIntake() {
  const { supabase, tenantId } = await getSupportLoaderContext();
  const model = await getSupportMetadata(supabase, tenantId);

  return { contacts: model.contacts, queues: model.queues };
}
