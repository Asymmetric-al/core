import { RenderResultSchema } from "@asym/pdf-template-schema";
import { z } from "zod";

export const PDF_TEMPLATE_CATEGORIES = [
  "tax_receipt",
  "donation_receipt",
  "annual_statement",
  "letter",
  "certificate",
  "missionary_report",
  "report",
  "invoice",
  "custom",
] as const;
export const PDF_TEMPLATE_STATUSES = [
  "draft",
  "published",
  "archived",
] as const;
export const PDF_TEMPLATE_ENGINES = [
  "unlayer",
  "asym_pdf_document_builder",
] as const;
export const PDF_TEMPLATE_MIGRATION_STATUSES = [
  "not_started",
  "manual_rebuild_required",
  "in_progress",
  "rebuilt",
  "validated",
  "published",
  "archived",
] as const;
export const PDF_TEMPLATE_PAGE_SIZES = ["A4", "Letter", "Legal"] as const;
export const PDF_TEMPLATE_ORIENTATIONS = ["portrait", "landscape"] as const;

const jsonRecord = z.record(z.string(), z.unknown());

export const pdfTemplateMarginsSchema = z.object({
  top: z.number(),
  right: z.number(),
  bottom: z.number(),
  left: z.number(),
});

export const pdfTemplateRowSchema = z.object({
  id: z.string(),
  tenant_id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  thumbnail: z.string().nullable(),
  design: jsonRecord,
  html: z.string().nullable(),
  category: z.enum(PDF_TEMPLATE_CATEGORIES),
  page_size: z.enum(PDF_TEMPLATE_PAGE_SIZES),
  orientation: z.enum(PDF_TEMPLATE_ORIENTATIONS),
  margins: pdfTemplateMarginsSchema,
  tags: z.array(z.string()),
  status: z.enum(PDF_TEMPLATE_STATUSES),
  is_default: z.boolean(),
  engine: z.enum(PDF_TEMPLATE_ENGINES),
  native_schema_version: z.number().nullable(),
  native_template_current_draft_version_id: z.string().nullable(),
  native_template_current_published_version_id: z.string().nullable(),
  legacy_unlayer_project_id: z.string().nullable(),
  migration_status: z.enum(PDF_TEMPLATE_MIGRATION_STATUSES),
  migration_report: jsonRecord,
  created_by: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const pdfTemplatesAnswerSchema = z.object({
  success: z.literal(true),
  templates: z.array(pdfTemplateRowSchema),
});

export const pdfTemplateAnswerSchema = z.object({
  success: z.literal(true),
  template: pdfTemplateRowSchema,
});

export const pdfTemplateArchivedAnswerSchema = z.null();

export const nativePreviewDiagnosticSchema = z.object({
  code: z.string(),
  severity: z.enum(["info", "warning", "error"]),
  message: z.string(),
  path: z.array(z.string()).readonly(),
});

const nativePreviewDiagnostics = z
  .array(nativePreviewDiagnosticSchema)
  .readonly();

export const nativePreviewAnswerSchema = z.object({
  success: z.literal(true),
  preflight: z.object({ diagnostics: nativePreviewDiagnostics }),
  preview: z.object({
    diagnostics: nativePreviewDiagnostics,
    snapshots: z.object({ html: z.string() }).optional(),
  }),
});

export const nativeRenderAnswerSchema = z.object({
  success: z.literal(true),
  render: RenderResultSchema,
});

export type PdfTemplateMargins = z.infer<typeof pdfTemplateMarginsSchema>;
export type PdfTemplateRowAnswer = z.infer<typeof pdfTemplateRowSchema>;
export type PdfTemplatesAnswer = z.infer<typeof pdfTemplatesAnswerSchema>;
export type PdfTemplateAnswer = z.infer<typeof pdfTemplateAnswerSchema>;
export type NativePreviewDiagnostic = z.infer<
  typeof nativePreviewDiagnosticSchema
>;
export type NativePreviewAnswer = z.infer<typeof nativePreviewAnswerSchema>;
export type NativeRenderAnswer = z.infer<typeof nativeRenderAnswerSchema>;
