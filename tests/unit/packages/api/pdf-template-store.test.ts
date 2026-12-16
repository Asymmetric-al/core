import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { assert, describe, expect, it } from "vitest";

import {
  archivePdfTemplate,
  createPdfTemplate,
  listPdfTemplates,
  readPdfTemplate,
  PdfTemplateStorageUnavailableError,
  updatePdfTemplate,
} from "../../../../packages/api/src/pdf-templates/store";
import type { PdfTemplateRow } from "../../../../packages/api/src/pdf-templates/store";
import type { JsonObject } from "@asym/database/types";
import { jsonObjectSchema } from "../../../../packages/database/types/json";

type QueryResponse = {
  data?: unknown;
  error?: { code?: string; message?: string } | null;
};

function createFakeSupabase(
  responses: QueryResponse[],
  commandResponse: QueryResponse = {},
) {
  const records: { table: string; filters: [string, string][] }[] = [];
  const commands: [string, JsonObject][] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const table = pathname.slice("/rest/v1/".length);

    if (table.startsWith("rpc/")) {
      commands.push([
        table.slice(4),
        await parsePostgrestJsonBody(init, jsonObjectSchema),
      ]);

      return commandResponse.error
        ? Response.json(commandResponse.error, { status: 400 })
        : Response.json(commandResponse.data ?? null);
    }

    const filters: [string, string][] = [];

    for (const [column, value] of searchParams) {
      if (value.startsWith("eq.")) {
        filters.push([column, value.slice(3)]);
      } else if (value.startsWith("neq.")) {
        filters.push([`${column}:neq`, value.slice(4)]);
      }
    }

    records.push({ table, filters });
    const next = responses.shift();

    if (!next) {
      throw new Error(`No fake Supabase response for ${table}`);
    }

    if (next.error) {
      return Response.json(next.error, { status: 400 });
    }

    if (next.data === null || next.data === undefined) {
      return Response.json([]);
    }

    return Response.json(Array.isArray(next.data) ? next.data : [next.data]);
  });

  return { client, records, commands };
}

function templateRow(overrides: Partial<PdfTemplateRow> = {}): PdfTemplateRow {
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

describe("pdf template store", () => {
  it.each(["unlayer", "asym_pdf_document_builder"] as const)(
    "can read and resave a legacy category for %s without inventing a receipt category (D-18: AL-2677 WP4b Wave 3: template writes are tenant_guard commands on the caller's session)",
    async (engine) => {
      const legacy = { ...templateRow({ engine }), category: "receipt" };

      const { client, commands } = createFakeSupabase([{ data: legacy }], {
        data: templateRow({ engine, category: "custom" }),
      });

      const opened = await readPdfTemplate(client, "tenant_1", legacy.id);
      expect(opened?.category).toBe("custom");
      assert.exists(opened);

      const saved = await updatePdfTemplate({
        client,
        tenantId: "tenant_1",
        templateId: legacy.id,
        patch: { category: opened.category },
      });

      expect(saved.category).toBe("custom");
      expect(commands).toEqual([
        [
          "update_pdf_template",
          {
            p_tenant_id: "tenant_1",
            p_template_id: legacy.id,
            p_patch: { category: "custom" },
          },
        ],
      ]);
      expect(legacy.category).toBe("receipt");
    },
  );

  it.each(["unlayer", "asym_pdf_document_builder"] as const)(
    "normalizes legacy categories for %s list/detail and preserves valid categories (D-18: AL-2677 WP4b Wave 3: template writes are tenant_guard commands on the caller's session)",
    async (engine) => {
      const legacyRows = [
        "receipt",
        "newsletter",
        "briefing",
        "unrecognized",
      ].map((category) => ({ ...templateRow({ engine }), category }));

      const valid = templateRow({ engine, category: "tax_receipt" });

      const { client } = createFakeSupabase([
        { data: [...legacyRows, valid] },
        ...legacyRows.map((row) => ({ data: row })),
      ]);

      const listed = await listPdfTemplates(client, "tenant_1");
      expect(listed.map((row) => row.category)).toEqual([
        "custom",
        "custom",
        "custom",
        "custom",
        "tax_receipt",
      ]);

      for (const row of legacyRows) {
        await expect(
          readPdfTemplate(client, "tenant_1", row.id),
        ).resolves.toMatchObject({
          category: "custom",
          engine,
        });
      }

      expect(legacyRows[0]?.category).toBe("receipt");
    },
  );

  it("lists tenant templates while excluding archived rows by default (D-18: AL-2677 WP4b Wave 3: template writes are tenant_guard commands on the caller's session)", async () => {
    const row = templateRow();
    const { client, records } = createFakeSupabase([{ data: [row] }]);

    const result = await listPdfTemplates(client, "tenant_1");

    expect(result).toEqual([row]);
    expect(records[0]).toMatchObject({
      table: "pdf_templates",
      filters: [
        ["tenant_id", "tenant_1"],
        ["status:neq", "archived"],
      ],
    });
  });

  it("creates tenant-scoped templates with safe document defaults and no actor or tenant of the caller's choosing (D-18: AL-2677 WP4b Wave 3: template writes are tenant_guard commands on the caller's session)", async () => {
    const row = templateRow({ category: "tax_receipt" });
    const { client, records, commands } = createFakeSupabase([], { data: row });

    const result = await createPdfTemplate({
      client,
      tenantId: "tenant_1",
      template: {
        name: "Tax receipt",
        design: { body: { rows: [] } },
        category: "tax_receipt",
      },
    });

    expect(result).toEqual(row);
    expect(records).toEqual([]);
    const command = commands[0];
    assert.isDefined(command);
    const [name, args] = command;
    expect(name).toBe("create_pdf_template");
    expect(args.p_tenant_id).toBe("tenant_1");
    expect(args.p_payload).toMatchObject({
      name: "Tax receipt",
      design: { body: { rows: [] } },
      category: "tax_receipt",
      page_size: "Letter",
      orientation: "portrait",
      status: "draft",
      engine: "unlayer",
      migration_status: "not_started",
    });
    expect(args.p_payload).not.toHaveProperty("created_by");
    expect(args.p_payload).not.toHaveProperty("tenant_id");
  });

  it("creates native missionary report templates without generated HTML as source (D-18: AL-2677 WP4b Wave 3: template writes are tenant_guard commands on the caller's session)", async () => {
    const row = templateRow({
      category: "missionary_report",
      engine: "asym_pdf_document_builder",
      html: null,
      migration_status: "rebuilt",
      native_schema_version: 1,
    });

    const { client, commands } = createFakeSupabase([], { data: row });

    const result = await createPdfTemplate({
      client,
      tenantId: "tenant_1",
      template: {
        name: "Missionary report",
        design: { version: 1, content: { type: "doc", content: [] } },
        category: "missionary_report",
        engine: "asym_pdf_document_builder",
        html: null,
        migration_status: "rebuilt",
        migration_report: {
          unsupportedFeatures: [],
        },
        native_schema_version: 1,
      },
    });

    expect(result).toEqual(row);
    expect(commands[0]?.[1].p_payload).toMatchObject({
      category: "missionary_report",
      engine: "asym_pdf_document_builder",
      html: null,
      migration_report: {
        unsupportedFeatures: [],
      },
      migration_status: "rebuilt",
      native_schema_version: 1,
    });
  });

  it("updates through update_pdf_template with only the patched fields (D-18: AL-2677 WP4b Wave 3: template writes are tenant_guard commands on the caller's session)", async () => {
    const current = templateRow();

    const { client, records, commands } = createFakeSupabase([], {
      data: templateRow({ name: "Updated" }),
    });

    const result = await updatePdfTemplate({
      client,
      tenantId: "tenant_1",
      templateId: current.id,
      patch: { name: "Updated" },
    });

    expect(result.name).toBe("Updated");
    expect(records).toEqual([]);
    expect(commands).toEqual([
      [
        "update_pdf_template",
        {
          p_tenant_id: "tenant_1",
          p_template_id: current.id,
          p_patch: { name: "Updated" },
        },
      ],
    ]);
  });

  it("answers 404 when the command finds no live template (D-18: AL-2677 WP4b Wave 3: template writes are tenant_guard commands on the caller's session)", async () => {
    const { client } = createFakeSupabase([], {
      error: { code: "P0002", message: "pdf_template_not_found" },
    });

    await expect(
      updatePdfTemplate({
        client,
        tenantId: "tenant_1",
        templateId: templateRow().id,
        patch: { name: "Gone" },
      }),
    ).rejects.toMatchObject({ status: 404, message: "PDF template not found" });
  });

  it("archives templates as the rollback-friendly delete path (D-18: AL-2677 WP4b Wave 3: template writes are tenant_guard commands on the caller's session)", async () => {
    const current = templateRow();
    const { client, commands } = createFakeSupabase([]);

    await archivePdfTemplate(client, "tenant_1", current.id);

    expect(commands).toEqual([
      [
        "archive_pdf_template",
        { p_tenant_id: "tenant_1", p_template_id: current.id },
      ],
    ]);
  });

  it("normalizes missing storage into an operator-safe setup error", async () => {
    const { client } = createFakeSupabase([
      {
        error: {
          code: "PGRST205",
          message: "Could not find the table public.pdf_templates",
        },
      },
    ]);

    await expect(listPdfTemplates(client, "tenant_1")).rejects.toBeInstanceOf(
      PdfTemplateStorageUnavailableError,
    );
  });
});
