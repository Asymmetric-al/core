import type { getAuthContext } from "@asym/auth/context";
import { getAdminClient } from "@asym/database/supabase/admin";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { toJsonObject } from "@asym/database/types";
import {
  getFirstBlockingDeliverabilityWarning,
  sendPreparedEmail,
  toTestSendBlockingErrorCode,
  validateResendApiKey,
} from "@asym/email";
import { readReceivingAccount, readReceivingDomain } from "@asym/email/resend";
import { NextResponse } from "next/server";
import { z } from "zod";

import { decryptResendApiKey, fingerprintOf } from "./crypto";
import { deliverFrozenMail } from "./frozen-mail";
import type { FrozenMailDependencies, FrozenMailRecord } from "./frozen-mail";
import { isFrozenMailOn } from "./frozen-mail-switch";
import { suppressionAudit } from "./gateway-core";
import { dispatchInboundMessage } from "./inbound-delivery";
import { KEY_READS_MAIL } from "./receiving/administrator";
import { receivingIngressOperations } from "./receiving/ingress";
import type { ReceivingIngress } from "./receiving/ingress";
import { receivingOperations } from "./receiving/operations";
import type { ReceivingOperations } from "./receiving/operations";
import { storedReceivingSecretsOf } from "./receiving/stored-secrets";
import type { ReplyCheckRecord } from "./reply-check-parts";
import { replyCheckServer } from "./reply-check-server";
import type { ResendTestSendAnswer } from "./resend-answers";
import { parseTenantEmailSettingsRow } from "./settings-store";
import type { TenantEmailSettingsRow } from "./settings-store";
import { deliverTestSend, statusFromErrorCode } from "./test-send-mail";
import { ApiHttpError } from "../shared/http-errors";

import type {
  MailContent,
  MailDependencies,
  MailSender,
  MailSubmission,
} from "./gateway-core";
import type {
  StoredReceivingSecrets,
  StoredTenantEmailKeys,
} from "./key-rotation";
import type { ResendValidationSnapshot } from "@asym/email/types";

type HubClient = NonNullable<ReturnType<typeof getAdminClient>["client"]>;

function hubClient(): HubClient {
  const { client, error } = getAdminClient();

  if (!client) {
    throw new ApiHttpError(503, error || "Admin client unavailable");
  }

  return client;
}

const senderRowSchema = z.object({
  id: z.string(),
  tenant_id: z.string(),
  is_connected: z.boolean(),
  domain_authenticated: z.boolean(),
  default_from_email: z.string().nullable(),
  default_from_name: z.string().nullable(),
  reply_to_email: z.string().nullable(),
  resend_api_key_encrypted: z.string().nullable(),
});

export type TenantSenderRow = z.infer<typeof senderRowSchema>;

const testSenderSchema = z.object({
  id: z.string(),
  is_connected: z.boolean(),
  default_from_email: z.string().nullable(),
  default_from_name: z.string().nullable(),
  reply_to_email: z.string().nullable(),
  resend_api_key_encrypted: z.string().nullable(),
});

export async function readSystemTenantSender(
  tenantId: string,
): Promise<TenantSenderRow | null> {
  const { data, error } = await hubClient().rpc("mail_read_tenant_sender", {
    p_tenant_id: tenantId,
  });

  if (error) {
    throw new ApiHttpError(500, error.message, undefined, error.code);
  }

  return data === null ? null : senderRowSchema.parse(data);
}

export function frozenMailDependencies(
  client: AdminSupabaseClient,
): FrozenMailDependencies {
  return {
    isEnabled: isFrozenMailOn,
    readSender: readSystemTenantSender,
    sendPreparedEmail,
    audit: suppressionAudit(client),
  };
}

export async function deliverFrozenMailNow(
  record: FrozenMailRecord,
): Promise<void> {
  const client = hubClient();

  await deliverFrozenMail(client, record, frozenMailDependencies(client));
}

const replyChecks = replyCheckServer({
  client: hubClient,
  readSender: readSystemTenantSender,
});

export const openReplyCheckLetters = replyChecks.openLetters;

export const tryReplyMailboxCode = replyChecks.tryCode;

export async function deliverReplyCheck(
  record: ReplyCheckRecord,
): Promise<void> {
  await deliverFrozenMailNow(record);
}

export const storedTenantEmailKeys: StoredTenantEmailKeys = {
  async list(afterTenantId, limit) {
    const holdingKey = hubClient()
      .from("tenant_email_settings")
      .select("tenant_id, resend_api_key_encrypted")
      .not("resend_api_key_encrypted", "is", null);

    const { data, error } = await (
      afterTenantId === null
        ? holdingKey
        : holdingKey.gt("tenant_id", afterTenantId)
    )
      .order("tenant_id", { ascending: true })
      .limit(limit);

    if (error) {
      throw new ApiHttpError(500, error.message, undefined, error.code);
    }

    const rows: Pick<
      TenantSenderRow,
      "tenant_id" | "resend_api_key_encrypted"
    >[] = data ?? [];

    return rows.map((row) => {
      if (row.resend_api_key_encrypted === null) {
        throw new ApiHttpError(
          500,
          "A tenant email settings row read for its stored key holds none.",
        );
      }

      return {
        tenantId: row.tenant_id,
        encryptedApiKey: row.resend_api_key_encrypted,
      };
    });
  },

  async replace(tenantId, expected, next) {
    const { data, error } = await hubClient()
      .from("tenant_email_settings")
      .update({ resend_api_key_encrypted: next })
      .eq("tenant_id", tenantId)
      .eq("resend_api_key_encrypted", expected)
      .select("tenant_id");

    if (error) {
      throw new ApiHttpError(500, error.message, undefined, error.code);
    }

    return (data ?? []).length > 0;
  },
};

export interface AuthorizedTestSendInput {
  tenantId: string;
  membershipId: string | null | undefined;
  actorUserId: string;
  askerId: string;
  toEmail: string;
  apiKey?: string;
  fromEmail?: string;
  fromName?: string;
  replyToEmail?: string | null;
  replyToFromSettings: boolean;
  refusals: { apiKey: string; fromEmail: string; fromName: string };
  keyPrefix: string;
  templateId?: string | null;
  templateVersionId?: string | null;
  compose: (sender: MailSender) => Promise<ComposedTestMail> | ComposedTestMail;
  includeWarnings: boolean;
}

interface ComposedTestMail {
  content: MailContent;
  metadata: MailSubmission["metadata"];
}

const NOT_ADMINISTRATOR =
  "Tenant administrator access is required to send a test email.";

async function readTestSender(
  client: HubClient,
  membershipId: string,
  actorUserId: string,
) {
  const { data, error } = await client.rpc("mail_read_test_sender", {
    p_membership_id: membershipId,
    p_actor_user_id: actorUserId,
  });

  if (error) {
    if (error.code === "42501") {
      throw new ApiHttpError(403, NOT_ADMINISTRATOR, undefined, error.code);
    }

    throw new ApiHttpError(500, error.message, undefined, error.code);
  }

  return data === null ? null : testSenderSchema.parse(data);
}

function refusal(
  body: ResendTestSendAnswer,
  status: number,
): NextResponse<ResendTestSendAnswer> {
  return NextResponse.json(body, { status });
}

export interface TestSendProvider {
  validateResendApiKey: typeof validateResendApiKey;
  sendEmail: MailDependencies["sendEmail"];
}

export interface TestSendPorts {
  readAuth: typeof getAuthContext;
  provider: TestSendProvider;
}

export async function deliverAuthorizedTestSend(
  input: AuthorizedTestSendInput,
  provider?: TestSendProvider,
): Promise<NextResponse> {
  if (!input.membershipId) {
    throw new ApiHttpError(403, NOT_ADMINISTRATOR, undefined, "42501");
  }

  if (
    input.apiKey !== undefined &&
    (await receivingMail.isReceivingKey(input, input.apiKey))
  ) {
    return refusal({ success: false, error: KEY_READS_MAIL }, 422);
  }

  const client = hubClient();

  const stored = await readTestSender(
    client,
    input.membershipId,
    input.actorUserId,
  );

  const storedKey =
    input.apiKey === undefined ? stored?.resend_api_key_encrypted : null;

  const apiKey =
    input.apiKey ?? (storedKey ? decryptResendApiKey(storedKey) : null);

  if (!apiKey) {
    throw new ApiHttpError(400, input.refusals.apiKey);
  }

  const fromEmail = input.fromEmail ?? stored?.default_from_email;

  if (!fromEmail) {
    throw new ApiHttpError(400, input.refusals.fromEmail);
  }

  const fromName = input.fromName ?? stored?.default_from_name;

  if (!fromName) {
    throw new ApiHttpError(400, input.refusals.fromName);
  }

  const sender: MailSender = {
    apiKey,
    fromEmail,
    fromName,
    replyToEmail: input.replyToFromSettings
      ? (input.replyToEmail ?? stored?.reply_to_email ?? null)
      : null,
  };

  const validate = provider?.validateResendApiKey ?? validateResendApiKey;

  const validation = await validate(apiKey, {
    defaultFromEmail: fromEmail,
  });

  if (!validation.valid) {
    return refusal(
      {
        success: false,
        error: validation.error ?? "Failed to validate Resend API key",
        code: validation.errorCode,
      },
      statusFromErrorCode(validation.errorCode),
    );
  }

  const blockingWarning = getFirstBlockingDeliverabilityWarning(
    validation.warnings,
  );

  if (blockingWarning) {
    return refusal(
      {
        success: false,
        error: blockingWarning.message,
        code: toTestSendBlockingErrorCode(blockingWarning),
      },
      422,
    );
  }

  const composed = await input.compose(sender);

  return await deliverTestSend({
    supabaseAdmin: client,
    tenantId: input.tenantId,
    askerId: input.askerId,
    settingsId: stored?.id ?? null,
    toEmail: input.toEmail,
    sender,
    keyPrefix: input.keyPrefix,
    metadata: storedKey
      ? { ...composed.metadata, connection_key: fingerprintOf(storedKey) }
      : composed.metadata,
    templateId: input.templateId ?? null,
    templateVersionId: input.templateVersionId ?? null,
    content: composed.content,
    warnings: input.includeWarnings ? validation.warnings : undefined,
    sendEmail: provider?.sendEmail,
  });
}

export interface VerifiedProviderFactsInput {
  membershipId: string | null | undefined;
  actorUserId: string;
  connectionVerifiedAt: string;
  facts: {
    domainAuthenticated: boolean;
    dkimVerified: boolean;
    spfVerified: boolean;
    deliverabilityScore: number;
    validationSnapshot: ResendValidationSnapshot;
    inboundDomainProven: string | null;
  };
}

const NOT_CONNECTION_ADMINISTRATOR =
  "Tenant administrator access is required to manage the Resend connection.";

export async function recordVerifiedProviderFacts(
  input: VerifiedProviderFactsInput,
): Promise<TenantEmailSettingsRow | null> {
  if (!input.membershipId) {
    throw new ApiHttpError(
      403,
      NOT_CONNECTION_ADMINISTRATOR,
      undefined,
      "42501",
    );
  }

  const { data, error } = await hubClient().rpc(
    "record_tenant_email_provider_facts",
    {
      p_membership_id: input.membershipId,
      p_actor_user_id: input.actorUserId,
      p_connection_verified_at: input.connectionVerifiedAt,
      p_facts: toJsonObject({
        domain_authenticated: input.facts.domainAuthenticated,
        dkim_verified: input.facts.dkimVerified,
        spf_verified: input.facts.spfVerified,
        deliverability_score: input.facts.deliverabilityScore,
        validation_snapshot: input.facts.validationSnapshot,
        inbound_domain_proven: input.facts.inboundDomainProven,
      }),
    },
  );

  if (error) {
    if (error.code === "42501") {
      throw new ApiHttpError(
        403,
        NOT_CONNECTION_ADMINISTRATOR,
        undefined,
        error.code,
      );
    }

    throw new ApiHttpError(500, error.message, undefined, error.code);
  }

  if (data === null) {
    return null;
  }

  const row = parseTenantEmailSettingsRow(data);

  if (!row) {
    throw new ApiHttpError(500, "The provider facts could not be recorded.");
  }

  return row;
}

export const receivingMail: ReceivingOperations = receivingOperations({
  client: hubClient,
  readDomain: readReceivingDomain,
  readAccount: readReceivingAccount,
  readSender: readSystemTenantSender,
});

export const storedReceivingSecrets: StoredReceivingSecrets =
  storedReceivingSecretsOf(hubClient);

export const receivingIngress: ReceivingIngress = receivingIngressOperations({
  client: hubClient,
  handOver: dispatchInboundMessage,
});
