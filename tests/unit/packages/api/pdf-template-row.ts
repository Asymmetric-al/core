import type { PdfTemplateRow } from "../../../../packages/api/src/pdf-templates/store";

export function templateRow(
  overrides: Partial<PdfTemplateRow> = {},
): PdfTemplateRow {
  return {
    id: "6ff7cd0e-ad92-455f-9bfc-6da56ce7ff6d",
    tenant_id: "tenant_1",
    name: "Annual Statement",
    description: null,
    thumbnail: null,
    design: { body: { rows: [] } },
    html: "<p>Hello</p>",
    category: "annual_statement",
    page_size: "Letter",
    orientation: "portrait",
    margins: { top: 72, right: 72, bottom: 72, left: 72 },
    tags: [],
    status: "draft",
    is_default: false,
    engine: "unlayer",
    native_schema_version: null,
    native_template_current_draft_version_id: null,
    native_template_current_published_version_id: null,
    legacy_unlayer_project_id: null,
    migration_status: "not_started",
    migration_report: {},
    created_by: "profile_1",
    created_at: "2026-05-15T00:00:00.000Z",
    updated_at: "2026-05-15T00:00:00.000Z",
    ...overrides,
  };
}
