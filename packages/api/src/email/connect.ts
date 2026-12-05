import {
  getAuthContext,
  requireTenantAdministrator,
  type AuthenticatedContext,
} from "@asym/auth/context";
import {
  createResendValidationSnapshot,
  getFirstBlockingDeliverabilityWarning,
  isResendValidationSendReady,
  parseResendValidationSnapshot,
  RESEND_ERROR_CODES,
  validateResendApiKey,
} from "@asym/email";
import {
  type ConnectResendRequest,
  type ConnectResendResponse,
  type DeliverabilityWarning,
  type DomainAuthentication,
  type ResendConnectionStateResponse,
  type ResendInboundProof,
} from "@asym/email/types";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { extractEmailAddress } from "./address";
import { encryptResendApiKey } from "./crypto";
import { recoverInboundReplies } from "./inbound-recovery";
import {
  disconnectTenantEmailSettings,
  finishInboundRecovery,
  isTenantEmailSettingsStorageUnavailable,
  readTenantEmailSettings,
  type TenantEmailSettingsRow,
  upsertTenantEmailSettings,
} from "./settings-store";
import { ensureJsonBody, toErrorResponse } from "../shared/http-errors";

function provenInboundDomain(
  defaultFromEmail: string,
  listed: DomainAuthentication[] | undefined,
): string | null {
  const senderDomain = extractEmailAddress(defaultFromEmail)?.split("@")[1];
  if (!senderDomain) return null;
  return (listed ?? []).some(
    (domain) =>
      domain.valid === true && domain.domain.toLowerCase() === senderDomain,
  )
    ? senderDomain
    : null;
}

function inboundProof(settings: TenantEmailSettingsRow): ResendInboundProof {
  const domain =
    extractEmailAddress(settings.default_from_email)?.split("@")[1] ?? null;
  if (domain && domain === settings.inbound_domain_proven?.toLowerCase()) {
    return {
      status: "proved",
      domain,
      provedAt: settings.inbound_domain_proven_at,
    };
  }
  return { status: "unproved", domain };
}

const connectResendSchema = z.object({
  apiKey: z.string().min(1, "Resend API key is required"),
  defaultFromEmail: z
    .string()
    .email("Default from email must be a valid email address"),
  defaultFromName: z
    .string()
    .min(1, "Default from name is required")
    .max(120, "Default from name is too long"),
  replyToEmail: z
    .string()
    .email("Reply-to email must be a valid email address")
    .optional(),
});

function statusFromResendCode(errorCode?: string): number {
  switch (errorCode) {
    case RESEND_ERROR_CODES.UNAUTHORIZED:
      return 401;
    case RESEND_ERROR_CODES.FORBIDDEN:
      return 403;
    case RESEND_ERROR_CODES.RATE_LIMITED:
      return 429;
    case RESEND_ERROR_CODES.CONFLICT:
      return 409;
    case RESEND_ERROR_CODES.INVALID_API_KEY:
    case RESEND_ERROR_CODES.VALIDATION_ERROR:
      return 400;
    case RESEND_ERROR_CODES.SERVER_ERROR:
      return 502;
    default:
      return 400;
  }
}

async function requireAdminContext(
  request?: Request,
): Promise<AuthenticatedContext> {
  const auth = await getAuthContext(request);
  requireTenantAdministrator(auth);
  return auth as AuthenticatedContext;
}

function getApiKeyHint(apiKey: string): string {
  const suffix = apiKey.slice(-4);
  return suffix.padStart(4, "*");
}

function getStorageUnavailableWarning(): DeliverabilityWarning {
  return {
    code: "EMAIL_SETTINGS_STORAGE_UNAVAILABLE",
    severity: "warning",
    message:
      "This environment cannot persist Resend settings yet. The API key can be validated and used for this session, but the connection will not survive a page refresh until the email settings migration is applied.",
  };
}

function getRevalidationRequiredWarning(): DeliverabilityWarning {
  return {
    code: "RESEND_CONNECTION_REQUIRES_REVALIDATION",
    severity: "warning",
    message:
      "This Resend connection was saved before validation metadata was persisted. Reconnect once to refresh verified domains, sender suggestions, and send readiness.",
  };
}

const RECOVERY_INCOMPLETE: DeliverabilityWarning = {
  code: "INBOUND_RECOVERY_INCOMPLETE",
  severity: "warning",
  message:
    "Recent replies could not all be recovered. Connect again with a full-access key to retry.",
};
const RECOVERY_PENDING: DeliverabilityWarning = {
  code: "INBOUND_RECOVERY_PENDING",
  severity: "info",
  message:
    "Core is checking recent replies. If this notice persists, connect again to retry.",
};

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireAdminContext(request);
    let storedSettings;

    try {
      storedSettings = await readTenantEmailSettings(ctx.tenantId);
    } catch (error) {
      if (!isTenantEmailSettingsStorageUnavailable(error)) {
        throw error;
      }

      return NextResponse.json(
        {
          success: true,
          connected: false,
          sendReady: false,
          persisted: false,
          warnings: [getStorageUnavailableWarning()],
        } satisfies ResendConnectionStateResponse,
        { status: 200 },
      );
    }

    if (!storedSettings) {
      return NextResponse.json(
        {
          success: true,
          connected: false,
          sendReady: false,
          persisted: true,
        } satisfies ResendConnectionStateResponse,
        { status: 200 },
      );
    }

    if (!storedSettings.is_connected) {
      return NextResponse.json(
        {
          success: true,
          connected: false,
          sendReady: false,
          defaultFromEmail: storedSettings.default_from_email,
          defaultFromName: storedSettings.default_from_name,
          replyToEmail: storedSettings.reply_to_email,
          persisted: true,
        } satisfies ResendConnectionStateResponse,
        { status: 200 },
      );
    }

    const validationSnapshot = parseResendValidationSnapshot(
      storedSettings.validation_snapshot,
    );

    const recoveryWarnings =
      storedSettings.last_error === "inbound_recovery_incomplete"
        ? [RECOVERY_INCOMPLETE]
        : storedSettings.last_error === "inbound_recovery_pending"
          ? [RECOVERY_PENDING]
          : [];
    if (!validationSnapshot) {
      return NextResponse.json(
        {
          success: true,
          connected: true,
          inboundProof: inboundProof(storedSettings),
          sendReady: false,
          apiKeyHint: storedSettings.resend_api_key_hint,
          defaultFromEmail: storedSettings.default_from_email,
          defaultFromName: storedSettings.default_from_name,
          replyToEmail: storedSettings.reply_to_email,
          warnings: [getRevalidationRequiredWarning(), ...recoveryWarnings],
          persisted: true,
        } satisfies ResendConnectionStateResponse,
        { status: 200 },
      );
    }

    return NextResponse.json(
      {
        success: true,
        connected: true,
        inboundProof: inboundProof(storedSettings),
        sendReady: isResendValidationSendReady(validationSnapshot),
        apiKeyHint: storedSettings.resend_api_key_hint,
        validatedAt: validationSnapshot.validatedAt,
        defaultFromEmail: storedSettings.default_from_email,
        defaultFromName: storedSettings.default_from_name,
        replyToEmail: storedSettings.reply_to_email,
        senderIdentities: validationSnapshot.senderIdentities,
        domainAuthentication: validationSnapshot.domainAuthentication,
        deliverabilityScore: validationSnapshot.deliverabilityScore,
        warnings: [...validationSnapshot.warnings, ...recoveryWarnings],
        persisted: true,
      } satisfies ResendConnectionStateResponse,
      { status: 200 },
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requireAdminContext(request);

    const body = connectResendSchema.parse(
      await ensureJsonBody(request),
    ) as ConnectResendRequest;
    const validation = await validateResendApiKey(body.apiKey, {
      defaultFromEmail: body.defaultFromEmail,
    });

    if (!validation.valid) {
      return NextResponse.json(
        {
          success: false,
          sendReady: false,
          error: validation.error ?? "Failed to validate Resend API key",
        } satisfies ConnectResendResponse,
        { status: statusFromResendCode(validation.errorCode) },
      );
    }

    const blockingWarning = getFirstBlockingDeliverabilityWarning(
      validation.warnings,
    );
    if (blockingWarning) {
      return NextResponse.json(
        {
          success: false,
          sendReady: false,
          error: blockingWarning.message,
          warnings: validation.warnings,
        } satisfies ConnectResendResponse,
        { status: 422 },
      );
    }

    const validationSnapshot = createResendValidationSnapshot(validation);
    let proof: ResendInboundProof | undefined;
    let verifiedAt: string | null = null;
    let persisted = true;
    let warnings = validationSnapshot.warnings;

    try {
      const settings = await upsertTenantEmailSettings({
        tenantId: ctx.tenantId,
        defaultFromEmail: body.defaultFromEmail,
        defaultFromName: body.defaultFromName,
        replyToEmail: body.replyToEmail,
        encryptedApiKey: encryptResendApiKey(body.apiKey),
        apiKeyHint: getApiKeyHint(body.apiKey),
        domainAuthenticated: validationSnapshot.domainAuthenticated,
        dkimVerified: validationSnapshot.dkimVerified,
        spfVerified: validationSnapshot.spfVerified,
        deliverabilityScore: validationSnapshot.deliverabilityScore,
        validationSnapshot,
        inboundDomainProven: provenInboundDomain(
          body.defaultFromEmail,
          validation.domainAuthentication,
        ),
      });
      proof = inboundProof(settings);
      verifiedAt = settings.connection_verified_at;
    } catch (error) {
      if (!isTenantEmailSettingsStorageUnavailable(error)) {
        throw error;
      }

      persisted = false;
      warnings = [...warnings, getStorageUnavailableWarning()];
    }

    if (proof?.status === "proved" && verifiedAt) {
      let complete = true;
      try {
        await recoverInboundReplies(ctx.tenantId, verifiedAt, body.apiKey);
      } catch {
        complete = false;
        warnings = [...warnings, RECOVERY_INCOMPLETE];
      }
      try {
        await finishInboundRecovery(ctx.tenantId, verifiedAt, complete);
      } catch {
        if (complete) warnings = [...warnings, RECOVERY_PENDING];
      }
    }
    return NextResponse.json(
      {
        success: true,
        sendReady: isResendValidationSendReady({
          ...validationSnapshot,
          warnings,
        }),
        inboundProof: proof,
        connectionId: persisted ? `${ctx.tenantId}:resend` : undefined,
        apiKeyHint: getApiKeyHint(body.apiKey),
        validatedAt: validationSnapshot.validatedAt,
        senderIdentities: validationSnapshot.senderIdentities,
        domainAuthentication: validationSnapshot.domainAuthentication,
        deliverabilityScore: validationSnapshot.deliverabilityScore,
        warnings,
        persisted,
      } satisfies ConnectResendResponse,
      { status: 200 },
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const ctx = await requireAdminContext(request);
    let persisted = true;

    try {
      await disconnectTenantEmailSettings(ctx.tenantId);
    } catch (error) {
      if (!isTenantEmailSettingsStorageUnavailable(error)) {
        throw error;
      }

      persisted = false;
    }

    return NextResponse.json(
      {
        success: true,
        connected: false,
        sendReady: false,
        persisted,
      } satisfies ResendConnectionStateResponse,
      { status: 200 },
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}
