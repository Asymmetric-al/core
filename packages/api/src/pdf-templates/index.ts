import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";

import {
  PDF_TEMPLATE_CATEGORIES,
  PDF_TEMPLATE_ENGINES,
  PDF_TEMPLATE_MIGRATION_STATUSES,
  PDF_TEMPLATE_ORIENTATIONS,
  PDF_TEMPLATE_PAGE_SIZES,
  PDF_TEMPLATE_STATUSES,
} from "./answers";
import type { PdfTemplateAnswer, PdfTemplatesAnswer } from "./answers";
import {
  archivePdfTemplate,
  createPdfTemplate,
  listPdfTemplates,
  readPdfTemplate,
  updatePdfTemplate,
} from "./store";
import type { PdfTemplateListFilters } from "./store";
import { ApiHttpError, ensureJsonBody } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";

const pdfTemplateCategorySchema = z.enum(PDF_TEMPLATE_CATEGORIES);
const pdfTemplateStatusSchema = z.enum(PDF_TEMPLATE_STATUSES);
const pdfTemplateEngineSchema = z.enum(PDF_TEMPLATE_ENGINES);

const pdfTemplateMigrationStatusSchema = z.enum(
  PDF_TEMPLATE_MIGRATION_STATUSES,
);

const pdfTemplatePageSizeSchema = z.enum(PDF_TEMPLATE_PAGE_SIZES);
const pdfTemplateOrientationSchema = z.enum(PDF_TEMPLATE_ORIENTATIONS);
const jsonRecordSchema = z.record(z.string(), z.json());

const pdfTemplateMarginsSchema = z.object({
  top: z.number().nonnegative(),
  right: z.number().nonnegative(),
  bottom: z.number().nonnegative(),
  left: z.number().nonnegative(),
});

const pdfTemplateMutationSchema = z.object({
  id: z.uuid().optional(),
  name: z.string().min(1, "Template name is required").max(160),
  description: z.string().max(1000).nullable().optional(),
  thumbnail: z.url().nullable().optional(),
  design: jsonRecordSchema,
  html: z.string().nullable().optional(),
  category: pdfTemplateCategorySchema.optional(),
  page_size: pdfTemplatePageSizeSchema.optional(),
  orientation: pdfTemplateOrientationSchema.optional(),
  margins: pdfTemplateMarginsSchema.optional(),
  tags: z.array(z.string().min(1).max(80)).max(24).optional(),
  status: pdfTemplateStatusSchema.optional(),
  is_default: z.boolean().optional(),
  engine: pdfTemplateEngineSchema.optional(),
  native_schema_version: z.number().int().positive().nullable().optional(),
  native_template_current_draft_version_id: z.uuid().nullable().optional(),
  native_template_current_published_version_id: z.uuid().nullable().optional(),
  legacy_unlayer_project_id: z.string().max(160).nullable().optional(),
  migration_status: pdfTemplateMigrationStatusSchema.optional(),
  migration_report: jsonRecordSchema.optional(),
});

const pdfTemplatePatchSchema = pdfTemplateMutationSchema.partial().extend({
  name: z.string().min(1, "Template name is required").max(160).optional(),
  design: jsonRecordSchema.optional(),
});

const templateIdSchema = z.uuid("Template id must be a UUID");

function parseTemplateFilters(request: NextRequest): PdfTemplateListFilters {
  const category = request.nextUrl.searchParams.get("category");
  const status = request.nextUrl.searchParams.get("status");

  const includeArchived =
    request.nextUrl.searchParams.get("includeArchived") === "true";

  return {
    category: category ? pdfTemplateCategorySchema.parse(category) : undefined,
    status: status ? pdfTemplateStatusSchema.parse(status) : undefined,
    includeArchived,
  };
}

type TemplateContext = { params: Promise<{ templateId: string }> };

async function parseTemplateId(
  context: TemplateContext | undefined,
): Promise<string> {
  if (!context) {
    throw new ApiHttpError(400, "Template id is required");
  }

  const { templateId } = await context.params;

  return templateIdSchema.parse(templateId);
}

export const GET = withOperation(
  async ({ auth, request, sessionClient }) => {
    const filters = parseTemplateFilters(request);

    const templates = await listPdfTemplates(
      sessionClient,
      auth.tenantId,
      filters,
    );

    return NextResponse.json(
      { success: true, templates } satisfies PdfTemplatesAnswer,
      { status: 200 },
    );
  },
  { tenantAdministrator: true },
);

export const POST = withOperation(
  async ({ auth, request, sessionClient }) => {
    const body = pdfTemplateMutationSchema.parse(await ensureJsonBody(request));

    const template = await createPdfTemplate({
      client: sessionClient,
      tenantId: auth.tenantId,
      template: body,
    });

    return NextResponse.json(
      { success: true, template } satisfies PdfTemplateAnswer,
      { status: 201 },
    );
  },
  { tenantAdministrator: true },
);

export const GET_TEMPLATE = withOperation<TemplateContext>(
  async ({ auth, sessionClient }, context) => {
    const templateId = await parseTemplateId(context);

    const template = await readPdfTemplate(
      sessionClient,
      auth.tenantId,
      templateId,
    );

    if (!template || template.status === "archived") {
      throw new ApiHttpError(404, "PDF template not found");
    }

    return NextResponse.json(
      { success: true, template } satisfies PdfTemplateAnswer,
      { status: 200 },
    );
  },
  { tenantAdministrator: true },
);

export const PUT_TEMPLATE = withOperation<TemplateContext>(
  async ({ auth, request, sessionClient }, context) => {
    const templateId = await parseTemplateId(context);
    const body = pdfTemplatePatchSchema.parse(await ensureJsonBody(request));

    const template = await updatePdfTemplate({
      client: sessionClient,
      tenantId: auth.tenantId,
      templateId,
      patch: body,
    });

    return NextResponse.json(
      { success: true, template } satisfies PdfTemplateAnswer,
      { status: 200 },
    );
  },
  { tenantAdministrator: true },
);

export const PATCH_TEMPLATE = PUT_TEMPLATE;

export const DELETE_TEMPLATE = withOperation<TemplateContext>(
  async ({ auth, sessionClient }, context) => {
    const templateId = await parseTemplateId(context);
    await archivePdfTemplate(sessionClient, auth.tenantId, templateId);

    return new NextResponse(null, { status: 204 });
  },
  { tenantAdministrator: true },
);
