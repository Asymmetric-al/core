import { toJsonObject } from "@asym/database/types";
import type { JsonObject } from "@asym/database/types";
import { z } from "zod";

import { PDF_TEMPLATE_CATEGORIES, pdfTemplateRowSchema } from "./answers";
import type {
  PDF_TEMPLATE_ENGINES,
  PDF_TEMPLATE_MIGRATION_STATUSES,
  PDF_TEMPLATE_ORIENTATIONS,
  PDF_TEMPLATE_PAGE_SIZES,
  PDF_TEMPLATE_STATUSES,
  PdfTemplateMargins,
  PdfTemplateRowAnswer,
} from "./answers";
import { commandHttpError } from "../shared/command-rpc";
import type { CommandRpcError } from "../shared/command-rpc";
import { ApiHttpError } from "../shared/http-errors";
import { newestFirst } from "../shared/newest-first";
import { readAllAfterId } from "../shared/read-all-pages";

import type { RequestSessionClient } from "../shared/request-session-client";

const PDF_TEMPLATES_TABLE = "pdf_templates";

const PDF_TEMPLATE_COLUMNS = [
  "id",
  "tenant_id",
  "name",
  "description",
  "thumbnail",
  "design",
  "html",
  "category",
  "page_size",
  "orientation",
  "margins",
  "tags",
  "status",
  "is_default",
  "engine",
  "native_schema_version",
  "native_template_current_draft_version_id",
  "native_template_current_published_version_id",
  "legacy_unlayer_project_id",
  "migration_status",
  "migration_report",
  "created_by",
  "created_at",
  "updated_at",
].join(", ");

type PdfTemplateClient = RequestSessionClient;

export type PdfTemplateCategory = (typeof PDF_TEMPLATE_CATEGORIES)[number];

const storedPdfTemplateRowSchema = pdfTemplateRowSchema.extend({
  category: z.enum(PDF_TEMPLATE_CATEGORIES).catch("custom"),
});

export type PdfTemplateStatus = (typeof PDF_TEMPLATE_STATUSES)[number];

export type PdfTemplateEngine = (typeof PDF_TEMPLATE_ENGINES)[number];

export type PdfTemplateMigrationStatus =
  (typeof PDF_TEMPLATE_MIGRATION_STATUSES)[number];

export type PdfTemplatePageSize = (typeof PDF_TEMPLATE_PAGE_SIZES)[number];

export type PdfTemplateOrientation = (typeof PDF_TEMPLATE_ORIENTATIONS)[number];

export type { PdfTemplateMargins } from "./answers";

export type PdfTemplateRow = PdfTemplateRowAnswer;

export interface PdfTemplateMutationInput {
  id?: string;
  name: string;
  description?: string | null;
  thumbnail?: string | null;
  design: JsonObject;
  html?: string | null;
  category?: PdfTemplateCategory;
  page_size?: PdfTemplatePageSize;
  orientation?: PdfTemplateOrientation;
  margins?: PdfTemplateMargins;
  tags?: string[];
  status?: PdfTemplateStatus;
  is_default?: boolean;
  engine?: PdfTemplateEngine;
  native_schema_version?: number | null;
  native_template_current_draft_version_id?: string | null;
  native_template_current_published_version_id?: string | null;
  legacy_unlayer_project_id?: string | null;
  migration_status?: PdfTemplateMigrationStatus;
  migration_report?: JsonObject;
}

export interface PdfTemplatePatchInput extends Partial<PdfTemplateMutationInput> {
  name?: string;
  design?: JsonObject;
}

export interface PdfTemplateListFilters {
  category?: PdfTemplateCategory;
  status?: PdfTemplateStatus;
  includeArchived?: boolean;
}

export class PdfTemplateStorageUnavailableError extends ApiHttpError {
  readonly code = "PDF_TEMPLATE_STORAGE_UNAVAILABLE";

  constructor() {
    super(
      503,
      "PDF template storage is unavailable in this environment. Apply the PDF Studio template table before saving templates.",
    );
    this.name = "PdfTemplateStorageUnavailableError";
  }
}

function isStorageMissing(error: { code?: string; message?: string }): boolean {
  const message = error.message?.toLowerCase() ?? "";

  return (
    message.includes(PDF_TEMPLATES_TABLE) &&
    (error.code === "PGRST205" ||
      error.code === "42P01" ||
      message.includes("schema cache") ||
      message.includes("could not find the table") ||
      message.includes("does not exist"))
  );
}

function throwSupabaseError(error: { code?: string; message?: string }): never {
  if (isStorageMissing(error)) {
    throw new PdfTemplateStorageUnavailableError();
  }

  throw new ApiHttpError(500, error.message ?? "PDF template storage error");
}

function throwCommandError(error: CommandRpcError): never {
  if (
    isStorageMissing({
      code: error.code ?? undefined,
      message: error.message ?? undefined,
    })
  ) {
    throw new PdfTemplateStorageUnavailableError();
  }

  throw commandHttpError(error, {
    notFound: "PDF template not found",
    fallback: "PDF template storage error",
  });
}

type PdfTemplatePayload = {
  id?: string;
  name: string;
  description: string | null;
  thumbnail: string | null;
  design: JsonObject;
  html: string | null;
  category: PdfTemplateCategory;
  page_size: PdfTemplatePageSize;
  orientation: PdfTemplateOrientation;
  margins: PdfTemplateMargins;
  tags: string[];
  status: PdfTemplateStatus;
  is_default: boolean;
  engine: PdfTemplateEngine;
  native_schema_version: number | null;
  native_template_current_draft_version_id: string | null;
  native_template_current_published_version_id: string | null;
  legacy_unlayer_project_id: string | null;
  migration_status: PdfTemplateMigrationStatus;
  migration_report: JsonObject;
};

function toTemplatePayload(
  input: PdfTemplateMutationInput,
): PdfTemplatePayload {
  const payload: PdfTemplatePayload = {
    name: input.name,
    description: input.description ?? null,
    thumbnail: input.thumbnail ?? null,
    design: input.design,
    html: input.html ?? null,
    category: input.category ?? "custom",
    page_size: input.page_size ?? "Letter",
    orientation: input.orientation ?? "portrait",
    margins:
      input.margins ?? ({ top: 72, right: 72, bottom: 72, left: 72 } as const),
    tags: input.tags ?? [],
    status: input.status ?? "draft",
    is_default: input.is_default ?? false,
    engine: input.engine ?? "unlayer",
    native_schema_version: input.native_schema_version ?? null,
    native_template_current_draft_version_id:
      input.native_template_current_draft_version_id ?? null,
    native_template_current_published_version_id:
      input.native_template_current_published_version_id ?? null,
    legacy_unlayer_project_id: input.legacy_unlayer_project_id ?? null,
    migration_status: input.migration_status ?? "not_started",
    migration_report: input.migration_report ?? {},
  };

  if (input.id) {
    payload.id = input.id;
  }

  return payload;
}

function toPatchPayload(input: PdfTemplatePatchInput): PdfTemplatePatchInput {
  const payload: PdfTemplatePatchInput = {};

  if (input.name !== undefined) {
    payload.name = input.name;
  }

  if (input.description !== undefined) {
    payload.description = input.description;
  }

  if (input.thumbnail !== undefined) {
    payload.thumbnail = input.thumbnail;
  }

  if (input.design !== undefined) {
    payload.design = input.design;
  }

  if (input.html !== undefined) {
    payload.html = input.html;
  }

  if (input.category !== undefined) {
    payload.category = input.category;
  }

  if (input.page_size !== undefined) {
    payload.page_size = input.page_size;
  }

  if (input.orientation !== undefined) {
    payload.orientation = input.orientation;
  }

  if (input.margins !== undefined) {
    payload.margins = input.margins;
  }

  if (input.tags !== undefined) {
    payload.tags = input.tags;
  }

  if (input.status !== undefined) {
    payload.status = input.status;
  }

  if (input.is_default !== undefined) {
    payload.is_default = input.is_default;
  }

  if (input.engine !== undefined) {
    payload.engine = input.engine;
  }

  if (input.native_schema_version !== undefined) {
    payload.native_schema_version = input.native_schema_version;
  }

  if (input.native_template_current_draft_version_id !== undefined) {
    payload.native_template_current_draft_version_id =
      input.native_template_current_draft_version_id;
  }

  if (input.native_template_current_published_version_id !== undefined) {
    payload.native_template_current_published_version_id =
      input.native_template_current_published_version_id;
  }

  if (input.legacy_unlayer_project_id !== undefined) {
    payload.legacy_unlayer_project_id = input.legacy_unlayer_project_id;
  }

  if (input.migration_status !== undefined) {
    payload.migration_status = input.migration_status;
  }

  if (input.migration_report !== undefined) {
    payload.migration_report = input.migration_report;
  }

  return payload;
}

export async function listPdfTemplates(
  client: PdfTemplateClient,
  tenantId: string,
  filters: PdfTemplateListFilters = {},
): Promise<PdfTemplateRow[]> {
  const rows = await readAllAfterId(async (afterId, pageSize) => {
    let query = client
      .from(PDF_TEMPLATES_TABLE)
      .select(PDF_TEMPLATE_COLUMNS)
      .eq("tenant_id", tenantId);

    if (filters.category) {
      query = query.eq("category", filters.category);
    }

    if (filters.status) {
      query = query.eq("status", filters.status);
    } else if (!filters.includeArchived) {
      query = query.neq("status", "archived");
    }

    if (afterId !== null) {
      query = query.gt("id", afterId);
    }

    const { data, error } = await query
      .order("id", { ascending: true })
      .limit(pageSize);

    if (error) {
      throwSupabaseError(error);
    }

    return {
      data: z.array(storedPdfTemplateRowSchema).parse(data),
      error: null,
    };
  });

  return rows.sort(newestFirst("updated_at"));
}

export async function readPdfTemplate(
  client: PdfTemplateClient,
  tenantId: string,
  templateId: string,
): Promise<PdfTemplateRow | null> {
  const { data, error } = await client
    .from(PDF_TEMPLATES_TABLE)
    .select(PDF_TEMPLATE_COLUMNS)
    .eq("tenant_id", tenantId)
    .eq("id", templateId)
    .maybeSingle();

  if (error) {
    throwSupabaseError(error);
  }

  return data ? storedPdfTemplateRowSchema.parse(data) : null;
}

export async function requirePdfTemplate(
  client: PdfTemplateClient,
  tenantId: string,
  templateId: string,
): Promise<PdfTemplateRow> {
  const template = await readPdfTemplate(client, tenantId, templateId);

  if (!template || template.status === "archived") {
    throw new ApiHttpError(404, "PDF template not found");
  }

  return template;
}

export async function createPdfTemplate(input: {
  client: PdfTemplateClient;
  tenantId: string;
  template: PdfTemplateMutationInput;
}): Promise<PdfTemplateRow> {
  const { data, error } = await input.client.rpc("create_pdf_template", {
    p_tenant_id: input.tenantId,
    p_payload: toJsonObject(toTemplatePayload(input.template)),
  });

  if (error) {
    throwCommandError(error);
  }

  return storedPdfTemplateRowSchema.parse(data);
}

export async function updatePdfTemplate(input: {
  client: PdfTemplateClient;
  tenantId: string;
  templateId: string;
  patch: PdfTemplatePatchInput;
}): Promise<PdfTemplateRow> {
  const { data, error } = await input.client.rpc("update_pdf_template", {
    p_tenant_id: input.tenantId,
    p_template_id: input.templateId,
    p_patch: toJsonObject(toPatchPayload(input.patch)),
  });

  if (error) {
    throwCommandError(error);
  }

  return storedPdfTemplateRowSchema.parse(data);
}

export async function archivePdfTemplate(
  client: PdfTemplateClient,
  tenantId: string,
  templateId: string,
): Promise<void> {
  const { error } = await client.rpc("archive_pdf_template", {
    p_tenant_id: tenantId,
    p_template_id: templateId,
  });

  if (error) {
    throwCommandError(error);
  }
}
