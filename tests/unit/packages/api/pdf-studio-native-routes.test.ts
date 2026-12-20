import { pdfRequests, templateId as TEMPLATE_ID } from "./pdf-route-fixture";
import { templateRow } from "./pdf-template-row";
import { assignment, tenant } from "./file-route-fixture";
import { SupabaseClient } from "@supabase/supabase-js/dist/index.cjs";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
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

const { database, reads } = pdfRequests();

function jsonRequest(path: string, body: unknown) {
  return new NextRequest(`https://admin.example.test${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer fixture",
      "x-asym-role-class": "staff",
    },
    body: JSON.stringify(body),
  });
}

describe("native PDF Studio routes", () => {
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
    using sessionClients = vi.spyOn(
      SupabaseClient.prototype,
      "_listenForAuthEvents",
    );

    const read = vi.fn<(tenant: string | null, id: string | null) => void>();
    database.mockImplementationOnce(async (req) => {
      const url = new URL(req.url);

      if (
        req.method !== "GET" ||
        url.origin !== "http://127.0.0.1:54321" ||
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
          tenant_id: tenant,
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
    expect(reads.mock.calls).toEqual([["pdf_templates"]]);
    expect(reads.mock.contexts[0]).toMatchObject({
      headers: {
        Authorization: "Bearer fixture",
        "x-asym-tenant": tenant,
        "x-asym-assignment": assignment,
      },
    });
    expect(reads.mock.contexts[0]).toBe(sessionClients.mock.contexts[0]);
    expect(sessionClients).toHaveBeenCalledOnce();
    expect(database).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledExactlyOnceWith(
      `eq.${tenant}`,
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
      expect(database).not.toHaveBeenCalled();
      await expect(response.json()).resolves.toHaveProperty(
        "error",
        expect.any(String),
      );
    },
  );
});
