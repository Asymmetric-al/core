import { z } from "zod";

import { commandClient } from "../../posts/command-client";
import { ApiHttpError } from "../../shared/api-http-error";

import type { EveSessionIdentity, EveSessionOwnershipRecord } from "./types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const OWNERSHIP_DENIED_MESSAGE = "Eve session ownership could not be verified.";

const sessionOwnershipRowSchema = z.object({
  actor_role: z.string().nullable(),
  identity_mode: z.enum(["admin", "service"]),
  initiator_id: z.string(),
  initiator_type: z.string(),
  owner_actor_id: z.string(),
  owner_profile_id: z.string().nullable(),
  session_id: z.string(),
  tenant_id: z.string(),
});

type SessionOwnershipRow = z.output<typeof sessionOwnershipRowSchema>;

function ownershipFields(identity: EveSessionIdentity) {
  return {
    tenant_id: identity.tenantId,
    owner_actor_id: identity.actorId,
    owner_profile_id:
      identity.identityMode === "admin" ? identity.actorProfileId : null,
    identity_mode: identity.identityMode,
    actor_role: identity.identityMode === "admin" ? identity.actorRole : null,
    initiator_type: identity.initiatorType,
    initiator_id: identity.initiatorId,
  };
}

function recordMatchesIdentity(
  record: EveSessionOwnershipRecord,
  identity: EveSessionIdentity,
): boolean {
  return (
    record.tenantId === identity.tenantId &&
    record.actorId === identity.actorId &&
    record.actorProfileId ===
      (identity.identityMode === "admin"
        ? identity.actorProfileId
        : undefined) &&
    record.identityMode === identity.identityMode &&
    record.initiatorType === identity.initiatorType &&
    record.initiatorId === identity.initiatorId
  );
}

function toRecord(row: SessionOwnershipRow): EveSessionOwnershipRecord {
  return {
    actorId: row.owner_actor_id,
    actorProfileId: row.owner_profile_id ?? undefined,
    actorRole: row.actor_role ?? undefined,
    identityMode: row.identity_mode,
    initiatorId: row.initiator_id,
    initiatorType: row.initiator_type,
    sessionId: row.session_id,
    tenantId: row.tenant_id,
  };
}

export async function loadEveSessionOwnership(input: {
  sessionId: string;
  sessionClient?: RequestSessionClient;
  supabaseAdmin?: AdminSupabaseClient;
}): Promise<EveSessionOwnershipRecord | null> {
  const client = input.sessionClient ?? input.supabaseAdmin;

  if (!client) {
    throw new Error("Eve session ownership store client is unavailable.");
  }

  const { data, error } = await client
    .from("eve_session_ownership")
    .select(
      "session_id, tenant_id, owner_actor_id, owner_profile_id, identity_mode, actor_role, initiator_type, initiator_id",
    )
    .eq("session_id", input.sessionId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return data ? toRecord(sessionOwnershipRowSchema.parse(data)) : null;
}

export async function claimEveSessionOwnership(input: {
  identity: EveSessionIdentity;
  sessionId: string;
  sessionClient?: RequestSessionClient;
  supabaseAdmin?: AdminSupabaseClient;
}): Promise<void> {
  const sessionId = input.sessionId.trim();

  if (!sessionId || sessionId.length > 200) {
    throw new ApiHttpError(400, "Invalid Eve session identifier.");
  }

  if (input.sessionClient) {
    const { error } = await commandClient(input.sessionClient).rpc(
      "claim_eve_session_ownership_for_session",
      {
        p_tenant_id: input.identity.tenantId,
        p_session_id: sessionId,
        p_initiator_type: input.identity.initiatorType,
      },
    );

    if (!error) {
      return;
    }

    if (error.code === "42501") {
      throw new ApiHttpError(403, OWNERSHIP_DENIED_MESSAGE);
    }

    if (error.code === "22023") {
      throw new ApiHttpError(400, "Invalid Eve session identifier.");
    }

    throw new Error(error.message);
  }

  if (!input.supabaseAdmin) {
    throw new Error("Eve session ownership store client is unavailable.");
  }

  const { error } = await input.supabaseAdmin
    .from("eve_session_ownership")
    .insert({
      session_id: sessionId,
      ...ownershipFields(input.identity),
    });

  if (!error) {
    return;
  }

  if (error.code !== "23505") {
    throw new Error(error.message);
  }

  const existing = await loadEveSessionOwnership({
    sessionId,
    supabaseAdmin: input.supabaseAdmin,
  });

  if (!existing || !recordMatchesIdentity(existing, input.identity)) {
    throw new ApiHttpError(403, OWNERSHIP_DENIED_MESSAGE);
  }
}

export async function assertEveSessionOwnership(input: {
  identity: EveSessionIdentity;
  sessionId: string;
  sessionClient?: RequestSessionClient;
  supabaseAdmin?: AdminSupabaseClient;
}): Promise<void> {
  if (input.sessionClient) {
    const { error } = await commandClient(input.sessionClient).rpc(
      "assert_eve_session_ownership_for_session",
      {
        p_tenant_id: input.identity.tenantId,
        p_session_id: input.sessionId,
      },
    );

    if (!error) {
      return;
    }

    if (error.code === "42501") {
      throw new ApiHttpError(403, OWNERSHIP_DENIED_MESSAGE);
    }

    throw new Error(error.message);
  }

  const existing = await loadEveSessionOwnership({
    sessionId: input.sessionId,
    supabaseAdmin: input.supabaseAdmin,
  });

  if (!existing || !recordMatchesIdentity(existing, input.identity)) {
    throw new ApiHttpError(403, OWNERSHIP_DENIED_MESSAGE);
  }
}
