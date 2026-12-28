import { toJsonObject } from "@asym/database/types";
import { getContributionCorrectionRequiredTags } from "@asym/email/contribution-correction-tags";
import { z } from "zod";

import {
  getContributionCorrectionTemplateBinding,
  isContributionCorrectionTemplateFamily,
  isContributionCorrectionTemplateVariantForFamily,
} from "./contribution-correction-template-validation";
import {
  emailTemplateRowSchema,
  emailTemplateVersionRowSchema,
} from "./template-answers";
import type {
  EmailTemplateRowAnswer,
  EmailTemplateVersionRowAnswer,
} from "./template-answers";
import { commandHttpError } from "../shared/command-rpc";
import { ApiHttpError } from "../shared/http-errors";
import { newestFirst } from "../shared/newest-first";
import { readAllAfterId } from "../shared/read-all-pages";

import type { RequestSessionClient } from "../shared/request-session-client";
import type { Json, JsonObject } from "@asym/database/types";
import type { EmailBuilderKind } from "@asym/email/email-builder-types";
import type { EmailTemplateCategory } from "@asym/email/types";

const EMAIL_TEMPLATES_TABLE = "email_templates";
const EMAIL_TEMPLATE_VERSIONS_TABLE = "email_template_versions";
const EMAIL_TEMPLATE_SYSTEM_BINDINGS_TABLE = "email_template_system_bindings";

const TEMPLATE_COLUMNS =
  "id, tenant_id, name, description, category, builder, builder_version, design_json, html_content, html_exported_at, text_content, text_exported_at, editor_metadata, legacy_unlayer_project_id, default_subject, default_preheader, is_active, is_system, version, created_at, updated_at, created_by" as const;

const TEMPLATE_VERSION_COLUMNS =
  "id, template_id, tenant_id, version, builder, builder_version, design_json, html_content, text_content, subject, preheader, editor_metadata, created_at, created_by" as const;

type TemplateClient = RequestSessionClient;

type DesignedRow<Row> = Omit<Row, "design_json" | "editor_metadata"> & {
  design_json: JsonObject;
  editor_metadata: JsonObject;
};

export type EmailTemplateRow = DesignedRow<EmailTemplateRowAnswer>;

export type EmailTemplateVersionRow =
  DesignedRow<EmailTemplateVersionRowAnswer>;

const jsonObjectSchema: z.ZodType<JsonObject> = z.record(
  z.string(),
  z.json().optional(),
);

const emailTemplateRecordSchema: z.ZodType<EmailTemplateRow> =
  emailTemplateRowSchema.extend({
    design_json: jsonObjectSchema,
    editor_metadata: jsonObjectSchema,
  });

const emailTemplateVersionRecordSchema: z.ZodType<EmailTemplateVersionRow> =
  emailTemplateVersionRowSchema.extend({
    design_json: jsonObjectSchema,
    editor_metadata: jsonObjectSchema,
  });

const savedTemplateSchema = z.object({
  template: emailTemplateRecordSchema,
  version: emailTemplateVersionRecordSchema,
});

export interface EmailTemplateMutationInput {
  name: string;
  description?: string | null;
  category?: EmailTemplateCategory;
  builder: EmailBuilderKind;
  builderVersion?: string | null;
  designJson: JsonObject;
  htmlContent?: string | null;
  textContent?: string | null;
  defaultSubject?: string | null;
  defaultPreheader?: string | null;
  editorMetadata?: JsonObject;
  legacyUnlayerProjectId?: number | null;
  isActive?: boolean;
  isSystem?: boolean;
}

export interface EmailTemplatePatchInput {
  name?: string;
  description?: string | null;
  category?: EmailTemplateCategory;
  builder?: EmailBuilderKind;
  builderVersion?: string | null;
  designJson?: JsonObject;
  htmlContent?: string | null;
  textContent?: string | null;
  defaultSubject?: string | null;
  defaultPreheader?: string | null;
  editorMetadata?: JsonObject;
  legacyUnlayerProjectId?: number | null;
  isActive?: boolean;
}

export class EmailTemplateStorageUnavailableError extends ApiHttpError {
  readonly code = "EMAIL_TEMPLATE_STORAGE_UNAVAILABLE";

  constructor() {
    super(
      503,
      "Email template storage is unavailable in this environment. Apply the Email Studio template migration before saving templates.",
    );
    this.name = "EmailTemplateStorageUnavailableError";
  }
}

function isStorageMissing(error: { code?: string; message?: string }): boolean {
  const message = error.message?.toLowerCase() ?? "";

  return (
    (message.includes(EMAIL_TEMPLATES_TABLE) ||
      message.includes(EMAIL_TEMPLATE_SYSTEM_BINDINGS_TABLE) ||
      message.includes(EMAIL_TEMPLATE_VERSIONS_TABLE)) &&
    (error.code === "PGRST205" ||
      error.code === "42P01" ||
      message.includes("schema cache") ||
      message.includes("could not find the table") ||
      message.includes("does not exist"))
  );
}

function getValidContributionCorrectionBinding(metadata: JsonObject) {
  const binding = getContributionCorrectionTemplateBinding(metadata);

  if (!binding || !isContributionCorrectionTemplateFamily(binding.family)) {
    return null;
  }

  const variantRef = {
    family: binding.family,
    variant: binding.variant,
  };

  return isContributionCorrectionTemplateVariantForFamily(variantRef)
    ? variantRef
    : null;
}

type TemplateBinding = {
  family_key: string;
  variant_key: string;
  required_merge_tags: string[];
};

function bindingOf(metadata: JsonObject): TemplateBinding | null {
  const binding = getValidContributionCorrectionBinding(metadata);

  return binding
    ? {
        family_key: binding.family,
        variant_key: binding.variant,
        required_merge_tags: [
          ...getContributionCorrectionRequiredTags(binding),
        ],
      }
    : null;
}

function normalizeStorageError(error: {
  code?: string;
  message?: string;
}): EmailTemplateStorageUnavailableError | null {
  return isStorageMissing(error)
    ? new EmailTemplateStorageUnavailableError()
    : null;
}

function throwSupabaseError(error: { code?: string; message?: string }): never {
  const storageError = normalizeStorageError(error);

  if (storageError) {
    throw storageError;
  }

  throw new ApiHttpError(500, error.message ?? "Email template storage error");
}

function throwCommandError(error: {
  code?: string;
  message?: string;
  details?: string;
}): never {
  const storageError = normalizeStorageError(error);

  if (storageError) {
    throw storageError;
  }

  if (error.code === "P0002" && error.details === "version_not_found") {
    throw new ApiHttpError(404, "Email template version not found");
  }

  throw commandHttpError(error, {
    notFound: "Email template not found",
    fallback: "Email template storage error",
  });
}

function savedTemplate(data: Json): {
  template: EmailTemplateRow;
  version: EmailTemplateVersionRow;
} {
  const parsed = savedTemplateSchema.safeParse(data);

  if (!parsed.success) {
    throw new ApiHttpError(500, "Email template storage error");
  }

  return parsed.data;
}

function parseTemplateRow(data: Json): EmailTemplateRow {
  const parsed = emailTemplateRecordSchema.safeParse(data);

  if (!parsed.success) {
    throw new ApiHttpError(500, "Email template storage error");
  }

  return parsed.data;
}

function parseTemplateVersionRow(data: Json): EmailTemplateVersionRow {
  const parsed = emailTemplateVersionRecordSchema.safeParse(data);

  if (!parsed.success) {
    throw new ApiHttpError(500, "Email template storage error");
  }

  return parsed.data;
}

function toTemplatePayload(input: EmailTemplateMutationInput) {
  return {
    name: input.name,
    description: input.description ?? null,
    category: input.category ?? "campaign",
    builder: input.builder,
    builder_version: input.builderVersion ?? null,
    design_json: input.designJson,
    html_content: input.htmlContent ?? null,
    text_content: input.textContent ?? null,
    default_subject: input.defaultSubject ?? null,
    default_preheader: input.defaultPreheader ?? null,
    editor_metadata: input.editorMetadata ?? {},
    legacy_unlayer_project_id: input.legacyUnlayerProjectId ?? null,
    is_active: input.isActive ?? true,
    is_system: input.isSystem ?? false,
  };
}

function toPatchPayload(input: EmailTemplatePatchInput): JsonObject {
  const payload: JsonObject = {};

  if (input.name !== undefined) {
    payload.name = input.name;
  }

  if (input.description !== undefined) {
    payload.description = input.description;
  }

  if (input.category !== undefined) {
    payload.category = input.category;
  }

  if (input.builder !== undefined) {
    payload.builder = input.builder;
  }

  if (input.builderVersion !== undefined) {
    payload.builder_version = input.builderVersion;
  }

  if (input.designJson !== undefined) {
    payload.design_json = input.designJson;
  }

  if (input.htmlContent !== undefined) {
    payload.html_content = input.htmlContent;
  }

  if (input.textContent !== undefined) {
    payload.text_content = input.textContent;
  }

  if (input.defaultSubject !== undefined) {
    payload.default_subject = input.defaultSubject;
  }

  if (input.defaultPreheader !== undefined) {
    payload.default_preheader = input.defaultPreheader;
  }

  if (input.editorMetadata !== undefined) {
    payload.editor_metadata = input.editorMetadata;
  }

  if (input.legacyUnlayerProjectId !== undefined) {
    payload.legacy_unlayer_project_id = input.legacyUnlayerProjectId;
  }

  if (input.isActive !== undefined) {
    payload.is_active = input.isActive;
  }

  return payload;
}

export async function listEmailTemplates(
  client: TemplateClient,
  tenantId: string,
): Promise<EmailTemplateRow[]> {
  const rows = await readAllAfterId(async (afterId, pageSize) => {
    const query = client
      .from(EMAIL_TEMPLATES_TABLE)
      .select(TEMPLATE_COLUMNS)
      .eq("tenant_id", tenantId)
      .eq("is_active", true)
      .order("id", { ascending: true })
      .limit(pageSize);

    const { data, error } = await (afterId === null
      ? query
      : query.gt("id", afterId));

    if (error) {
      throwSupabaseError(error);
    }

    return { data: data.map((row) => parseTemplateRow(row)), error: null };
  });

  return rows.sort(newestFirst("updated_at"));
}

export async function readEmailTemplate(
  client: TemplateClient,
  tenantId: string,
  templateId: string,
): Promise<EmailTemplateRow | null> {
  const { data, error } = await client
    .from(EMAIL_TEMPLATES_TABLE)
    .select(TEMPLATE_COLUMNS)
    .eq("tenant_id", tenantId)
    .eq("id", templateId)
    .maybeSingle();

  if (error) {
    throwSupabaseError(error);
  }

  return data === null ? null : parseTemplateRow(data);
}

export async function requireEmailTemplate(
  client: TemplateClient,
  tenantId: string,
  templateId: string,
): Promise<EmailTemplateRow> {
  const template = await readEmailTemplate(client, tenantId, templateId);

  if (!template) {
    throw new ApiHttpError(404, "Email template not found");
  }

  return template;
}

export async function createEmailTemplate(input: {
  client: TemplateClient;
  tenantId: string;
  template: EmailTemplateMutationInput;
}): Promise<{ template: EmailTemplateRow; version: EmailTemplateVersionRow }> {
  const { data, error } = await input.client.rpc("create_email_template", {
    p_tenant_id: input.tenantId,
    p_payload: toJsonObject(toTemplatePayload(input.template)),
    p_binding: bindingOf(input.template.editorMetadata ?? {}),
  });

  if (error) {
    throwCommandError(error);
  }

  return savedTemplate(data);
}

export async function updateEmailTemplate(input: {
  client: TemplateClient;
  tenantId: string;
  templateId: string;
  patch: EmailTemplatePatchInput;
  validateEffectiveTemplate?: (
    current: Readonly<EmailTemplateRow>,
  ) => undefined;
}): Promise<{ template: EmailTemplateRow; version: EmailTemplateVersionRow }> {
  const current = await requireEmailTemplate(
    input.client,
    input.tenantId,
    input.templateId,
  );

  input.validateEffectiveTemplate?.(current);

  const binding = bindingOf(
    input.patch.editorMetadata ?? current.editor_metadata,
  );

  const { data, error } = await input.client.rpc("update_email_template", {
    p_tenant_id: input.tenantId,
    p_template_id: input.templateId,
    p_expected_version: current.version,
    p_patch: toJsonObject(toPatchPayload(input.patch)),
    p_binding: binding,
    p_sync_bindings: Boolean(binding ?? bindingOf(current.editor_metadata)),
  });

  if (error) {
    throwCommandError(error);
  }

  return savedTemplate(data);
}

export async function deleteEmailTemplate(
  client: TemplateClient,
  tenantId: string,
  templateId: string,
): Promise<void> {
  const { error } = await client.rpc("delete_email_template", {
    p_tenant_id: tenantId,
    p_template_id: templateId,
  });

  if (error) {
    throwCommandError(error);
  }
}

export async function duplicateEmailTemplate(input: {
  client: TemplateClient;
  tenantId: string;
  templateId: string;
}): Promise<{ template: EmailTemplateRow; version: EmailTemplateVersionRow }> {
  const source = await requireEmailTemplate(
    input.client,
    input.tenantId,
    input.templateId,
  );

  const { data, error } = await input.client.rpc("duplicate_email_template", {
    p_tenant_id: input.tenantId,
    p_template_id: input.templateId,
    p_expected_version: source.version,
    p_binding: bindingOf(source.editor_metadata),
  });

  if (error) {
    throwCommandError(error);
  }

  return savedTemplate(data);
}

export async function listEmailTemplateVersions(
  client: TemplateClient,
  tenantId: string,
  templateId: string,
): Promise<EmailTemplateVersionRow[]> {
  const { data, error } = await client
    .from(EMAIL_TEMPLATE_VERSIONS_TABLE)
    .select(TEMPLATE_VERSION_COLUMNS)
    .eq("tenant_id", tenantId)
    .eq("template_id", templateId)
    .order("version", { ascending: false });

  if (error) {
    throwSupabaseError(error);
  }

  return (data ?? []).map((row) => parseTemplateVersionRow(row));
}

export async function restoreEmailTemplateVersion(input: {
  client: TemplateClient;
  tenantId: string;
  templateId: string;
  version: number;
}): Promise<{ template: EmailTemplateRow; version: EmailTemplateVersionRow }> {
  const current = await requireEmailTemplate(
    input.client,
    input.tenantId,
    input.templateId,
  );

  const { data: versionRow, error: versionError } = await input.client
    .from(EMAIL_TEMPLATE_VERSIONS_TABLE)
    .select(TEMPLATE_VERSION_COLUMNS)
    .eq("tenant_id", input.tenantId)
    .eq("template_id", input.templateId)
    .eq("version", input.version)
    .maybeSingle();

  if (versionError) {
    throwSupabaseError(versionError);
  }

  if (!versionRow) {
    throw new ApiHttpError(404, "Email template version not found");
  }

  const restored = parseTemplateVersionRow(versionRow);
  const binding = bindingOf(restored.editor_metadata);

  const { data, error } = await input.client.rpc(
    "restore_email_template_version",
    {
      p_tenant_id: input.tenantId,
      p_template_id: input.templateId,
      p_version: input.version,
      p_expected_version: current.version,
      p_binding: binding,
      p_sync_bindings: Boolean(binding ?? bindingOf(current.editor_metadata)),
    },
  );

  if (error) {
    throwCommandError(error);
  }

  return savedTemplate(data);
}
