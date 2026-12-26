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
  getSupportTicketListMetadata,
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

export type SupportTicketListReadModel = Pick<
  SupportHubReadModel,
  "generatedAt" | "queues" | "tickets"
>;

export interface SupportTicketDetailReadModel {
  contacts: SupportContact[];
  generatedAt: string;
  knowledge: SupportKnowledgeEntry[];
  macros: SupportMacro[];
  queues: SupportQueue[];
  ticket: SupportTicket | null;
}

const supportServices = {
  getAuthContext,
  createClient,
  getSupportSummary,
  getSupportMetadata,
  getSupportTicket,
  listSupportContacts,
  listSupportTickets,
};

export function createSupportLoaders(services = supportServices) {
  async function getSupportLoaderContext(): Promise<SupportLoaderContext> {
    const auth = await services.getAuthContext();
    requireCapability(auth, "admin.dashboard.access");
    const supabase = await services.createClient(requestScopeOf(auth));

    return {
      supabase,
      tenantId: auth.tenantId,
    };
  }

  async function loadSupportHubReadModel(): Promise<SupportHubReadModel> {
    const { supabase, tenantId } = await getSupportLoaderContext();

    return await services.getSupportSummary(supabase, tenantId);
  }

  async function loadSupportTicketList(
    searchParams: URLSearchParams,
  ): Promise<SupportTicketListReadModel> {
    const { supabase, tenantId } = await getSupportLoaderContext();
    const params = parseSupportTicketListParams(searchParams);

    const tickets = await services.listSupportTickets(
      supabase,
      tenantId,
      params,
    );

    return {
      ...getSupportTicketListMetadata(),
      tickets,
    };
  }

  async function loadSupportTicketDetail(
    id: string,
  ): Promise<SupportTicketDetailReadModel> {
    const { supabase, tenantId } = await getSupportLoaderContext();

    const [model, ticket] = await Promise.all([
      services.getSupportMetadata(supabase, tenantId),
      services.getSupportTicket(supabase, tenantId, id),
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

  async function loadSupportContacts(): Promise<SupportContact[]> {
    const { supabase, tenantId } = await getSupportLoaderContext();

    return await services.listSupportContacts(supabase, tenantId);
  }

  async function loadSupportTicketIntake() {
    const { supabase, tenantId } = await getSupportLoaderContext();
    const model = await services.getSupportMetadata(supabase, tenantId);

    return { contacts: model.contacts, queues: model.queues };
  }

  return {
    loadSupportHubReadModel,
    loadSupportTicketList,
    loadSupportTicketDetail,
    loadSupportContacts,
    loadSupportTicketIntake,
  };
}

export const {
  loadSupportHubReadModel,
  loadSupportTicketList,
  loadSupportTicketDetail,
  loadSupportContacts,
  loadSupportTicketIntake,
} = createSupportLoaders();
