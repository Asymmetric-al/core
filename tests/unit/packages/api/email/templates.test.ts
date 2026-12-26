import { POST as assetUpload } from "../../../../../packages/api/src/email/assets";
import { POST as connect } from "../../../../../packages/api/src/email/connect";
import { POST as send } from "../../../../../packages/api/src/email/test-send";
import {
  POST as draftSend,
  POST_STORED_TEMPLATE as savedSend,
} from "../../../../../packages/api/src/email/template-test-send";
import { z } from "zod";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import {
  callerHeaders,
  strictReadFetch,
} from "../admin/organization-funds-fixture";
import { mailCaller, mailRequests, sessionRequests } from "./mail-requests";
import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, test, vi } from "vitest";
import {
  DELETE_TEMPLATE,
  GET,
  GET_TEMPLATE,
  GET_VERSIONS,
  PATCH_TEMPLATE,
  POST,
  POST_DUPLICATE,
  POST_EXPORT,
  POST_RESTORE,
} from "../../../../../packages/api/src/email/templates";

const transport = mailRequests();
const tenant = mailCaller.tenantId;

function template(fields: JsonObject = {}) {
  return {
    id: "template_1",
    tenant_id: tenant,
    name: "May Update",
    description: null,
    category: "campaign",
    builder: "react_email",
    builder_version: "1.3.8",
    design_json: {},
    html_content: null,
    html_exported_at: null,
    text_content: null,
    text_exported_at: null,
    editor_metadata: {},
    legacy_unlayer_project_id: null,
    default_subject: null,
    default_preheader: null,
    is_active: true,
    is_system: false,
    version: 1,
    created_at: "2026-03-01T00:00:00Z",
    updated_at: "2026-03-01T00:00:00Z",
    created_by: null,
    ...fields,
  };
}

function versionRow(id: string, number: number, templateId = "template_1") {
  return {
    id,
    template_id: templateId,
    tenant_id: tenant,
    version: number,
    builder: "react_email",
    builder_version: "1.3.8",
    design_json: {},
    html_content: null,
    text_content: null,
    subject: null,
    preheader: null,
    editor_metadata: {},
    created_at: "2026-03-01T00:00:00Z",
    created_by: null,
  };
}

const saved = (
  fields: JsonObject,
  id: string,
  number: number,
  templateId = "template_1",
) => ({
  template: template({ ...fields, id: templateId, version: number }),
  version: versionRow(id, number, templateId),
});

const command = vi.fn<
  (name: string, args: JsonObject) => JsonObject | Response | null
>(() => {
  throw new Error("Unexpected template write");
});

const reads =
  vi.fn<(table: string, tenantId: string, id: string | null) => void>();

const proof = vi.fn<(args: JsonObject) => void>();
let current: JsonObject | null;
const argsSchema = z.record(z.string(), z.json());

async function serve(url: URL, request: Request) {
  if (
    request.method === "POST" &&
    url.pathname.startsWith("/rest/v1/rpc/") &&
    !url.search
  ) {
    const name = url.pathname.slice("/rest/v1/rpc/".length);
    const args = argsSchema.parse(await request.json());

    if (name === "check_staff_session") {
      z.strictObject({
        p_tenant_id: z.literal(tenant),
        p_touch: z.literal(false),
      }).parse(args);
      proof(args);

      return Response.json({
        state: "active",
        user_id: mailCaller.userId,
        session_id: "session_1",
        proof: "password",
      });
    }

    const answer = command(name, args);

    return answer instanceof Response ? answer : Response.json(answer);
  }

  const table = url.pathname.slice("/rest/v1/".length);
  const params = url.searchParams;

  if (
    request.method !== "GET" ||
    !url.pathname.startsWith("/rest/v1/") ||
    params.get("tenant_id") !== `eq.${tenant}` ||
    !["email_templates", "email_template_versions"].includes(table)
  ) {
    throw new Error("Unexpected template read");
  }

  const id = params.get(table === "email_templates" ? "id" : "template_id");
  reads(table, tenant, id);
  const other = "22222222-2222-4222-8222-222222222222";

  const versions = [
    { ...versionRow("foreign", 2), tenant_id: other },
    versionRow("version_2", 2, "template_1"),
  ];

  if (table === "email_template_versions" && params.has("version")) {
    const number = z.coerce
      .number()
      .int()
      .parse(
        z
          .string()
          .regex(/^eq\.\d+$/u)
          .parse(params.get("version"))
          .slice(3),
      );

    const query = strictTableClient({ email_template_versions: versions }).from(
      "email_template_versions",
    );

    const result = await query
      .select(z.string().parse(params.get("select")))
      .eq("tenant_id", tenant)
      .eq("template_id", z.string().regex(/^eq\./u).parse(id).slice(3))
      .eq("version", number);

    return Response.json(result.data);
  }

  const read = strictReadFetch({
    email_templates: [
      template({ tenant_id: other }),
      ...(current ? [current] : []),
    ],
    email_template_versions: versions,
  });

  return await read(url, { method: "GET", headers: request.headers });
}

function createJsonRequest(body: unknown, method = "POST"): NextRequest {
  return new NextRequest("https://example.com/api/email/templates", {
    method,
    headers: {
      "content-type": "application/json",
      ...callerHeaders(mailCaller),
    },
    body: JSON.stringify(body),
  });
}

function sessionRequest(
  url: string,
  init: ConstructorParameters<typeof NextRequest>[1] = {},
): NextRequest {
  return new NextRequest(url, {
    ...init,
    headers: { ...callerHeaders(mailCaller) },
  });
}

function templateContext(templateId = "template_1") {
  return {
    params: Promise.resolve({ templateId }),
  };
}

function patchTemplate(body: JsonObject) {
  return PATCH_TEMPLATE(createJsonRequest(body, "PATCH"), templateContext());
}

function expectOneTemplateRead() {
  expect(reads).toHaveBeenCalledExactlyOnceWith(
    "email_templates",
    tenant,
    "eq.template_1",
  );
}

const refundMetadata = {
  contributionCorrection: {
    family: "refund_notification",
    variant: "refund_completed",
  },
};

function restoreContext(templateId = "template_1", version = "2") {
  return {
    params: Promise.resolve({ templateId, version }),
  };
}

describe("api/email/templates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    current = template();
    command.mockReset();
    transport.mockImplementation(sessionRequests(serve));
  });

  it("creates provider-neutral React Email templates (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    command.mockReturnValueOnce(saved({ name: "May Update" }, "version_1", 1));

    const response = await POST(
      createJsonRequest({
        name: "May Update",
        category: "campaign",
        builder: "react_email",
        builderVersion: "1.3.8",
        designJson: { type: "doc", content: [] },
        htmlContent: "<p>Hello {{first_name}}</p>",
        textContent: "Hello {{first_name}}",
        defaultSubject: "May update",
        defaultPreheader: "A short note",
      }),
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      success: true,
      template: template({
        id: "template_1",
        name: "May Update",
        builder: "react_email",
        version: 1,
      }),
      version: versionRow("version_1", 1),
    });
    expect(command).toHaveBeenCalledExactlyOnceWith("create_email_template", {
      p_tenant_id: tenant,
      p_binding: null,
      p_payload: {
        name: "May Update",
        category: "campaign",
        description: null,
        builder: "react_email",
        builder_version: "1.3.8",
        design_json: { type: "doc", content: [] },
        html_content: "<p>Hello {{first_name}}</p>",
        text_content: "Hello {{first_name}}",
        default_subject: "May update",
        default_preheader: "A short note",
        editor_metadata: {},
        legacy_unlayer_project_id: null,
        is_active: true,
        is_system: false,
      },
    });
  });

  it("lists tenant-scoped templates (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    const id = "33333333-3333-4333-8333-333333333333";
    current = template({ id });

    const response = await GET(
      sessionRequest("https://example.com/api/email/templates"),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      templates: [
        template({
          id,
          tenant_id: tenant,
          builder: "react_email",
        }),
      ],
    });
    expect(reads.mock.calls).toEqual([
      ["email_templates", tenant, null],
      ["email_templates", tenant, `gt.${id}`],
    ]);
  });

  it("rejects unknown merge tags before creating templates", async () => {
    const response = await POST(
      createJsonRequest({
        name: "Broken",
        builder: "react_email",
        designJson: { type: "doc", content: [] },
        htmlContent: "<p>{{made_up_tag}}</p>",
        textContent: "{{made_up_tag}}",
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toHaveProperty(
      "error",
      expect.stringContaining("Unknown merge tag: made_up_tag"),
    );
    expect(command).not.toHaveBeenCalled();
  });

  it("reads one tenant-scoped template (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    const response = await GET_TEMPLATE(
      sessionRequest("https://example.com/api/email/templates/template_1"),
      templateContext(),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      template: template({
        id: "template_1",
        tenant_id: tenant,
        builder: "react_email",
      }),
    });
    expect(reads).toHaveBeenCalledExactlyOnceWith(
      "email_templates",
      tenant,
      "eq.template_1",
    );
  });

  it("returns 404 when a template does not exist", async () => {
    current = null;

    const response = await GET_TEMPLATE(
      sessionRequest("https://example.com/api/email/templates/template_404"),
      templateContext("template_404"),
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      error: "Email template not found",
    });
  });

  it("patches templates and creates a new version through the store (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    current = template({
      id: "template_1",
      html_content: null,
      text_content: null,
      default_subject: null,
      default_preheader: null,
      editor_metadata: {},
      is_active: true,
    });
    command.mockReturnValueOnce(saved({ name: "Updated" }, "version_2", 2));

    const response = await PATCH_TEMPLATE(
      createJsonRequest(
        {
          name: "Updated",
          htmlContent: "<p>Hello {{first_name}}</p>",
          textContent: "Hello {{first_name}}",
        },
        "PATCH",
      ),
      templateContext(),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      template: template({ id: "template_1", name: "Updated", version: 2 }),
      version: versionRow("version_2", 2),
    });
    expectOneTemplateRead();
    expect(command).toHaveBeenCalledExactlyOnceWith("update_email_template", {
      p_tenant_id: tenant,
      p_template_id: "template_1",
      p_expected_version: 1,
      p_patch: {
        name: "Updated",
        builder: "react_email",
        html_content: "<p>Hello {{first_name}}</p>",
        text_content: "Hello {{first_name}}",
      },
      p_binding: null,
      p_sync_bindings: false,
    });
  });

  it("removes an existing binding with one read for a metadata patch", async () => {
    current = template({ editor_metadata: refundMetadata, version: 4 });
    command.mockReturnValueOnce(saved({}, "version_5", 5));

    const response = await patchTemplate({ editorMetadata: {} });

    expect(response.status).toBe(200);
    expectOneTemplateRead();
    expect(command).toHaveBeenCalledExactlyOnceWith("update_email_template", {
      p_tenant_id: tenant,
      p_template_id: "template_1",
      p_expected_version: 4,
      p_patch: { builder: "react_email", editor_metadata: {} },
      p_binding: null,
      p_sync_bindings: true,
    });
  });

  it("renames without revalidating stored content and keeps the current binding", async () => {
    current = template({ editor_metadata: refundMetadata, version: 6 });
    command.mockReturnValueOnce(saved({ name: "Renamed" }, "version_7", 7));

    const response = await patchTemplate({ name: "Renamed" });

    expect(response.status).toBe(200);
    expectOneTemplateRead();
    expect(command).toHaveBeenCalledExactlyOnceWith("update_email_template", {
      p_tenant_id: tenant,
      p_template_id: "template_1",
      p_expected_version: 6,
      p_patch: { builder: "react_email", name: "Renamed" },
      p_binding: {
        family_key: "refund_notification",
        variant_key: "refund_completed",
        required_merge_tags: [
          "full_name",
          "gift_date",
          "donation_amount",
          "refund_amount",
          "donor_portal_link",
        ],
      },
      p_sync_bindings: true,
    });
  });

  it("rejects invalid patch tags before looking up a missing template", async () => {
    current = null;

    const response = await patchTemplate({ textContent: "{{made_up_tag}}" });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toHaveProperty(
      "error",
      expect.stringContaining("Unknown merge tag: made_up_tag"),
    );
    expect(reads).not.toHaveBeenCalled();
    expect(command).not.toHaveBeenCalled();
  });

  it("returns 404 without writing when only another tenant has the template", async () => {
    current = null;

    const response = await patchTemplate({ isActive: true });

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      error: "Email template not found",
    });
    expectOneTemplateRead();
    expect(command).not.toHaveBeenCalled();
  });

  it("refuses an unreadable version before writing", async () => {
    current = template({ version: null });

    const response = await patchTemplate({ htmlContent: "<p>Hello</p>" });

    expect(response.status).toBe(500);
    expectOneTemplateRead();
    expect(command).not.toHaveBeenCalled();
  });

  it("validates effective contribution correction template state before activation patches", async () => {
    current = template({
      id: "template_1",
      html_content: "<p>Hello {{full_name}}</p>",
      text_content: "Hello {{full_name}}",
      default_subject: "Refund update",
      default_preheader: null,
      editor_metadata: refundMetadata,
      is_active: false,
    });

    const response = await patchTemplate({ isActive: true });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toHaveProperty(
      "error",
      expect.stringContaining("Missing required merge tag"),
    );
    expectOneTemplateRead();
    expect(command).not.toHaveBeenCalled();
  });

  it("returns 409 without retrying when another edit replaces the validated version", async () => {
    current = template({ version: 7 });
    transport.mockImplementation(
      sessionRequests(async (url, request) => {
        const response = await serve(url, request);

        if (url.pathname === "/rest/v1/email_templates") {
          current = template({ version: 8, editor_metadata: refundMetadata });
        }

        return response;
      }),
    );
    command.mockImplementationOnce((_, args) =>
      args.p_expected_version === current?.version
        ? saved({}, "version_9", 9)
        : Response.json(
            { code: "40001", message: "Template changed" },
            { status: 400 },
          ),
    );

    const response = await patchTemplate({ textContent: "Updated" });

    expect(response.status).toBe(409);
    expectOneTemplateRead();
    expect(command).toHaveBeenCalledExactlyOnceWith("update_email_template", {
      p_tenant_id: tenant,
      p_template_id: "template_1",
      p_expected_version: 7,
      p_patch: { builder: "react_email", text_content: "Updated" },
      p_binding: null,
      p_sync_bindings: false,
    });
  });

  it("deletes templates through the tenant-scoped store (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    command.mockReturnValueOnce(null);

    const response = await DELETE_TEMPLATE(
      sessionRequest("https://example.com/api/email/templates/template_1", {
        method: "DELETE",
      }),
      templateContext(),
    );

    expect(response.status).toBe(204);
    expect(command).toHaveBeenCalledExactlyOnceWith("delete_email_template", {
      p_tenant_id: tenant,
      p_template_id: "template_1",
    });
  });

  it("duplicates templates into a new versioned template (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    command.mockReturnValueOnce(
      saved({ name: "May Update Copy" }, "version_copy", 1, "template_copy"),
    );

    const response = await POST_DUPLICATE(
      sessionRequest(
        "https://example.com/api/email/templates/template_1/duplicate",
        {
          method: "POST",
        },
      ),
      templateContext(),
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      success: true,
      template: template({
        id: "template_copy",
        name: "May Update Copy",
        version: 1,
      }),
      version: versionRow("version_copy", 1, "template_copy"),
    });
    expect(command).toHaveBeenCalledExactlyOnceWith(
      "duplicate_email_template",
      {
        p_tenant_id: tenant,
        p_template_id: "template_1",
        p_expected_version: 1,
        p_binding: null,
      },
    );
  });

  it("exports stored HTML and text content", async () => {
    current = template({
      id: "template_1",
      builder: "react_email",
      builder_version: "1.3.8",
      design_json: { type: "doc", content: [] },
      html_content: "<p>Hello</p>",
      text_content: "Hello",
      default_subject: "May update",
      default_preheader: "A note",
      version: 3,
    });

    const response = await POST_EXPORT(
      sessionRequest(
        "https://example.com/api/email/templates/template_1/export",
        {
          method: "POST",
        },
      ),
      templateContext(),
    );

    expect(proof).toHaveBeenCalledOnce();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      export: {
        builder: "react_email",
        builderVersion: "1.3.8",
        design: { type: "doc", content: [] },
        html: "<p>Hello</p>",
        text: "Hello",
        subject: "May update",
        preheader: "A note",
        version: 3,
      },
    });
  });

  it("rejects export when a template has no current exported content", async () => {
    current = template({
      id: "template_1",
      html_content: null,
      text_content: null,
    });

    const response = await POST_EXPORT(
      sessionRequest(
        "https://example.com/api/email/templates/template_1/export",
        {
          method: "POST",
        },
      ),
      templateContext(),
    );

    expect(proof).toHaveBeenCalledOnce();
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toHaveProperty(
      "error",
      expect.stringContaining("Template must be exported"),
    );
  });

  it("lists template versions after confirming the template belongs to tenant (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    current = template({ id: "template_1" });

    const response = await GET_VERSIONS(
      sessionRequest(
        "https://example.com/api/email/templates/template_1/versions",
      ),
      templateContext(),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      versions: [versionRow("version_2", 2, "template_1")],
    });
    expect(reads.mock.calls).toEqual([
      ["email_templates", tenant, "eq.template_1"],
      ["email_template_versions", tenant, "eq.template_1"],
    ]);
  });

  it("restores a numbered template version (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    current = template({ version: 2 });
    command.mockReturnValueOnce(saved({}, "version_3", 3));

    const response = await POST_RESTORE(
      sessionRequest(
        "https://example.com/api/email/templates/template_1/versions/2/restore",
        { method: "POST" },
      ),
      restoreContext("template_1", "2"),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      template: template({ id: "template_1", version: 3 }),
      version: versionRow("version_3", 3),
    });
    expect(command).toHaveBeenCalledExactlyOnceWith(
      "restore_email_template_version",
      {
        p_tenant_id: tenant,
        p_template_id: "template_1",
        p_version: 2,
        p_expected_version: 2,
        p_binding: null,
        p_sync_bindings: false,
      },
    );
  });

  it("rejects invalid restore versions", async () => {
    const response = await POST_RESTORE(
      sessionRequest(
        "https://example.com/api/email/templates/template_1/versions/nope/restore",
        { method: "POST" },
      ),
      restoreContext("template_1", "nope"),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: "Template version must be a positive integer",
    });
    expect(command).not.toHaveBeenCalled();
  });
});

test("denies a non-administrator before reading templates or writing", async () => {
  transport.mockImplementation(
    sessionRequests(serve, { ...mailCaller, isTenantAdmin: false }),
  );

  const response = await GET(
    sessionRequest("https://example.com/api/email/templates"),
  );

  expect(response.status).toBe(403);
  expect(reads).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalled();
});

test.each([
  ["asset upload", assetUpload],
  ["connection", connect],
  ["test send", send],
  ["draft test send", draftSend],
  ["stored template test send", savedSend],
] as const)(
  "the default %s handler refuses a non-administrator before any business request",
  async (_name, handle) => {
    const unexpected = vi.fn(async (): Promise<Response> => {
      throw new Error("A non-administrator reached the mail service");
    });

    transport.mockImplementation(
      sessionRequests(unexpected, { ...mailCaller, isTenantAdmin: false }),
    );
    const response = await handle(createJsonRequest({}));
    expect(response.status).toBe(403);
    expect(unexpected).not.toHaveBeenCalled();
  },
);
