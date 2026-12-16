import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { NextRequest } from "next/server";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DELETE_TEMPLATE,
  GET,
  GET_TEMPLATE,
  POST,
  PUT_TEMPLATE,
} from "../../../../packages/api/src/pdf-templates/index";

const {
  getAuthContextMock,
  requireRoleMock,
  archivePdfTemplateMock,
  createPdfTemplateMock,
  listPdfTemplatesMock,
  readPdfTemplateMock,
  updatePdfTemplateMock,
  sessionClient,
} = vi.hoisted(() => ({
  sessionClient: { kind: "session" },
  getAuthContextMock: vi.fn(),
  requireRoleMock: vi.fn(),
  archivePdfTemplateMock: vi.fn(),
  createPdfTemplateMock: vi.fn(),
  listPdfTemplatesMock: vi.fn(),
  readPdfTemplateMock: vi.fn(),
  updatePdfTemplateMock: vi.fn(),
}));

vi.mock("@asym/auth/context", () => ({
  getAuthContext: getAuthContextMock,
  requireRole: requireRoleMock,
  // AL-2675: the gates that replaced requireRole, stubbed alike.
  requireCapability: requireRoleMock,
  requireTenantAdministrator: requireRoleMock,
  requireRoleClass: requireRoleMock,
  requireAuth: () => undefined,
  requestScopeOf: () => ({
    tenantId: "tenant_1",
    assignmentId: "assignment_1",
  }),
}));

vi.mock(
  "../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    createRequestSessionClient: async () => sessionClient,
  }),
);

vi.mock("../../../../packages/api/src/pdf-templates/store", () => ({
  archivePdfTemplate: archivePdfTemplateMock,
  createPdfTemplate: createPdfTemplateMock,
  listPdfTemplates: listPdfTemplatesMock,
  readPdfTemplate: readPdfTemplateMock,
  updatePdfTemplate: updatePdfTemplateMock,
}));

vi.mock("../../../../packages/api/src/pdf-templates/store.ts", () => ({
  archivePdfTemplate: archivePdfTemplateMock,
  createPdfTemplate: createPdfTemplateMock,
  listPdfTemplates: listPdfTemplatesMock,
  readPdfTemplate: readPdfTemplateMock,
  updatePdfTemplate: updatePdfTemplateMock,
}));

const TEMPLATE_ID = "6ff7cd0e-ad92-455f-9bfc-6da56ce7ff6d";

function request(
  path: string,
  init?: ConstructorParameters<typeof NextRequest>[1],
) {
  const headers = new Headers(init?.headers);
  headers.set("authorization", "Bearer fixture");

  return new NextRequest(`https://admin.example.com${path}`, {
    ...init,
    headers,
  });
}

function jsonRequest(path: string, body: unknown, method = "POST") {
  return request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function templateContext(templateId = TEMPLATE_ID) {
  return {
    params: Promise.resolve({ templateId }),
  };
}

describe("api/pdf-templates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAuthContextMock.mockResolvedValue({
      tenantId: "tenant_1",
      profileId: "profile_1",
      role: "admin",
    });
    requireRoleMock.mockReturnValue(undefined);
  });

  it("lists active tenant PDF templates and preserves filters (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    listPdfTemplatesMock.mockResolvedValueOnce([
      {
        id: TEMPLATE_ID,
        tenant_id: "tenant_1",
        name: "Annual Statement",
        status: "draft",
      },
    ]);

    const response = await GET(
      request(
        "/api/pdf-templates?category=annual_statement&status=draft&includeArchived=true",
      ),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      templates: [
        {
          id: TEMPLATE_ID,
          tenant_id: "tenant_1",
          name: "Annual Statement",
          status: "draft",
        },
      ],
    });
    expect(listPdfTemplatesMock).toHaveBeenCalledWith(
      sessionClient,
      "tenant_1",
      {
        category: "annual_statement",
        status: "draft",
        includeArchived: true,
      },
    );
  });

  it("creates tenant-scoped document templates without provider calls (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    createPdfTemplateMock.mockResolvedValueOnce({
      id: TEMPLATE_ID,
      tenant_id: "tenant_1",
      name: "Tax Receipt",
      status: "draft",
    });

    const response = await POST(
      jsonRequest("/api/pdf-templates", {
        name: "Tax Receipt",
        description: "Year-end donor receipt",
        design: { body: { rows: [] } },
        html: "<p>{{full_name}}</p>",
        category: "tax_receipt",
        page_size: "Letter",
        orientation: "portrait",
        status: "draft",
      }),
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      success: true,
      template: {
        id: TEMPLATE_ID,
        tenant_id: "tenant_1",
        name: "Tax Receipt",
        status: "draft",
      },
    });
    const submitted: unknown = createPdfTemplateMock.mock.calls[0]?.[0];
    assert(isRecord(submitted));
    expect(submitted.template).toMatchObject({
      name: "Tax Receipt",
      category: "tax_receipt",
      design: { body: { rows: [] } },
    });
    expect(createPdfTemplateMock).toHaveBeenCalledWith({
      client: sessionClient,
      tenantId: "tenant_1",
      template: submitted.template,
    });
  });

  it("accepts native missionary report templates while keeping DocRaptor server-only (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    createPdfTemplateMock.mockResolvedValueOnce({
      id: TEMPLATE_ID,
      tenant_id: "tenant_1",
      name: "Missionary report",
      category: "missionary_report",
      engine: "asym_pdf_document_builder",
      status: "draft",
    });

    const response = await POST(
      jsonRequest("/api/pdf-templates", {
        name: "Missionary report",
        design: {
          version: 1,
          content: { type: "doc", content: [] },
        },
        html: null,
        category: "missionary_report",
        engine: "asym_pdf_document_builder",
        native_schema_version: 1,
        migration_status: "manual_rebuild_required",
        migration_report: {
          unsupportedFeatures: ["legacy custom HTML block"],
        },
      }),
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      success: true,
      template: {
        id: TEMPLATE_ID,
        tenant_id: "tenant_1",
        name: "Missionary report",
        category: "missionary_report",
        engine: "asym_pdf_document_builder",
        status: "draft",
      },
    });
    const submitted: unknown = createPdfTemplateMock.mock.calls[0]?.[0];
    assert(isRecord(submitted));
    expect(submitted.template).toMatchObject({
      category: "missionary_report",
      engine: "asym_pdf_document_builder",
      html: null,
      migration_status: "manual_rebuild_required",
      native_schema_version: 1,
    });
    expect(createPdfTemplateMock).toHaveBeenCalledWith({
      client: sessionClient,
      tenantId: "tenant_1",
      template: submitted.template,
    });
  });

  it("rejects invalid template ids before touching storage", async () => {
    const response = await GET_TEMPLATE(
      request("/api/pdf-templates/not-a-uuid"),
      templateContext("not-a-uuid"),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: "Template id must be a UUID",
    });
    expect(readPdfTemplateMock).not.toHaveBeenCalled();
  });

  it("hides archived templates from direct reads", async () => {
    readPdfTemplateMock.mockResolvedValueOnce({
      id: TEMPLATE_ID,
      tenant_id: "tenant_1",
      status: "archived",
    });

    const response = await GET_TEMPLATE(
      request(`/api/pdf-templates/${TEMPLATE_ID}`),
      templateContext(),
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      error: "PDF template not found",
    });
  });

  it("updates existing templates through the tenant-scoped store (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    updatePdfTemplateMock.mockResolvedValueOnce({
      id: TEMPLATE_ID,
      tenant_id: "tenant_1",
      name: "Updated receipt",
      status: "published",
    });

    const response = await PUT_TEMPLATE(
      jsonRequest(
        `/api/pdf-templates/${TEMPLATE_ID}`,
        {
          name: "Updated receipt",
          status: "published",
        },
        "PUT",
      ),
      templateContext(),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      template: {
        id: TEMPLATE_ID,
        tenant_id: "tenant_1",
        name: "Updated receipt",
        status: "published",
      },
    });
    const submitted: unknown = updatePdfTemplateMock.mock.calls[0]?.[0];
    assert(isRecord(submitted));
    expect(submitted.patch).toMatchObject({
      name: "Updated receipt",
      status: "published",
    });
    expect(updatePdfTemplateMock).toHaveBeenCalledWith({
      client: sessionClient,
      tenantId: "tenant_1",
      templateId: TEMPLATE_ID,
      patch: submitted.patch,
    });
  });

  it("archives templates instead of hard-deleting operational history (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    archivePdfTemplateMock.mockResolvedValueOnce(undefined);

    const response = await DELETE_TEMPLATE(
      request(`/api/pdf-templates/${TEMPLATE_ID}`, { method: "DELETE" }),
      templateContext(),
    );

    expect(response.status).toBe(204);
    expect(archivePdfTemplateMock).toHaveBeenCalledWith(
      sessionClient,
      "tenant_1",
      TEMPLATE_ID,
    );
  });
});
