import {
  createResendValidationSnapshot,
  getFirstBlockingDeliverabilityWarning,
  isResendValidationSendReady,
  parseResendValidationSnapshot,
  RESEND_ERROR_CODES,
  validateResendApiKey,
} from "@asym/email";
import type {
  DeliverabilityWarning,
  DomainAuthentication,
  ResendInboundProof,
} from "@asym/email/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { extractEmailAddress } from "./address";
import { encryptResendApiKey, fingerprintOf } from "./crypto";
import { KEY_READS_MAIL, receivingCaller } from "./receiving/administrator";
import { disconnectDecisionSchema, NO_RECEIVING } from "./receiving/answers";
import type { ReceivingCaller } from "./receiving/administrator";
import type {
  ResendConnectAnswer,
  ResendConnectionStateAnswer,
} from "./resend-answers";
import { receivingMail, recordVerifiedProviderFacts } from "./sender-secrets";
import {
  disconnectTenantEmailSettings,
  isTenantEmailSettingsStorageUnavailable,
  readTenantEmailSettings,
  upsertTenantEmailSettings,
} from "./settings-store";
import type { TenantEmailSettingsRow } from "./settings-store";
import {
  ApiHttpError,
  ensureJsonBody,
  logApiError,
  readJsonBodyOrNull,
} from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";

function provenInboundDomain(
  defaultFromEmail: string,
  listed: DomainAuthentication[] | undefined,
): string | null {
  const senderDomain = extractEmailAddress(defaultFromEmail)?.split("@")[1];

  if (!senderDomain) {
    return null;
  }

  return (listed ?? []).some(
    (domain) => domain.valid && domain.domain.toLowerCase() === senderDomain,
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
  defaultFromEmail: z.email("Default from email must be a valid email address"),
  defaultFromName: z
    .string()
    .min(1, "Default from name is required")
    .max(120, "Default from name is too long"),
  replyToEmail: z
    .email("Reply-to email must be a valid email address")
    .optional(),
});

function statusFromResendCode(errorCode?: string): number {
  if (!errorCode) {
    return 400;
  }

  switch (errorCode) {
    case RESEND_ERROR_CODES.UNAUTHORIZED: {
      return 401;
    }

    case RESEND_ERROR_CODES.FORBIDDEN: {
      return 403;
    }

    case RESEND_ERROR_CODES.RATE_LIMITED: {
      return 429;
    }

    case RESEND_ERROR_CODES.CONFLICT: {
      return 409;
    }

    case RESEND_ERROR_CODES.INVALID_API_KEY:
    case RESEND_ERROR_CODES.VALIDATION_ERROR: {
      return 400;
    }

    case RESEND_ERROR_CODES.SERVER_ERROR: {
      return 502;
    }

    default: {
      return 400;
    }
  }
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

function warningsForInboundRecovery(
  status: string | null,
): DeliverabilityWarning[] {
  if (status === "inbound_recovery_incomplete") {
    return [RECOVERY_INCOMPLETE];
  }

  if (status === "inbound_recovery_pending") {
    return [RECOVERY_PENDING];
  }

  return [];
}

async function checkReceivingAgain(caller: ReceivingCaller): Promise<void> {
  try {
    await receivingMail.check(caller);
  } catch (error) {
    logApiError("email.connect.check_receiving", error);
  }
}

const ADMINISTRATOR = { tenantAdministrator: true } as const;

export const GET = withOperation(async ({ sessionClient }) => {
  let storedSettings;

  try {
    storedSettings = await readTenantEmailSettings(sessionClient);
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
      } satisfies ResendConnectionStateAnswer,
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
      } satisfies ResendConnectionStateAnswer,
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
      } satisfies ResendConnectionStateAnswer,
      { status: 200 },
    );
  }

  const validationSnapshot = parseResendValidationSnapshot(
    storedSettings.validation_snapshot,
  );

  const recoveryWarnings = warningsForInboundRecovery(
    storedSettings.last_error,
  );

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
      } satisfies ResendConnectionStateAnswer,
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
    } satisfies ResendConnectionStateAnswer,
    { status: 200 },
  );
}, ADMINISTRATOR);

export function createConnectHandler(validate: typeof validateResendApiKey) {
  return withOperation(async ({ auth, request, sessionClient }) => {
    const body = connectResendSchema.parse(await ensureJsonBody(request));
    const caller = receivingCaller(auth);

    if (await receivingMail.isReceivingKey(caller, body.apiKey)) {
      return NextResponse.json(
        {
          success: false,
          sendReady: false,
          error: KEY_READS_MAIL,
        } satisfies ResendConnectAnswer,
        { status: 422 },
      );
    }

    const validation = await validate(body.apiKey, {
      defaultFromEmail: body.defaultFromEmail,
    });

    if (!validation.valid) {
      return NextResponse.json(
        {
          success: false,
          sendReady: false,
          error: validation.error ?? "Failed to validate Resend API key",
        } satisfies ResendConnectAnswer,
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
        } satisfies ResendConnectAnswer,
        { status: 422 },
      );
    }

    const validationSnapshot = createResendValidationSnapshot(validation);
    let proof: ResendInboundProof | undefined;
    let persisted = true;
    let warnings = validationSnapshot.warnings;

    try {
      const saved = await upsertTenantEmailSettings({
        client: sessionClient,
        tenantId: auth.tenantId,
        defaultFromEmail: body.defaultFromEmail,
        defaultFromName: body.defaultFromName,
        replyToEmail: body.replyToEmail,
        encryptedApiKey: encryptResendApiKey(body.apiKey),
        apiKeyHint: getApiKeyHint(body.apiKey),
        apiKeyFingerprint: fingerprintOf(body.apiKey.trim()),
      });

      if (!saved.connection_verified_at) {
        throw new ApiHttpError(
          500,
          "The Resend connection could not be saved.",
        );
      }

      const settings =
        (await recordVerifiedProviderFacts({
          membershipId: auth.assignment?.assignmentId,
          actorUserId: auth.userId,
          connectionVerifiedAt: saved.connection_verified_at,
          facts: {
            domainAuthenticated: validationSnapshot.domainAuthenticated,
            dkimVerified: validationSnapshot.dkimVerified,
            spfVerified: validationSnapshot.spfVerified,
            deliverabilityScore: validationSnapshot.deliverabilityScore,
            validationSnapshot,
            inboundDomainProven: provenInboundDomain(
              body.defaultFromEmail,
              validation.domainAuthentication,
            ),
          },
        })) ?? saved;

      proof = inboundProof(settings);
      warnings = [
        ...warnings,
        ...warningsForInboundRecovery(settings.last_error),
      ];
    } catch (error) {
      if (!isTenantEmailSettingsStorageUnavailable(error)) {
        throw error;
      }

      persisted = false;
      warnings = [...warnings, getStorageUnavailableWarning()];
    }

    if (persisted) {
      await checkReceivingAgain(caller);
    }

    return NextResponse.json(
      {
        success: true,
        sendReady: isResendValidationSendReady({
          ...validationSnapshot,
          warnings,
        }),
        inboundProof: proof,
        connectionId: persisted ? `${auth.tenantId}:resend` : undefined,
        apiKeyHint: getApiKeyHint(body.apiKey),
        validatedAt: validationSnapshot.validatedAt,
        senderIdentities: validationSnapshot.senderIdentities,
        domainAuthentication: validationSnapshot.domainAuthentication,
        deliverabilityScore: validationSnapshot.deliverabilityScore,
        warnings,
        persisted,
      } satisfies ResendConnectAnswer,
      { status: 200 },
    );
  }, ADMINISTRATOR);
}

export const POST = createConnectHandler(validateResendApiKey);

export const DELETE = withOperation(
  async ({ auth, sessionClient, request }) => {
    const decision = disconnectDecisionSchema.parse(
      (await readJsonBodyOrNull(request)) ?? NO_RECEIVING,
    );

    let persisted = true;

    try {
      await disconnectTenantEmailSettings(
        sessionClient,
        auth.tenantId,
        decision,
      );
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
      } satisfies ResendConnectionStateAnswer,
      { status: 200 },
    );
  },
  { ...ADMINISTRATOR, freshProof: true },
);
