import { renderTemplateForRecipient } from "@asym/email/merge-tag-render";
import {
  getMergeTagSamples,
  organizationWebsiteMergeTagSamples,
} from "@asym/email/merge-tags";
import { z } from "zod";

import type { TestSendPorts } from "./sender-secrets";
import { deliverAuthorizedTestSend } from "./sender-secrets";
import {
  listEmailTemplateVersions,
  requireEmailTemplate,
} from "./template-store";
import { readOrganizationWebsiteHost } from "../cms/organization-host";
import { ApiHttpError, ensureJsonBody } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";

import type { AuthenticatedContext } from "@asym/auth/context";
import type { JsonObject } from "@asym/database/types";
import type { EmailBuilderKind } from "@asym/email/email-builder-types";
import type { EmailMessageType } from "@asym/email/types";

const emailBuilderSchema = z.enum(["unlayer", "react_email"]);
const jsonRecordSchema: z.ZodType<JsonObject> = z.record(z.string(), z.json());

const templateTestSendSchema = z.object({
  toEmail: z.email("Recipient email must be a valid email address"),
  fromEmail: z.email("From email must be a valid email address").optional(),
  fromName: z.string().min(1).max(120).optional(),
  replyToEmail: z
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

async function sendTemplateTestEmail(input: {
  provider?: TestSendPorts["provider"];
  request: Request;
  ctx: AuthenticatedContext;
  templateId?: string | null;
  templateVersionId?: string | null;
  templateVersion?: number | null;
  builder: EmailBuilderKind;
  builderVersion?: string | null;
  designJson?: JsonObject;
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
  return await deliverAuthorizedTestSend(
    {
      tenantId: input.ctx.tenantId,
      membershipId: input.ctx.assignment?.assignmentId,
      actorUserId: input.ctx.userId,
      askerId: input.ctx.profileId,
      toEmail: input.toEmail,
      fromEmail: input.fromEmail,
      fromName: input.fromName,
      replyToEmail: input.replyToEmail ?? undefined,
      replyToFromSettings: true,
      refusals: {
        apiKey: "Connect Resend before sending template tests.",
        fromEmail: "From email is required.",
        fromName: "From name is required.",
      },
      keyPrefix: `template-test-send/${input.ctx.tenantId}/${
        input.templateId ?? "draft"
      }`,
      templateId: input.templateId ?? null,
      templateVersionId: input.templateVersionId ?? null,
      compose: async () => {
        const organizationWebsiteHost = await readOrganizationWebsiteHost(
          input.request,
          input.ctx,
        );

        const rendered = renderTemplateForRecipient(
          { html: input.html, text: input.text },
          {
            ...getMergeTagSamples(),
            ...input.sampleMergeTags,
            ...organizationWebsiteMergeTagSamples(organizationWebsiteHost),
          },
          {},
          { messageType: input.messageType },
        );

        return {
          content: {
            subject: input.subject,
            html: rendered.html,
            text: rendered.text,
          },
          metadata: {
            source: "email_studio_template_test_send",
            builder: input.builder,
            templateVersion: input.templateVersion ?? null,
            mergeTags: rendered.validation.tags,
          },
        };
      },
      includeWarnings: true,
    },
    input.provider,
  );
}

export function createTemplateTestSendHandlers(ports?: TestSendPorts) {
  const POST = withOperation(
    async ({ auth, request }) => {
      const body = templateTestSendSchema.parse(await ensureJsonBody(request));

      if (!body.html || !body.text || !body.subject) {
        throw new ApiHttpError(
          400,
          "Draft template test-send requires subject, HTML, and text content.",
        );
      }

      return await sendTemplateTestEmail({
        provider: ports?.provider,
        request,
        ctx: auth,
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
    },
    { tenantAdministrator: true },
    ports,
  );

  const POST_STORED_TEMPLATE = withOperation<{
    params: Promise<{ templateId: string }>;
  }>(
    async ({ auth, request, sessionClient }, context) => {
      if (!context) {
        throw new ApiHttpError(400, "Missing template route parameters.");
      }

      const { templateId } = await context.params;
      const body = templateTestSendSchema.parse(await ensureJsonBody(request));

      const template = await requireEmailTemplate(
        sessionClient,
        auth.tenantId,
        templateId,
      );

      const versions = await listEmailTemplateVersions(
        sessionClient,
        auth.tenantId,
        template.id,
      );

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
        provider: ports?.provider,
        request,
        ctx: auth,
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
    },
    { tenantAdministrator: true },
    ports,
  );

  return { POST, POST_STORED_TEMPLATE };
}

export const { POST, POST_STORED_TEMPLATE } = createTemplateTestSendHandlers();
