import { validateMergeTags } from "@asym/email/merge-tag-render";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  getContributionCorrectionTemplateBinding,
  isContributionCorrectionTemplateFamily,
  validateContributionCorrectionTemplate,
} from "./contribution-correction-template-validation";
import type {
  EmailTemplateSavedAnswer,
  EmailTemplatesAnswer,
} from "./template-answers";
import {
  createEmailTemplate,
  deleteEmailTemplate,
  duplicateEmailTemplate,
  listEmailTemplateVersions,
  listEmailTemplates,
  readEmailTemplate,
  requireEmailTemplate,
  restoreEmailTemplateVersion,
  updateEmailTemplate,
} from "./template-store";
import type { EmailTemplateRow } from "./template-store";
import { ApiHttpError, ensureJsonBody } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";

import type { JsonObject } from "@asym/database/types";

const emailBuilderSchema = z.enum(["unlayer", "react_email"]);
const emailCategorySchema = z.enum(["transactional", "campaign", "system"]);
const jsonRecordSchema: z.ZodType<JsonObject> = z.record(z.string(), z.json());

const templateMutationSchema = z.object({
  name: z.string().min(1, "Template name is required").max(160),
  description: z.string().max(1000).nullable().optional(),
  category: emailCategorySchema.optional(),
  builder: emailBuilderSchema.default("react_email"),
  builderVersion: z.string().max(80).nullable().optional(),
  designJson: jsonRecordSchema,
  htmlContent: z.string().nullable().optional(),
  textContent: z.string().nullable().optional(),
  defaultSubject: z.string().max(240).nullable().optional(),
  defaultPreheader: z.string().max(320).nullable().optional(),
  editorMetadata: jsonRecordSchema.optional(),
  legacyUnlayerProjectId: z.number().int().positive().nullable().optional(),
  isActive: z.boolean().optional(),
  isSystem: z.boolean().optional(),
});

const templatePatchSchema = templateMutationSchema.partial().extend({
  name: z.string().min(1, "Template name is required").max(160).optional(),
});

export function validateEmailTemplateForActivation(input: {
  htmlContent?: string | null;
  textContent?: string | null;
  editorMetadata?: JsonObject;
  isActive?: boolean;
}) {
  const binding = getContributionCorrectionTemplateBinding(
    input.editorMetadata,
  );

  if (!binding) {
    return;
  }

  if (!isContributionCorrectionTemplateFamily(binding.family)) {
    throw new ApiHttpError(
      400,
      "Unknown contribution correction template family.",
    );
  }

  const validation = validateContributionCorrectionTemplate({
    family: binding.family,
    variant: binding.variant,
    html: input.htmlContent ?? "",
    text: input.textContent ?? "",
    active: input.isActive !== false,
  });

  if (!validation.valid) {
    throw new ApiHttpError(400, validation.errors.join("; "));
  }
}

function validateTemplateMergeTags(input: {
  htmlContent?: string | null;
  textContent?: string | null;
  defaultSubject?: string | null;
  defaultPreheader?: string | null;
  editorMetadata?: JsonObject;
  isActive?: boolean;
}) {
  const validation = validateMergeTags(
    [
      input.htmlContent ?? "",
      input.textContent ?? "",
      input.defaultSubject ?? "",
      input.defaultPreheader ?? "",
    ].join("\n"),
  );

  if (!validation.valid) {
    throw new ApiHttpError(400, validation.errors.join("; "));
  }

  validateEmailTemplateForActivation(input);
}

function patchNeedsEffectiveValidation(
  patch: z.infer<typeof templatePatchSchema>,
) {
  return (
    patch.htmlContent !== undefined ||
    patch.textContent !== undefined ||
    patch.editorMetadata !== undefined ||
    patch.isActive !== undefined
  );
}

function buildEffectiveTemplateValidationInput(
  patch: z.infer<typeof templatePatchSchema>,
  current: EmailTemplateRow,
) {
  return {
    htmlContent:
      patch.htmlContent === undefined
        ? current.html_content
        : patch.htmlContent,
    textContent:
      patch.textContent === undefined
        ? current.text_content
        : patch.textContent,
    defaultSubject:
      patch.defaultSubject === undefined
        ? current.default_subject
        : patch.defaultSubject,
    defaultPreheader:
      patch.defaultPreheader === undefined
        ? current.default_preheader
        : patch.defaultPreheader,
    editorMetadata: patch.editorMetadata ?? current.editor_metadata,
    isActive: patch.isActive ?? current.is_active,
  };
}

function requireRouteContext<T>(context: T | undefined): T {
  if (context === undefined) {
    throw new ApiHttpError(400, "Missing template route parameters");
  }

  return context;
}

type TemplateContext = { params: Promise<{ templateId: string }> };

type RestoreContext = {
  params: Promise<{ templateId: string; version: string }>;
};

const ADMINISTRATOR = { tenantAdministrator: true } as const;

export const GET = withOperation(async ({ auth, sessionClient }) => {
  const templates = await listEmailTemplates(sessionClient, auth.tenantId);

  return NextResponse.json(
    { success: true, templates } satisfies EmailTemplatesAnswer,
    { status: 200 },
  );
}, ADMINISTRATOR);

export const POST = withOperation(async ({ auth, request, sessionClient }) => {
  const body = templateMutationSchema.parse(await ensureJsonBody(request));

  validateTemplateMergeTags(body);

  const result = await createEmailTemplate({
    client: sessionClient,
    tenantId: auth.tenantId,
    template: body,
  });

  return NextResponse.json(
    { success: true, ...result } satisfies EmailTemplateSavedAnswer,
    { status: 201 },
  );
}, ADMINISTRATOR);

export const GET_TEMPLATE = withOperation<TemplateContext>(
  async ({ auth, sessionClient }, context) => {
    const { templateId } = await requireRouteContext(context).params;

    const template = await readEmailTemplate(
      sessionClient,
      auth.tenantId,
      templateId,
    );

    if (!template) {
      throw new ApiHttpError(404, "Email template not found");
    }

    return NextResponse.json({ success: true, template }, { status: 200 });
  },
  ADMINISTRATOR,
);

export const PATCH_TEMPLATE = withOperation<TemplateContext>(
  async ({ auth, request, sessionClient }, context) => {
    const { templateId } = await requireRouteContext(context).params;
    const body = templatePatchSchema.parse(await ensureJsonBody(request));

    validateTemplateMergeTags(body);

    if (patchNeedsEffectiveValidation(body)) {
      const current = await readEmailTemplate(
        sessionClient,
        auth.tenantId,
        templateId,
      );

      if (!current) {
        throw new ApiHttpError(404, "Email template not found");
      }

      validateTemplateMergeTags(
        buildEffectiveTemplateValidationInput(body, current),
      );
    }

    const result = await updateEmailTemplate({
      client: sessionClient,
      tenantId: auth.tenantId,
      templateId,
      patch: body,
    });

    return NextResponse.json(
      { success: true, ...result } satisfies EmailTemplateSavedAnswer,
      { status: 200 },
    );
  },
  ADMINISTRATOR,
);

export const DELETE_TEMPLATE = withOperation<TemplateContext>(
  async ({ auth, sessionClient }, context) => {
    const { templateId } = await requireRouteContext(context).params;
    await deleteEmailTemplate(sessionClient, auth.tenantId, templateId);

    return new NextResponse(null, { status: 204 });
  },
  ADMINISTRATOR,
);

export const POST_DUPLICATE = withOperation<TemplateContext>(
  async ({ auth, sessionClient }, context) => {
    const { templateId } = await requireRouteContext(context).params;

    const result = await duplicateEmailTemplate({
      client: sessionClient,
      tenantId: auth.tenantId,
      templateId,
    });

    return NextResponse.json({ success: true, ...result }, { status: 201 });
  },
  ADMINISTRATOR,
);

export const POST_EXPORT = withOperation<TemplateContext>(
  async ({ auth, sessionClient }, context) => {
    const { templateId } = await requireRouteContext(context).params;

    const template = await requireEmailTemplate(
      sessionClient,
      auth.tenantId,
      templateId,
    );

    if (!template.html_content || !template.text_content) {
      throw new ApiHttpError(
        409,
        "Template must be exported by the editor before download or send.",
      );
    }

    return NextResponse.json(
      {
        success: true,
        export: {
          builder: template.builder,
          builderVersion: template.builder_version,
          design: template.design_json,
          html: template.html_content,
          text: template.text_content,
          subject: template.default_subject,
          preheader: template.default_preheader,
          version: template.version,
        },
      },
      { status: 200 },
    );
  },
  { tenantAdministrator: true, freshProof: true },
);

export const GET_VERSIONS = withOperation<TemplateContext>(
  async ({ auth, sessionClient }, context) => {
    const { templateId } = await requireRouteContext(context).params;
    await requireEmailTemplate(sessionClient, auth.tenantId, templateId);

    const versions = await listEmailTemplateVersions(
      sessionClient,
      auth.tenantId,
      templateId,
    );

    return NextResponse.json({ success: true, versions }, { status: 200 });
  },
  ADMINISTRATOR,
);

export const POST_RESTORE = withOperation<RestoreContext>(
  async ({ auth, sessionClient }, context) => {
    const { templateId, version } = await requireRouteContext(context).params;
    const parsedVersion = Number.parseInt(version, 10);

    if (!Number.isInteger(parsedVersion) || parsedVersion <= 0) {
      throw new ApiHttpError(
        400,
        "Template version must be a positive integer",
      );
    }

    const result = await restoreEmailTemplateVersion({
      client: sessionClient,
      tenantId: auth.tenantId,
      templateId,
      version: parsedVersion,
    });

    return NextResponse.json({ success: true, ...result }, { status: 200 });
  },
  ADMINISTRATOR,
);
