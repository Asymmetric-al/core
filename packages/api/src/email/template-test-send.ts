import {
  getAuthContext,
  requireTenantAdministrator,
  type AuthenticatedContext,
} from "@asym/auth/context";
import { getAdminClient } from "@asym/database/supabase/admin";
import {
  getFirstBlockingDeliverabilityWarning,
  toTestSendBlockingErrorCode,
  validateResendApiKey,
} from "@asym/email";
import { renderTemplateForRecipient } from "@asym/email/merge-tag-render";
import {
  getMergeTagSamples,
  organizationWebsiteMergeTagSamples,
} from "@asym/email/merge-tags";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { decryptResendApiKey } from "./crypto";
import { type ResendTestSendAnswer } from "./resend-answers";
import {
  isTenantEmailSettingsStorageUnavailable,
  readTenantEmailSettings,
} from "./settings-store";
import {
  listEmailTemplateVersions,
  requireEmailTemplate,
} from "./template-store";
import { deliverTestSend, statusFromErrorCode } from "./test-send-mail";
import { readOrganizationWebsiteHost } from "../cms/public/site";
import {
  ApiHttpError,
  ensureJsonBody,
  toErrorResponse,
} from "../shared/http-errors";

import type { EmailBuilderKind } from "@asym/email/email-builder-types";
import type { EmailMessageType } from "@asym/email/types";

const emailBuilderSchema = z.enum(["unlayer", "react_email"]);
const jsonRecordSchema = z.record(z.string(), z.unknown());

const templateTestSendSchema = z.object({
  toEmail: z.string().email("Recipient email must be a valid email address"),
  fromEmail: z
    .string()
    .email("From email must be a valid email address")
    .optional(),
  fromName: z.string().min(1).max(120).optional(),
  replyToEmail: z
    .string()
    .email("Reply-to email must be a valid email address")
    .optional(),
  subject: z.string().min(1, "Subject is required").max(240).optional(),
  preheader: z.string().max(320).optional(),
  builder: emailBuilderSchema.optional(),
  builderVersion: z.string().max(80).nullable().optional(),
  designJson: jsonRecordSchema.optional(),
  html: z.string().min(1, "HTML content is required").optional(),
  text: z.string().min(1, "Plain text content is required").optional(),
  sampleMergeTags: z.record(z.string(), z.string()).optional(),
  messageType: z.enum(["transactional", "marketing"]).optional(),
});

async function requireAdminContext(
  request?: Request,
): Promise<AuthenticatedContext> {
  const auth = await getAuthContext(request);
  requireTenantAdministrator(auth);
  return auth as AuthenticatedContext;
}

async function resolveTenantResendSettings(input: {
  tenantId: string;
  fromEmail?: string;
  fromName?: string;
  replyToEmail?: string;
}) {
  let storedSettings = null;

  try {
    storedSettings = await readTenantEmailSettings(input.tenantId);
  } catch (error) {
    if (!isTenantEmailSettingsStorageUnavailable(error)) {
      throw error;
    }
  }

  const apiKey = storedSettings?.resend_api_key_encrypted
    ? decryptResendApiKey(storedSettings.resend_api_key_encrypted)
    : null;
  if (!apiKey) {
    throw new ApiHttpError(
      400,
      "Connect Resend before sending template tests.",
    );
  }

  const fromEmail = input.fromEmail ?? storedSettings?.default_from_email;
  if (!fromEmail) {
    throw new ApiHttpError(400, "From email is required.");
  }

  const fromName = input.fromName ?? storedSettings?.default_from_name;
  if (!fromName) {
    throw new ApiHttpError(400, "From name is required.");
  }

  return {
    apiKey,
    fromEmail,
    fromName,
    replyToEmail: input.replyToEmail ?? storedSettings?.reply_to_email ?? null,
  };
}

async function sendTemplateTestEmail(input: {
  request: Request;
  ctx: AuthenticatedContext;
  templateId?: string | null;
  templateVersionId?: string | null;
  templateVersion?: number | null;
  builder: EmailBuilderKind;
  builderVersion?: string | null;
  designJson?: Record<string, unknown>;
  html: string;
  text: string;
  subject: string;
  preheader?: string | null;
  messageType: EmailMessageType;
  toEmail: string;
  fromEmail?: string;
  fromName?: string;
  replyToEmail?: string | null;
  sampleMergeTags?: Record<string, string>;
}) {
  const settings = await resolveTenantResendSettings({
    tenantId: input.ctx.tenantId,
    fromEmail: input.fromEmail,
    fromName: input.fromName,
    replyToEmail: input.replyToEmail ?? undefined,
  });

  const validation = await validateResendApiKey(settings.apiKey, {
    defaultFromEmail: settings.fromEmail,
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

  const organizationWebsiteHost = await readOrganizationWebsiteHost(
    input.request,
    input.ctx,
  );
  const sampleValues = {
    ...getMergeTagSamples(),
    ...input.sampleMergeTags,
    ...organizationWebsiteMergeTagSamples(organizationWebsiteHost),
  };
  const rendered = renderTemplateForRecipient(
    {
      html: input.html,
      text: input.text,
    },
    sampleValues,
    {},
    {
      messageType: input.messageType,
    },
  );
  const { client: supabaseAdmin } = getAdminClient();
  return deliverTestSend({
    supabaseAdmin,
    tenantId: input.ctx.tenantId,
    askerId: input.ctx.profileId,
    toEmail: input.toEmail,
    sender: settings,
    keyPrefix: `template-test-send/${input.ctx.tenantId}/${
      input.templateId ?? "draft"
    }`,
    templateId: input.templateId ?? null,
    templateVersionId: input.templateVersionId ?? null,
    metadata: {
      source: "email_studio_template_test_send",
      builder: input.builder,
      templateVersion: input.templateVersion ?? null,
      mergeTags: rendered.validation.tags,
    },
    content: {
      subject: input.subject,
      html: rendered.html,
      text: rendered.text,
    },
    warnings: validation.warnings,
  });
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requireAdminContext(request);
    const body = templateTestSendSchema.parse(await ensureJsonBody(request));

    if (!body.html || !body.text || !body.subject) {
      throw new ApiHttpError(
        400,
        "Draft template test-send requires subject, HTML, and text content.",
      );
    }

    return await sendTemplateTestEmail({
      request,
      ctx,
      templateId: null,
      templateVersionId: null,
      templateVersion: null,
      builder: body.builder ?? "react_email",
      builderVersion: body.builderVersion,
      designJson: body.designJson,
      html: body.html,
      text: body.text,
      subject: body.subject,
      preheader: body.preheader,
      messageType: body.messageType ?? "transactional",
      toEmail: body.toEmail,
      fromEmail: body.fromEmail,
      fromName: body.fromName,
      replyToEmail: body.replyToEmail,
      sampleMergeTags: body.sampleMergeTags,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST_STORED_TEMPLATE(
  request: NextRequest,
  context: { params: Promise<{ templateId: string }> },
) {
  try {
    const ctx = await requireAdminContext(request);
    const { templateId } = await context.params;
    const body = templateTestSendSchema.parse(await ensureJsonBody(request));
    const template = await requireEmailTemplate(ctx.tenantId, templateId);
    const versions = await listEmailTemplateVersions(ctx.tenantId, template.id);
    const currentVersion = versions.find(
      (version) => version.version === template.version,
    );
    const subject = body.subject ?? template.default_subject;

    if (!template.html_content || !template.text_content || !subject) {
      throw new ApiHttpError(
        409,
        "Stored template test-send requires exported HTML, text, and a subject.",
      );
    }

    return await sendTemplateTestEmail({
      request,
      ctx,
      templateId: template.id,
      templateVersionId: currentVersion?.id ?? null,
      templateVersion: template.version,
      builder: template.builder,
      builderVersion: template.builder_version,
      designJson: template.design_json,
      html: body.html ?? template.html_content,
      text: body.text ?? template.text_content,
      subject,
      preheader: body.preheader ?? template.default_preheader,
      messageType:
        body.messageType ??
        (template.category === "campaign" ? "marketing" : "transactional"),
      toEmail: body.toEmail,
      fromEmail: body.fromEmail,
      fromName: body.fromName,
      replyToEmail: body.replyToEmail,
      sampleMergeTags: body.sampleMergeTags,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
