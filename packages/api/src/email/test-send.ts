import {
  getAuthContext,
  requireTenantAdministrator,
  type AuthenticatedContext,
} from "@asym/auth/context";
import { getAdminClient } from "@asym/database/supabase/admin";
import {
  getFirstBlockingDeliverabilityWarning,
  testEmailContent,
  toTestSendBlockingErrorCode,
  validateResendApiKey,
} from "@asym/email";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { decryptResendApiKey } from "./crypto";
import { type ResendTestSendAnswer } from "./resend-answers";
import {
  isTenantEmailSettingsStorageUnavailable,
  readTenantEmailSettings,
} from "./settings-store";
import { deliverTestSend, statusFromErrorCode } from "./test-send-mail";
import {
  ApiHttpError,
  ensureJsonBody,
  toErrorResponse,
} from "../shared/http-errors";

const sendTestEmailSchema = z.object({
  apiKey: z.string().min(1, "Resend API key is required").optional(),
  toEmail: z.string().email("Recipient email must be a valid email address"),
  fromEmail: z
    .string()
    .email("From email must be a valid email address")
    .optional(),
  fromName: z
    .string()
    .min(1, "From name is required")
    .max(120, "From name is too long")
    .optional(),
});

export async function POST(request: NextRequest) {
  try {
    const auth = await getAuthContext(request);
    requireTenantAdministrator(auth);
    const ctx = auth as AuthenticatedContext;

    const body = sendTestEmailSchema.parse(await ensureJsonBody(request));
    let storedSettings = null;

    try {
      storedSettings = await readTenantEmailSettings(ctx.tenantId);
    } catch (error) {
      if (!isTenantEmailSettingsStorageUnavailable(error)) {
        throw error;
      }
    }

    const resolvedApiKey =
      body.apiKey ??
      (storedSettings?.resend_api_key_encrypted
        ? decryptResendApiKey(storedSettings.resend_api_key_encrypted)
        : null);
    if (!resolvedApiKey) {
      throw new ApiHttpError(
        400,
        "Resend API key is required. Connect Resend first or pass apiKey explicitly.",
      );
    }

    const resolvedFromEmail =
      body.fromEmail ?? storedSettings?.default_from_email;
    if (!resolvedFromEmail) {
      throw new ApiHttpError(
        400,
        "From email is required. Configure a default sender or pass fromEmail.",
      );
    }

    const resolvedFromName = body.fromName ?? storedSettings?.default_from_name;
    if (!resolvedFromName) {
      throw new ApiHttpError(
        400,
        "From name is required. Configure a default sender or pass fromName.",
      );
    }

    const validation = await validateResendApiKey(resolvedApiKey, {
      defaultFromEmail: resolvedFromEmail,
    });

    if (!validation.valid) {
      return NextResponse.json(
        {
          success: false,
          error: validation.error ?? "Failed to validate Resend API key",
          code: validation.errorCode,
        } satisfies ResendTestSendAnswer,
        { status: statusFromErrorCode(validation.errorCode) },
      );
    }

    const blockingWarning = getFirstBlockingDeliverabilityWarning(
      validation.warnings,
    );
    if (blockingWarning) {
      return NextResponse.json(
        {
          success: false,
          error: blockingWarning.message,
          code: toTestSendBlockingErrorCode(blockingWarning),
        } satisfies ResendTestSendAnswer,
        { status: 422 },
      );
    }

    const { client: supabaseAdmin } = getAdminClient();
    return await deliverTestSend({
      supabaseAdmin,
      tenantId: ctx.tenantId,
      askerId: ctx.profileId,
      settingsId: storedSettings?.id ?? null,
      toEmail: body.toEmail,
      sender: {
        apiKey: resolvedApiKey,
        fromEmail: resolvedFromEmail,
        fromName: resolvedFromName,
        replyToEmail: null,
      },
      keyPrefix: `test-send/${ctx.tenantId}`,
      metadata: { source: "admin_test_send" },
      content: testEmailContent({
        fromEmail: resolvedFromEmail,
        fromName: resolvedFromName,
        toEmail: body.toEmail,
      }),
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
