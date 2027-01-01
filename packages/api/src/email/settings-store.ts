import { parseResendValidationSnapshot } from "@asym/email";
import type { ResendValidationSnapshot } from "@asym/email/types";
import { z } from "zod";

import { commandHttpError } from "../shared/command-rpc";
import { ApiHttpError } from "../shared/http-errors";

import { KEY_READS_MAIL } from "./receiving/administrator";
import type { DisconnectDecision } from "./receiving/answers";
import type { RequestSessionClient } from "../shared/request-session-client";
import type { Json } from "@asym/database/types";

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

const tenantEmailSettingsRowSchema = z.object({
  id: z.string(),
  tenant_id: z.string(),
  is_connected: z.boolean(),
  connection_verified_at: z.string().nullable(),
  last_error: z.string().nullable(),
  inbound_domain_proven: z.string().nullable(),
  inbound_domain_proven_at: z.string().nullable(),
  default_from_email: z.string().nullable(),
  default_from_name: z.string().nullable(),
  reply_to_email: z.string().nullable(),
  resend_api_key_hint: z.string().nullable(),
  domain_authenticated: z.boolean(),
  dkim_verified: z.boolean(),
  spf_verified: z.boolean(),
  deliverability_score: z.number().nullable(),
  webhook_url: z.string().nullable(),
  validation_snapshot: z.json().catch(null).optional(),
  updated_at: z.string(),
});

export function parseTenantEmailSettingsRow(
  value: Json,
): TenantEmailSettingsRow | null {
  const parsed = tenantEmailSettingsRowSchema.safeParse(value);

  if (!parsed.success) {
    return null;
  }

  return {
    ...parsed.data,
    validation_snapshot: parseResendValidationSnapshot(
      parsed.data.validation_snapshot,
    ),
  };
}

const SETTINGS_COLUMNS =
  "id, tenant_id, is_connected, connection_verified_at, last_error, inbound_domain_proven, inbound_domain_proven_at, default_from_email, default_from_name, reply_to_email, resend_api_key_hint, domain_authenticated, dkim_verified, spf_verified, deliverability_score, webhook_url, validation_snapshot, updated_at" as const;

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
  if (isTenantEmailSettingsStorageMissing(error)) {
    return new TenantEmailSettingsStorageUnavailableError();
  }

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
    if (isTenantEmailSettingsStorageMissing(error)) {
      throw new TenantEmailSettingsStorageUnavailableError();
    }

    throw new ApiHttpError(500, error.message);
  }

  return data ? parseTenantEmailSettingsRow(data) : null;
}

interface UpsertTenantEmailSettingsInput {
  client: RequestSessionClient;
  tenantId: string;
  defaultFromEmail: string;
  defaultFromName: string;
  replyToEmail?: string;
  encryptedApiKey: string;
  apiKeyHint: string;
  apiKeyFingerprint: string;
  webhookUrl?: string | null;
}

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
        resend_api_key_fingerprint: input.apiKeyFingerprint,
        webhook_url: input.webhookUrl ?? null,
      },
    },
  );

  if (error?.message === "key_saved_for_receiving") {
    throw new ApiHttpError(422, KEY_READS_MAIL);
  }

  if (error) {
    throw settingsError(error);
  }

  const row = parseTenantEmailSettingsRow(data);

  if (!row) {
    throw new ApiHttpError(500, "The Resend connection could not be saved.");
  }

  return row;
}

export async function disconnectTenantEmailSettings(
  client: RequestSessionClient,
  tenantId: string,
  decision: DisconnectDecision,
): Promise<TenantEmailSettingsRow | null> {
  const { data, error } = await client.rpc(
    "disconnect_tenant_email_after_review",
    {
      p_tenant_id: tenantId,
      p_impact: decision,
    },
  );

  if (error?.code === "PGRST202" || error?.code === "42883") {
    throw new ApiHttpError(
      503,
      "Disconnect is unavailable. Refresh the settings and try again.",
    );
  }

  if (error?.code === "40001" && error.message === "receiving_impact_changed") {
    throw new ApiHttpError(
      409,
      "Receiving changed. Review the new details before disconnecting. If this page doesn’t show them, reload it.",
    );
  }

  if (error) {
    throw settingsError(error);
  }

  return parseTenantEmailSettingsRow(data);
}
