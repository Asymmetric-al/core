import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { isRecord } from "../../../../../packages/api/src/shared/json-coerce";
import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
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

const {
  getAuthContextMock,
  requireRoleMock,
  createEmailTemplateMock,
  listEmailTemplatesMock,
  readEmailTemplateMock,
  requireEmailTemplateMock,
  updateEmailTemplateMock,
  deleteEmailTemplateMock,
  duplicateEmailTemplateMock,
  listEmailTemplateVersionsMock,
  restoreEmailTemplateVersionMock,
} = vi.hoisted(() => ({
  getAuthContextMock: vi.fn(),
  requireRoleMock: vi.fn(),
  createEmailTemplateMock: vi.fn(),
  listEmailTemplatesMock: vi.fn(),
  readEmailTemplateMock: vi.fn(),
  requireEmailTemplateMock: vi.fn(),
  updateEmailTemplateMock: vi.fn(),
  deleteEmailTemplateMock: vi.fn(),
  duplicateEmailTemplateMock: vi.fn(),
  listEmailTemplateVersionsMock: vi.fn(),
  restoreEmailTemplateVersionMock: vi.fn(),
}));

const proof = vi.fn<typeof fetch>(async (input, init) => {
  const request = new Request(input, init);

  if (new URL(request.url).origin !== FAKE_SUPABASE_URL) {
    throw new Error("Unexpected database destination");
  }

  const body: unknown = await request.json();

  if (
    request.method !== "POST" ||
    new URL(request.url).pathname !== "/rest/v1/rpc/check_staff_session" ||
    !isRecord(body) ||
    body.p_tenant_id !== "tenant_1" ||
    body.p_touch !== false
  ) {
    throw new Error("Unexpected proof request");
  }

  return Response.json({
    state: "active",
    user_id: "user_1",
    session_id: "session_1",
    proof: "password",
  });
});

const sessionClient = createFakeSupabaseClient(proof);

afterEach(() => {
  for (const result of proof.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected template request", { cause: result.value });
    }
  }
});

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
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    createRequestSessionClient: async () => sessionClient,
  }),
);

vi.mock("../../../../../packages/api/src/email/template-store", () => ({
  createEmailTemplate: createEmailTemplateMock,
  listEmailTemplates: listEmailTemplatesMock,
  readEmailTemplate: readEmailTemplateMock,
  requireEmailTemplate: requireEmailTemplateMock,
  updateEmailTemplate: updateEmailTemplateMock,
  deleteEmailTemplate: deleteEmailTemplateMock,
  duplicateEmailTemplate: duplicateEmailTemplateMock,
  listEmailTemplateVersions: listEmailTemplateVersionsMock,
  restoreEmailTemplateVersion: restoreEmailTemplateVersionMock,
}));

function createJsonRequest(body: unknown, method = "POST"): NextRequest {
  return new NextRequest("https://example.com/api/email/templates", {
    method,
    headers: {
      "content-type": "application/json",
      authorization: "Bearer fixture",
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
    headers: { authorization: "Bearer fixture" },
  });
}

function templateContext(templateId = "template_1") {
  return {
    params: Promise.resolve({ templateId }),
  };
}

function restoreContext(templateId = "template_1", version = "2") {
  return {
    params: Promise.resolve({ templateId, version }),
  };
}

describe("api/email/templates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAuthContextMock.mockResolvedValue({
      tenantId: "tenant_1",
      profileId: "profile_1",
      userId: "user_1",
      role: "admin",
    });
    requireRoleMock.mockReturnValue(undefined);
  });

  it("creates provider-neutral React Email templates (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    createEmailTemplateMock.mockResolvedValueOnce({
      template: {
        id: "template_1",
        name: "May Update",
        builder: "react_email",
        version: 1,
      },
      version: { id: "version_1", version: 1 },
    });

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
      template: {
        id: "template_1",
        name: "May Update",
        builder: "react_email",
        version: 1,
      },
      version: { id: "version_1", version: 1 },
    });
    const submitted: unknown = createEmailTemplateMock.mock.calls[0]?.[0];
    assert(isRecord(submitted));
    expect(submitted.template).toMatchObject({
      builder: "react_email",
      designJson: { type: "doc", content: [] },
      htmlContent: "<p>Hello {{first_name}}</p>",
      textContent: "Hello {{first_name}}",
    });
    expect(createEmailTemplateMock).toHaveBeenCalledWith({
      client: sessionClient,
      tenantId: "tenant_1",
      template: submitted.template,
    });
  });

  it("lists tenant-scoped templates (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    listEmailTemplatesMock.mockResolvedValueOnce([
      { id: "template_1", tenant_id: "tenant_1", builder: "react_email" },
    ]);

    const response = await GET(
      sessionRequest("https://example.com/api/email/templates"),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      templates: [
        { id: "template_1", tenant_id: "tenant_1", builder: "react_email" },
      ],
    });
    expect(listEmailTemplatesMock).toHaveBeenCalledWith(
      sessionClient,
      "tenant_1",
    );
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
    expect(createEmailTemplateMock).not.toHaveBeenCalled();
  });

  it("reads one tenant-scoped template (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    readEmailTemplateMock.mockResolvedValueOnce({
      id: "template_1",
      tenant_id: "tenant_1",
      builder: "react_email",
    });

    const response = await GET_TEMPLATE(
      sessionRequest("https://example.com/api/email/templates/template_1"),
      templateContext(),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      template: {
        id: "template_1",
        tenant_id: "tenant_1",
        builder: "react_email",
      },
    });
    expect(readEmailTemplateMock).toHaveBeenCalledWith(
      sessionClient,
      "tenant_1",
      "template_1",
    );
  });

  it("returns 404 when a template does not exist", async () => {
    readEmailTemplateMock.mockResolvedValueOnce(null);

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
    readEmailTemplateMock.mockResolvedValueOnce({
      id: "template_1",
      html_content: null,
      text_content: null,
      default_subject: null,
      default_preheader: null,
      editor_metadata: {},
      is_active: true,
    });
    updateEmailTemplateMock.mockResolvedValueOnce({
      template: {
        id: "template_1",
        name: "Updated",
        version: 2,
      },
      version: { id: "version_2", version: 2 },
    });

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
      template: { id: "template_1", name: "Updated", version: 2 },
      version: { id: "version_2", version: 2 },
    });
    const submitted: unknown = updateEmailTemplateMock.mock.calls[0]?.[0];
    assert(isRecord(submitted));
    expect(submitted.patch).toMatchObject({ name: "Updated" });
    expect(updateEmailTemplateMock).toHaveBeenCalledWith({
      client: sessionClient,
      tenantId: "tenant_1",
      templateId: "template_1",
      patch: submitted.patch,
    });
  });

  it("validates effective contribution correction template state before activation patches", async () => {
    readEmailTemplateMock.mockResolvedValueOnce({
      id: "template_1",
      html_content: "<p>Hello {{full_name}}</p>",
      text_content: "Hello {{full_name}}",
      default_subject: "Refund update",
      default_preheader: null,
      editor_metadata: {
        contributionCorrection: {
          family: "refund_notification",
          variant: "refund_completed",
        },
      },
      is_active: false,
    });

    const response = await PATCH_TEMPLATE(
      createJsonRequest({ isActive: true }, "PATCH"),
      templateContext(),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toHaveProperty(
      "error",
      expect.stringContaining("Missing required merge tag"),
    );
    expect(updateEmailTemplateMock).not.toHaveBeenCalled();
  });

  it("deletes templates through the tenant-scoped store (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    deleteEmailTemplateMock.mockResolvedValueOnce(undefined);

    const response = await DELETE_TEMPLATE(
      sessionRequest("https://example.com/api/email/templates/template_1", {
        method: "DELETE",
      }),
      templateContext(),
    );

    expect(response.status).toBe(204);
    expect(deleteEmailTemplateMock).toHaveBeenCalledWith(
      sessionClient,
      "tenant_1",
      "template_1",
    );
  });

  it("duplicates templates into a new versioned template (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    duplicateEmailTemplateMock.mockResolvedValueOnce({
      template: { id: "template_copy", name: "May Update Copy", version: 1 },
      version: { id: "version_copy", version: 1 },
    });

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
      template: { id: "template_copy", name: "May Update Copy", version: 1 },
      version: { id: "version_copy", version: 1 },
    });
    expect(duplicateEmailTemplateMock).toHaveBeenCalledWith({
      client: sessionClient,
      tenantId: "tenant_1",
      templateId: "template_1",
    });
  });

  it("exports stored HTML and text content", async () => {
    requireEmailTemplateMock.mockResolvedValueOnce({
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
    requireEmailTemplateMock.mockResolvedValueOnce({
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

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toHaveProperty(
      "error",
      expect.stringContaining("Template must be exported"),
    );
  });

  it("lists template versions after confirming the template belongs to tenant (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    requireEmailTemplateMock.mockResolvedValueOnce({ id: "template_1" });
    listEmailTemplateVersionsMock.mockResolvedValueOnce([
      { id: "version_2", template_id: "template_1", version: 2 },
    ]);

    const response = await GET_VERSIONS(
      sessionRequest(
        "https://example.com/api/email/templates/template_1/versions",
      ),
      templateContext(),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      versions: [{ id: "version_2", template_id: "template_1", version: 2 }],
    });
    expect(requireEmailTemplateMock).toHaveBeenCalledWith(
      sessionClient,
      "tenant_1",
      "template_1",
    );
    expect(listEmailTemplateVersionsMock).toHaveBeenCalledWith(
      sessionClient,
      "tenant_1",
      "template_1",
    );
  });

  it("restores a numbered template version (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    restoreEmailTemplateVersionMock.mockResolvedValueOnce({
      template: { id: "template_1", version: 3 },
      version: { id: "version_3", version: 3 },
    });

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
      template: { id: "template_1", version: 3 },
      version: { id: "version_3", version: 3 },
    });
    expect(restoreEmailTemplateVersionMock).toHaveBeenCalledWith({
      client: sessionClient,
      tenantId: "tenant_1",
      templateId: "template_1",
      version: 2,
    });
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
    expect(restoreEmailTemplateVersionMock).not.toHaveBeenCalled();
  });
});
