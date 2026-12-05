import { EMAIL_BUILDER_KINDS } from "@asym/email/email-builder-types";
import { z } from "zod";

import type { EmailTemplateCategory } from "@asym/email/types";

const builder = z.enum(EMAIL_BUILDER_KINDS);
const jsonRecord = z.record(z.string(), z.unknown());

export const emailTemplateRowSchema = z.object({
  id: z.string(),
  tenant_id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  category: z.enum([
    "transactional",
    "campaign",
    "system",
  ] as const satisfies readonly EmailTemplateCategory[]),
  builder,
  builder_version: z.string().nullable(),
  design_json: jsonRecord,
  html_content: z.string().nullable(),
  html_exported_at: z.string().nullable(),
  text_content: z.string().nullable(),
  text_exported_at: z.string().nullable(),
  editor_metadata: jsonRecord,
  legacy_unlayer_project_id: z.number().nullable(),
  default_subject: z.string().nullable(),
  default_preheader: z.string().nullable(),
  is_active: z.boolean(),
  is_system: z.boolean(),
  version: z.number(),
  created_at: z.string(),
  updated_at: z.string(),
  created_by: z.string().nullable(),
});

export const emailTemplateVersionRowSchema = z.object({
  id: z.string(),
  template_id: z.string(),
  tenant_id: z.string(),
  version: z.number(),
  builder,
  builder_version: z.string().nullable(),
  design_json: jsonRecord,
  html_content: z.string().nullable(),
  text_content: z.string().nullable(),
  subject: z.string().nullable(),
  preheader: z.string().nullable(),
  editor_metadata: jsonRecord,
  created_at: z.string(),
  created_by: z.string().nullable(),
});

export const emailTemplatesAnswerSchema = z.object({
  success: z.literal(true),
  templates: z.array(emailTemplateRowSchema),
});

export const emailTemplateSavedAnswerSchema = z.object({
  success: z.literal(true),
  template: emailTemplateRowSchema,
  version: emailTemplateVersionRowSchema,
});

export type EmailTemplateRowAnswer = z.infer<typeof emailTemplateRowSchema>;
export type EmailTemplateVersionRowAnswer = z.infer<
  typeof emailTemplateVersionRowSchema
>;
export type EmailTemplatesAnswer = z.infer<typeof emailTemplatesAnswerSchema>;
export type EmailTemplateSavedAnswer = z.infer<
  typeof emailTemplateSavedAnswerSchema
>;
