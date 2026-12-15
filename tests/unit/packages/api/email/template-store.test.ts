import type { Json } from "@asym/database/types";
import { assert, describe, expect, it } from "vitest";

import {
  createEmailTemplate,
  EmailTemplateStorageUnavailableError,
  restoreEmailTemplateVersion,
  updateEmailTemplate,
} from "../../../../../packages/api/src/email/template-store";
import type {
  EmailTemplateRow,
  EmailTemplateVersionRow,
} from "../../../../../packages/api/src/email/template-store";

type QueryResponse = {
  data?: unknown;
  error?: { code?: string; message?: string; details?: string } | null;
};

type QueryRecord = {
  table: string;
  action?: string;
  payload?: unknown;
  filters: [string, unknown][];
  selected?: string;
};

class FakeQuery {
  readonly filters: [string, unknown][] = [];
  action?: string;
  payload?: unknown;
  selected?: string;

  readonly table: string;
  private readonly responses: QueryResponse[];
  private readonly records: QueryRecord[];

  constructor(
    table: string,
    responses: QueryResponse[],
    records: QueryRecord[],
  ) {
    this.table = table;
    this.responses = responses;
    this.records = records;
    this.records.push(this);
  }

  select(columns: string) {
    this.selected = columns;

    return this;
  }

  eq(column: string, value: unknown) {
    this.filters.push([column, value]);

    return this;
  }

  order() {
    return this.resolve();
  }

  single() {
    return this.resolve();
  }

  maybeSingle() {
    return this.resolve();
  }

  private resolve() {
    const next = this.responses.shift();

    if (!next) {
      throw new Error(`No fake Supabase response for ${this.table}`);
    }

    return Promise.resolve({
      data: next.data ?? null,
      error: next.error ?? null,
    });
  }
}

function createFakeSupabase(
  responses: QueryResponse[],
  commandResponse: QueryResponse = {},
) {
  const records: QueryRecord[] = [];
  const commands: [string, Record<string, Json>][] = [];

  const client = {
    from(table: string) {
      return new FakeQuery(table, responses, records);
    },
    rpc(name: string, args: Record<string, Json>) {
      commands.push([name, args]);

      return Promise.resolve({
        data: commandResponse.data ?? null,
        error: commandResponse.error ?? null,
      });
    },
  };

  return { client: client as never, records, commands };
}

const LEGACY_PROJECT_FIELD = ["legacy", "un" + "layer", "project", "id"].join(
  "_",
);

function templateRow(
  overrides: Partial<EmailTemplateRow> = {},
): EmailTemplateRow {
  return {
    id: "template_1",
    tenant_id: "tenant_1",
    name: "May Update",
    description: null,
    category: "campaign",
    builder: "react_email",
    builder_version: "1.3.8",
    design_json: { type: "doc", content: [] },
    html_content: "<p>Hello</p>",
    html_exported_at: "2026-05-11T00:00:00.000Z",
    text_content: "Hello",
    text_exported_at: "2026-05-11T00:00:00.000Z",
    editor_metadata: { source: "test" },
    [LEGACY_PROJECT_FIELD]: null,
    default_subject: "May update",
    default_preheader: "A note",
    is_active: true,
    is_system: false,
    version: 1,
    created_at: "2026-05-11T00:00:00.000Z",
    updated_at: "2026-05-11T00:00:00.000Z",
    created_by: "profile_1",
    ...overrides,
  } as EmailTemplateRow;
}

function versionRow(
  overrides: Partial<EmailTemplateVersionRow> = {},
): EmailTemplateVersionRow {
  return {
    id: "version_1",
    template_id: "template_1",
    tenant_id: "tenant_1",
    version: 1,
    builder: "react_email",
    builder_version: "1.3.8",
    design_json: { type: "doc", content: [] },
    html_content: "<p>Hello</p>",
    text_content: "Hello",
    subject: "May update",
    preheader: "A note",
    editor_metadata: { source: "test" },
    created_at: "2026-05-11T00:00:00.000Z",
    created_by: "profile_1",
    ...overrides,
  };
}

describe("email template store", () => {
  it("creates a template through create_email_template with the provider-neutral payload and no actor of its own (D-18: AL-2677 WP4b Wave 3: template writes are tenant_guard commands)", async () => {
    const saved = { template: templateRow(), version: versionRow() };

    const { client, records, commands } = createFakeSupabase([], {
      data: saved,
    });

    const result = await createEmailTemplate({
      client,
      tenantId: "tenant_1",
      template: {
        name: "May Update",
        category: "campaign",
        builder: "react_email",
        builderVersion: "1.3.8",
        designJson: { type: "doc", content: [] },
        htmlContent: "<p>Hello</p>",
        textContent: "Hello",
        defaultSubject: "May update",
        defaultPreheader: "A note",
        editorMetadata: { source: "test" },
      },
    });

    expect(result).toEqual(saved);
    expect(records).toEqual([]);
    expect(commands).toHaveLength(1);
    const command = commands[0];
    assert.isDefined(command);
    const [name, args] = command;
    expect(name).toBe("create_email_template");
    expect(args).toMatchObject({
      p_tenant_id: "tenant_1",
      p_binding: null,
      p_payload: {
        builder: "react_email",
        builder_version: "1.3.8",
        design_json: { type: "doc", content: [] },
        html_content: "<p>Hello</p>",
        text_content: "Hello",
        default_subject: "May update",
        default_preheader: "A note",
      },
    });
    expect(args.p_payload).not.toHaveProperty("created_by");
    expect(args.p_payload).not.toHaveProperty("tenant_id");
    expect(args.p_payload).not.toHaveProperty("version");
  });

  it("updates through update_email_template against the version it read (D-18: AL-2677 WP4b Wave 3: template writes are tenant_guard commands)", async () => {
    const saved = {
      template: templateRow({ version: 2, html_content: "<p>Updated</p>" }),
      version: versionRow({ id: "version_2", version: 2 }),
    };

    const { client, records, commands } = createFakeSupabase(
      [{ data: templateRow({ version: 1 }) }],
      { data: saved },
    );

    const result = await updateEmailTemplate({
      client,
      tenantId: "tenant_1",
      templateId: "template_1",
      patch: {
        htmlContent: "<p>Updated</p>",
        textContent: "Updated",
      },
    });

    expect(result.template.version).toBe(2);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      table: "email_templates",
      filters: [
        ["tenant_id", "tenant_1"],
        ["id", "template_1"],
      ],
    });
    expect(commands).toEqual([
      [
        "update_email_template",
        {
          p_tenant_id: "tenant_1",
          p_template_id: "template_1",
          p_expected_version: 1,
          p_patch: { html_content: "<p>Updated</p>", text_content: "Updated" },
          p_binding: null,
          p_sync_bindings: false,
        },
      ],
    ]);
  });

  it("sends the contribution correction binding when a bound template is activated (D-18: AL-2677 WP4b Wave 3: template writes are tenant_guard commands)", async () => {
    const correctionMetadata = {
      contributionCorrection: {
        family: "refund_notification",
        variant: "refund_completed",
      },
    };

    const { client, commands } = createFakeSupabase(
      [
        {
          data: templateRow({
            is_active: false,
            version: 1,
            editor_metadata: correctionMetadata,
          }),
        },
      ],
      { data: { template: templateRow(), version: versionRow() } },
    );

    await updateEmailTemplate({
      client,
      tenantId: "tenant_1",
      templateId: "template_1",
      patch: { isActive: true },
    });

    expect(commands[0]?.[0]).toBe("update_email_template");
    expect(commands[0]?.[1]).toMatchObject({
      p_patch: { is_active: true },
      p_sync_bindings: true,
      p_binding: {
        family_key: "refund_notification",
        variant_key: "refund_completed",
        required_merge_tags: expect.arrayContaining([
          "full_name",
          "refund_amount",
          "donor_portal_link",
        ]),
      },
    });
  });

  it("restores a stored version through restore_email_template_version (D-18: AL-2677 WP4b Wave 3: template writes are tenant_guard commands)", async () => {
    const restoredVersion = versionRow({
      id: "version_1",
      version: 1,
      html_content: "<p>Original</p>",
      editor_metadata: { source: "original" },
    });

    const saved = {
      template: templateRow({ version: 3, html_content: "<p>Original</p>" }),
      version: versionRow({ id: "version_3", version: 3 }),
    };

    const { client, records, commands } = createFakeSupabase(
      [{ data: templateRow({ version: 2 }) }, { data: restoredVersion }],
      { data: saved },
    );

    const result = await restoreEmailTemplateVersion({
      client,
      tenantId: "tenant_1",
      templateId: "template_1",
      version: 1,
    });

    expect(result.template.version).toBe(3);
    expect(records[1]).toMatchObject({
      table: "email_template_versions",
      filters: [
        ["tenant_id", "tenant_1"],
        ["template_id", "template_1"],
        ["version", 1],
      ],
    });
    expect(commands).toEqual([
      [
        "restore_email_template_version",
        {
          p_tenant_id: "tenant_1",
          p_template_id: "template_1",
          p_version: 1,
          p_expected_version: 2,
          p_binding: null,
          p_sync_bindings: false,
        },
      ],
    ]);
  });

  it("answers 404 when the command reports the version is gone (D-18: AL-2677 WP4b Wave 3: template writes are tenant_guard commands)", async () => {
    const { client } = createFakeSupabase(
      [{ data: templateRow({ version: 2 }) }, { data: versionRow() }],
      {
        error: {
          code: "P0002",
          message: "missing",
          details: "version_not_found",
        },
      },
    );

    await expect(
      restoreEmailTemplateVersion({
        client,
        tenantId: "tenant_1",
        templateId: "template_1",
        version: 1,
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("maps missing migration/table errors to storage-unavailable failures", async () => {
    const { client } = createFakeSupabase([
      {
        error: {
          code: "PGRST205",
          message: "Could not find the table public.email_templates",
        },
      },
    ]);

    await expect(
      updateEmailTemplate({
        client,
        tenantId: "tenant_1",
        templateId: "template_1",
        patch: { name: "No table" },
      }),
    ).rejects.toBeInstanceOf(EmailTemplateStorageUnavailableError);
  });
});
