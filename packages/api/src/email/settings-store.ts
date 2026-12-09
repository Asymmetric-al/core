import { type ResendValidationSnapshot } from "@asym/email/types";

import { commandHttpError } from "../shared/command-rpc";
import { ApiHttpError } from "../shared/http-errors";

import type { RequestSessionClient } from "../shared/request-session-client";

const TENANT_EMAIL_SETTINGS_TABLE = "tenant_email_settings";

/**
 * Canonical persisted Resend connection row.
 *
 * Reads that need rich connection state for the admin UI should prefer
 * `validation_snapshot` once it is present and parseable. The scalar
 * deliverability columns are still persisted for compatibility and reporting,
 * but writers must keep them synchronized with the snapshot so they do not
 * drift.
 */
export interface TenantEmailSettingsRow {
  id: string;
  tenant_id: string;
  is_connected: boolean;
  connection_verified_at: string | null;
  last_error: string | null;
  inbound_domain_proven: string | null;
  inbound_domain_proven_at: string | null;
  default_from_email: string | null;
  default_from_name: string | null;
  reply_to_email: string | null;
  resend_api_key_hint: string | null;
  domain_authenticated: boolean;
  dkim_verified: boolean;
  spf_verified: boolean;
  deliverability_score: number | null;
  webhook_url: string | null;
  validation_snapshot: ResendValidationSnapshot | null;
  updated_at: string;
}

const SETTINGS_COLUMNS = [
  "id",
  "tenant_id",
  "is_connected",
  "connection_verified_at",
  "last_error",
  "inbound_domain_proven",
  "inbound_domain_proven_at",
  "default_from_email",
  "default_from_name",
  "reply_to_email",
  "resend_api_key_hint",
  "domain_authenticated",
  "dkim_verified",
  "spf_verified",
  "deliverability_score",
  "webhook_url",
  "validation_snapshot",
  "updated_at",
].join(", ");

export class TenantEmailSettingsStorageUnavailableError extends ApiHttpError {
  readonly code = "TENANT_EMAIL_SETTINGS_STORAGE_UNAVAILABLE";

  constructor() {
    super(
      503,
      "Resend settings storage is unavailable in this environment. Apply the email settings migration to persist tenant configuration.",
    );
    this.name = "TenantEmailSettingsStorageUnavailableError";
  }
}

function isTenantEmailSettingsStorageMissing(error: {
  code?: string;
  message?: string;
}): boolean {
  const message = error.message?.toLowerCase() ?? "";

  return (
    message.includes(TENANT_EMAIL_SETTINGS_TABLE) &&
    (error.code === "PGRST205" ||
      error.code === "PGRST202" ||
      error.code === "42P01" ||
      error.code === "42883" ||
      message.includes("schema cache") ||
      message.includes("could not find the table") ||
      message.includes("could not find the function") ||
      message.includes("does not exist"))
  );
}

function settingsError(error: { code?: string; message?: string }): Error {
  if (isTenantEmailSettingsStorageMissing(error))
    return new TenantEmailSettingsStorageUnavailableError();
  return commandHttpError(error, {
    fallback: "The Resend connection could not be saved.",
  });
}

export function isTenantEmailSettingsStorageUnavailable(
  error: unknown,
): error is TenantEmailSettingsStorageUnavailableError {
  return error instanceof TenantEmailSettingsStorageUnavailableError;
}

export async function readTenantEmailSettings(
  client: RequestSessionClient,
): Promise<TenantEmailSettingsRow | null> {
  const { data, error } = await client
    .from(TENANT_EMAIL_SETTINGS_TABLE)
    .select(SETTINGS_COLUMNS)
    .maybeSingle();

  if (error) {
    if (isTenantEmailSettingsStorageMissing(error))
      throw new TenantEmailSettingsStorageUnavailableError();
    throw new ApiHttpError(500, error.message);
  }

  return (data as unknown as TenantEmailSettingsRow | null) ?? null;
}

interface UpsertTenantEmailSettingsInput {
  client: RequestSessionClient;
  tenantId: string;
  defaultFromEmail: string;
  defaultFromName: string;
  replyToEmail?: string;
  encryptedApiKey: string;
  apiKeyHint: string;
  domainAuthenticated: boolean;
  dkimVerified: boolean;
  spfVerified: boolean;
  deliverabilityScore: number;
  validationSnapshot: ResendValidationSnapshot;
  inboundDomainProven: string | null;
  webhookUrl?: string | null;
}

/**
 * Canonical write path for tenant Resend settings.
 *
 * Callers should persist both the snapshot and the synchronized scalar
 * deliverability columns through this function so the connection UI, reporting,
 * and legacy consumers all read consistent state.
 */
export async function upsertTenantEmailSettings(
  input: UpsertTenantEmailSettingsInput,
): Promise<TenantEmailSettingsRow> {
  const { data, error } = await input.client.rpc(
    "upsert_tenant_email_settings",
    {
      p_tenant_id: input.tenantId,
      p_settings: {
        default_from_email: input.defaultFromEmail,
        default_from_name: input.defaultFromName,
        reply_to_email: input.replyToEmail ?? null,
        resend_api_key_encrypted: input.encryptedApiKey,
        resend_api_key_hint: input.apiKeyHint,
        domain_authenticated: input.domainAuthenticated,
        dkim_verified: input.dkimVerified,
        spf_verified: input.spfVerified,
        deliverability_score: input.deliverabilityScore,
        validation_snapshot: input.validationSnapshot,
        inbound_domain_proven: input.inboundDomainProven,
        webhook_url: input.webhookUrl ?? null,
      },
    },
  );
  if (error) throw settingsError(error);
  if (!data || typeof data !== "object")
    throw new ApiHttpError(500, "The Resend connection could not be saved.");
  return data as TenantEmailSettingsRow;
}

export async function disconnectTenantEmailSettings(
  client: RequestSessionClient,
  tenantId: string,
): Promise<TenantEmailSettingsRow | null> {
  const { data, error } = await client.rpc("disconnect_tenant_email_settings", {
    p_tenant_id: tenantId,
  });
  if (error) throw settingsError(error);
  return (data as TenantEmailSettingsRow | null) ?? null;
}
