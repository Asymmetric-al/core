import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { membershipsForRole } from "../../../fixtures/auth-memberships";

import { starterPdfTemplateFixtureByCategory } from "@asym/pdf-template-schema";
import {
  nativePreviewAnswerSchema,
  nativeRenderAnswerSchema,
} from "../../../../packages/api/src/pdf-templates/answers";
import {
  POST_NATIVE_MIGRATION_REPORT,
  POST_NATIVE_PREVIEW,
  POST_NATIVE_RENDER,
} from "../../../../packages/api/src/pdf-templates/native";

import { templateRow } from "./pdf-template-row";

const { getAuthContextMock, requireRoleMock } = vi.hoisted(() => ({
  getAuthContextMock: vi.fn(),
  requireRoleMock: vi.fn(),
}));

const transport = vi.fn<typeof fetch>();

const sessionClient = createFakeSupabaseClient(transport);
const reads = vi.spyOn(sessionClient, "from");

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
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

const TEMPLATE_ID = "6ff7cd0e-ad92-455f-9bfc-6da56ce7ff6d";

function jsonRequest(path: string, body: unknown) {
  return new NextRequest(`https://admin.example.test${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer fixture",
    },
    body: JSON.stringify(body),
  });
}

describe("native PDF Studio routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transport.mockImplementation(async (input, init) => {
      const req = new Request(input, init);
      throw new Error(`Unexpected PDF request ${req.url}`);
    });
    getAuthContextMock.mockResolvedValue({
      isAuthenticated: true,
      profileId: "profile_1",
      role: "admin",
      tenantId: "tenant_1",
      userId: "user_1",
      // AL-2675: the PDF studio is the tenant administrator's.
      memberships: membershipsForRole("admin", "tenant_1"),
    });
    requireRoleMock.mockReturnValue(undefined);
  });

  it("returns browser preview feedback without requiring DocRaptor credentials", async () => {
    const fixture = starterPdfTemplateFixtureByCategory.donation_receipt;

    const response = await POST_NATIVE_PREVIEW(
      jsonRequest("/api/pdf-templates/native/preview", {
        dataContext: fixture.sampleData,
        previewId: "route_preview",
        template: fixture.template,
      }),
    );

    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      preview: { status: "success", metadata: { finalPdfFidelity: false } },
      preflight: { ok: true },
    });
    expect(nativePreviewAnswerSchema.safeParse(body).success).toBe(true);
  });

  it("reports official render unavailability without leaking provider secrets", async () => {
    const fixture = starterPdfTemplateFixtureByCategory.donation_receipt;

    const response = await POST_NATIVE_RENDER(
      jsonRequest("/api/pdf-templates/native/render", {
        dataContext: fixture.sampleData,
        renderId: "route_render",
        template: fixture.template,
      }),
    );

    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      render: { status: "error", errors: [{ code: "native_render_disabled" }] },
    });
    expect(nativeRenderAnswerSchema.safeParse(body).success).toBe(true);
    expect(JSON.stringify(body)).not.toContain("DOCRAPTOR_API_KEY");
  });

  it("creates unsupported-feature reports for manual Unlayer rebuilds (D-18: AL-2677 WP4b Wave 3: the template is read on the caller's session client)", async () => {
    const read = vi.fn<(tenant: string | null, id: string | null) => void>();
    transport.mockImplementationOnce(async (input, init) => {
      const req = new Request(input, init);
      const url = new URL(req.url);

      if (
        req.method !== "GET" ||
        url.origin !== FAKE_SUPABASE_URL ||
        url.pathname !== "/rest/v1/pdf_templates"
      ) {
        throw new Error(`Unexpected PDF read ${url}`);
      }

      read(url.searchParams.get("tenant_id"), url.searchParams.get("id"));

      return Response.json([
        templateRow({
          category: "letter",
          design: { body: { rows: [] } },
          engine: "unlayer",
          html: "<div>Legacy</div>",
          id: TEMPLATE_ID,
          name: "Legacy donor letter",
          tenant_id: "tenant_1",
        }),
      ]);
    });

    const response = await POST_NATIVE_MIGRATION_REPORT(
      jsonRequest("/api/pdf-templates/native/migration-report", {
        templateId: TEMPLATE_ID,
        unsupportedFeatures: [
          {
            code: "raw_html_block",
            message: "Raw HTML must be rebuilt manually.",
            severity: "warning",
          },
        ],
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      report: {
        strategy: "manual_rebuild_with_report",
        status: "needs_manual_rebuild",
        legacyTemplate: { category: "donor_letter" },
      },
    });
    expect(reads).toHaveBeenCalledExactlyOnceWith("pdf_templates");
    expect(reads.mock.contexts[0]).toBe(sessionClient);
    expect(read).toHaveBeenCalledExactlyOnceWith(
      "eq.tenant_1",
      `eq.${TEMPLATE_ID}`,
    );
  });

  it.each([
    { code: "unrecognized_feature", message: "Invalid", severity: "warning" },
    { code: "raw_html_block", message: "Invalid", severity: "unrecognized" },
    {
      code: "raw_html_block",
      message: "Invalid",
      severity: "warning",
      extra: true,
    },
  ])(
    "rejects invalid unsupported-feature data before reading a template",
    async (feature) => {
      const response = await POST_NATIVE_MIGRATION_REPORT(
        jsonRequest("/api/pdf-templates/native/migration-report", {
          templateId: TEMPLATE_ID,
          unsupportedFeatures: [feature],
        }),
      );

      expect(response.status).toBe(400);
      expect(reads).not.toHaveBeenCalled();
      await expect(response.json()).resolves.toHaveProperty(
        "error",
        expect.any(String),
      );
    },
  );
});

afterEach(() => {
  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});
