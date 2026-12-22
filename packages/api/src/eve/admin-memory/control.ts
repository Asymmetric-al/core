import { classifyEveAdminMemoryExclusions } from "./exclusions";
import { loadEveAdminMemoryEntryById } from "./store";
import { commandClient } from "../../posts/command-client";
import { ApiHttpError } from "../../shared/api-http-error";
import { createAdminEveAuditIdentity } from "../audit/identity";
import { traceEveAuditEvent } from "../audit/record";
import {
  createEveAuditStore,
  createSessionEveAuditStore,
} from "../audit/store";
import { isString } from "../value-guards";

import type {
  EveAdminMemoryCategory,
  EveAdminMemoryWriteResult,
} from "./types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { AuthenticatedContext } from "@asym/auth/context";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { rpcArgs } from "@asym/database/types";

function createMemoryAuditIdentity(auth: AuthenticatedContext) {
  const identity = createAdminEveAuditIdentity(auth);

  if (!identity.tenantId?.trim()) {
    throw new ApiHttpError(403, "Private memory requires a tenant.");
  }

  return { ...identity, tenantId: identity.tenantId };
}

function identityParams(auth: AuthenticatedContext) {
  const identity = createMemoryAuditIdentity(auth);

  return {
    p_actor_id: identity.actorId,
    p_actor_profile_id: identity.actorProfileId ?? null,
    p_actor_role: identity.actorRole ?? null,
    p_tenant_id: identity.tenantId,
    p_initiator_type: identity.initiatorType,
    p_initiator_id: identity.initiatorId,
  };
}

function mapMemoryError(error: { message?: string } | null): never {
  const message = error?.message ?? "eve_admin_memory_mutation_failed";

  if (message.includes("owner_tenant_mismatch")) {
    throw new ApiHttpError(
      403,
      "Private memory ownership could not be verified.",
    );
  }

  if (message.includes("missing_eve_admin_memory")) {
    throw new ApiHttpError(404, "Memory entry was not found.");
  }

  if (message.includes("stale_eve_admin_memory")) {
    throw new ApiHttpError(
      409,
      "Memory changed. Refresh and retry deliberately.",
    );
  }

  if (message.includes("deleted_eve_admin_memory")) {
    throw new ApiHttpError(409, "Deleted memory cannot be edited again.");
  }

  if (message.includes("tenant_operational_memory_disabled")) {
    throw new ApiHttpError(
      409,
      "Tenant operational memory is schema-ready but disabled.",
    );
  }

  if (message.includes("auto_save_governance_blocked")) {
    throw new ApiHttpError(
      409,
      "Automatic memory remains blocked by Eve governance.",
    );
  }

  if (message.includes("auto_save_disabled")) {
    throw new ApiHttpError(
      409,
      "Automatic saves are disabled for this category.",
    );
  }

  if (
    message.includes("excluded") ||
    message.includes("invalid_eve_admin_memory")
  ) {
    throw new ApiHttpError(
      400,
      "That value cannot be stored in Eve private memory.",
    );
  }

  throw new Error(message);
}

function resolveAuditStore(input: {
  auth: AuthenticatedContext;
  sessionClient?: RequestSessionClient;
  supabaseAdmin?: AdminSupabaseClient;
}) {
  if (input.sessionClient) {
    return createSessionEveAuditStore(input.sessionClient, input.auth.tenantId);
  }

  if (input.supabaseAdmin) {
    return createEveAuditStore(input.supabaseAdmin);
  }

  return null;
}

async function rejectExcluded(input: {
  auth: AuthenticatedContext;
  candidate: string;
  sessionClient?: RequestSessionClient;
  supabaseAdmin?: AdminSupabaseClient;
}): Promise<EveAdminMemoryWriteResult | null> {
  const exclusions = classifyEveAdminMemoryExclusions(input.candidate);

  if (exclusions.length === 0) {
    return null;
  }

  const store = resolveAuditStore(input);

  if (!store) {
    throw new Error("Eve admin memory store client is unavailable.");
  }

  await traceEveAuditEvent({
    store,
    event: {
      identity: createMemoryAuditIdentity(input.auth),
      policy: { id: "eve-admin-memory", status: "advisory_only" },
      action: "memory.excluded",
      target: "admin_memory:blocked",
      result: "blocked",
      modelRole: "not_used",
      evidence: { exclusionCategories: exclusions, candidateIncluded: false },
      change: { stored: false },
      decision: {
        rationale:
          "The write-time exclusion boundary rejected sensitive data before persistence.",
        risk: "The rejected value is never copied into audit evidence.",
        reversalOrFollowUp:
          "Remove sensitive data and retry with advisory context only.",
      },
      debug: {
        source: "eve_admin_memory_control",
        exclusionCategories: exclusions,
      },
    },
  });

  return { stored: false, exclusions };
}

type MemoryRpcError = { message?: string };

type MemoryDataRpcResult = {
  data: unknown;
  error: MemoryRpcError | null;
};

async function runCreateMemoryRpc(input: {
  auth: AuthenticatedContext;
  category: EveAdminMemoryCategory;
  content: string;
  source: "manual" | "auto_save";
  sessionClient?: RequestSessionClient;
  supabaseAdmin?: AdminSupabaseClient;
  title: string;
}): Promise<MemoryDataRpcResult> {
  if (input.sessionClient) {
    return await commandClient(input.sessionClient).rpc(
      "create_eve_admin_memory_entry",
      {
        p_tenant_id: input.auth.tenantId,
        p_scope_type: "admin_private",
        p_category: input.category,
        p_title: input.title,
        p_content: input.content,
        p_source: input.source,
        p_audit_id: crypto.randomUUID(),
      },
    );
  }

  if (input.supabaseAdmin) {
    return await input.supabaseAdmin.rpc(
      "create_eve_admin_memory",
      rpcArgs("create_eve_admin_memory", {
        p_scope_type: "admin_private",
        p_category: input.category,
        p_title: input.title,
        p_content: input.content,
        p_source: input.source,
        p_audit_id: crypto.randomUUID(),
        ...identityParams(input.auth),
      }),
    );
  }

  return {
    data: null,
    error: { message: "Eve admin memory store client is unavailable." },
  };
}

export async function createEveAdminMemory(input: {
  auth: AuthenticatedContext;
  category: EveAdminMemoryCategory;
  content: string;
  source: "manual" | "auto_save";
  sessionClient?: RequestSessionClient;
  supabaseAdmin?: AdminSupabaseClient;
  title: string;
}): Promise<EveAdminMemoryWriteResult> {
  const rejected = await rejectExcluded({
    ...input,
    candidate: `${input.title}\n${input.content}`,
  });

  if (rejected) {
    return rejected;
  }

  const { data, error } = await runCreateMemoryRpc(input);

  if (error) {
    return mapMemoryError(error);
  }

  if (data === null) {
    return mapMemoryError({ message: "eve_admin_memory_excluded" });
  }

  if (!isString(data)) {
    return mapMemoryError(null);
  }

  const entry = await loadEveAdminMemoryEntryById({
    entryId: data,
    tenantId: input.auth.tenantId,
    ownerProfileId: input.auth.profileId,
    sessionClient: input.sessionClient,
    supabaseAdmin: input.supabaseAdmin,
  });

  if (!entry) {
    throw new Error("created_eve_admin_memory_missing");
  }

  return { stored: true, entry };
}

async function runUpdateMemoryRpc(input: {
  auth: AuthenticatedContext;
  category: EveAdminMemoryCategory;
  content: string;
  entryId: string;
  expectedVersion: number;
  sessionClient?: RequestSessionClient;
  supabaseAdmin?: AdminSupabaseClient;
  title: string;
}): Promise<MemoryDataRpcResult> {
  if (input.sessionClient) {
    return await commandClient(input.sessionClient).rpc(
      "update_eve_admin_memory_entry",
      {
        p_tenant_id: input.auth.tenantId,
        p_entry_id: input.entryId,
        p_expected_version: input.expectedVersion,
        p_category: input.category,
        p_title: input.title,
        p_content: input.content,
        p_audit_id: crypto.randomUUID(),
      },
    );
  }

  if (input.supabaseAdmin) {
    return await input.supabaseAdmin.rpc(
      "update_eve_admin_memory",
      rpcArgs("update_eve_admin_memory", {
        p_entry_id: input.entryId,
        p_expected_version: input.expectedVersion,
        p_category: input.category,
        p_title: input.title,
        p_content: input.content,
        p_audit_id: crypto.randomUUID(),
        ...identityParams(input.auth),
      }),
    );
  }

  return {
    data: null,
    error: { message: "Eve admin memory store client is unavailable." },
  };
}

export async function updateEveAdminMemory(input: {
  auth: AuthenticatedContext;
  category: EveAdminMemoryCategory;
  content: string;
  entryId: string;
  expectedVersion: number;
  sessionClient?: RequestSessionClient;
  supabaseAdmin?: AdminSupabaseClient;
  title: string;
}): Promise<EveAdminMemoryWriteResult> {
  const rejected = await rejectExcluded({
    ...input,
    candidate: `${input.title}\n${input.content}`,
  });

  if (rejected) {
    return rejected;
  }

  const { data, error } = await runUpdateMemoryRpc(input);

  if (error) {
    mapMemoryError(error);
  }

  if (data === null) {
    mapMemoryError({ message: "eve_admin_memory_excluded" });
  }

  const entry = await loadEveAdminMemoryEntryById({
    entryId: input.entryId,
    tenantId: input.auth.tenantId,
    ownerProfileId: input.auth.profileId,
    sessionClient: input.sessionClient,
    supabaseAdmin: input.supabaseAdmin,
  });

  if (!entry) {
    throw new Error("updated_eve_admin_memory_missing");
  }

  return { stored: true, entry };
}

export async function deleteEveAdminMemory(input: {
  auth: AuthenticatedContext;
  entryId: string;
  expectedVersion: number;
  sessionClient?: RequestSessionClient;
  supabaseAdmin?: AdminSupabaseClient;
}): Promise<void> {
  let error: { message?: string } | null;

  if (input.sessionClient) {
    ({ error } = await commandClient(input.sessionClient).rpc(
      "delete_eve_admin_memory_entry",
      {
        p_tenant_id: input.auth.tenantId,
        p_entry_id: input.entryId,
        p_expected_version: input.expectedVersion,
        p_audit_id: crypto.randomUUID(),
      },
    ));
  } else if (input.supabaseAdmin) {
    ({ error } = await input.supabaseAdmin.rpc(
      "delete_eve_admin_memory",
      rpcArgs("delete_eve_admin_memory", {
        p_entry_id: input.entryId,
        p_expected_version: input.expectedVersion,
        p_audit_id: crypto.randomUUID(),
        ...identityParams(input.auth),
      }),
    ));
  } else {
    error = { message: "Eve admin memory store client is unavailable." };
  }

  if (error) {
    mapMemoryError(error);
  }
}

export async function setEveAdminMemoryAutoSave(input: {
  auth: AuthenticatedContext;
  category: EveAdminMemoryCategory;
  enabled: boolean;
  sessionClient?: RequestSessionClient;
  supabaseAdmin?: AdminSupabaseClient;
}): Promise<void> {
  let error: { message?: string } | null;

  if (input.sessionClient) {
    ({ error } = await commandClient(input.sessionClient).rpc(
      "set_eve_admin_memory_auto_save_setting",
      {
        p_tenant_id: input.auth.tenantId,
        p_category: input.category,
        p_enabled: input.enabled,
        p_audit_id: crypto.randomUUID(),
      },
    ));
  } else if (input.supabaseAdmin) {
    ({ error } = await input.supabaseAdmin.rpc(
      "set_eve_admin_memory_auto_save",
      rpcArgs("set_eve_admin_memory_auto_save", {
        p_category: input.category,
        p_enabled: input.enabled,
        p_audit_id: crypto.randomUUID(),
        ...identityParams(input.auth),
      }),
    ));
  } else {
    error = { message: "Eve admin memory store client is unavailable." };
  }

  if (error) {
    mapMemoryError(error);
  }
}
