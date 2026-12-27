import {
  pdfRequests,
  templateId as TEMPLATE_ID,
  templateRow,
} from "./pdf-route-fixture";
import { tenant } from "./file-route-fixture";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import {
  DELETE_TEMPLATE,
  GET,
  GET_TEMPLATE,
  POST,
  PUT_TEMPLATE,
} from "../../../../packages/api/src/pdf-templates/index";

const { database, reads, commands } = pdfRequests();

function respondToRead(
  expected: Record<string, string>,
  rows: ReturnType<typeof templateRow>[],
) {
  database.mockImplementationOnce(async (req) => {
    const url = new URL(req.url);
    const columns = url.searchParams.get("select");

    if (
      req.method !== "GET" ||
      url.pathname !== "/rest/v1/pdf_templates" ||
      !columns
    ) {
      throw new Error("Unexpected template read");
    }

    expect(Object.fromEntries(url.searchParams)).toEqual({
      select: columns,
      ...expected,
    });

    return Response.json(rows);
  });
}

function respondToCommand(
  name: string,
  result: ReturnType<typeof templateRow> | null,
) {
  database.mockImplementationOnce(async (req) => {
    const url = new URL(req.url);

    if (
      req.method !== "POST" ||
      url.pathname !== `/rest/v1/rpc/${name}` ||
      url.search
    ) {
      throw new Error("Unexpected template command");
    }

    return Response.json(result);
  });
}

function request(
  path: string,
  init?: ConstructorParameters<typeof NextRequest>[1],
) {
  const headers = new Headers(init?.headers);
  headers.set("authorization", "Bearer fixture");
  headers.set("x-asym-role-class", "staff");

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
  it("lists active tenant PDF templates and preserves filters (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    const annual = templateRow({
      name: "Annual Statement",
      category: "annual_statement",
    });

    const filtered = {
      tenant_id: `eq.${tenant}`,
      category: "eq.annual_statement",
      status: "eq.draft",
      order: "id.asc",
      limit: "500",
    };

    respondToRead(filtered, [annual]);
    respondToRead({ ...filtered, id: `gt.${TEMPLATE_ID}` }, []);

    const response = await GET(
      request(
        "/api/pdf-templates?category=annual_statement&status=draft&includeArchived=true",
      ),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      templates: [annual],
    });
    expect(reads.mock.calls).toEqual([["pdf_templates"], ["pdf_templates"]]);
    expect(database).toHaveBeenCalledTimes(2);
    respondToRead(
      { tenant_id: `eq.${tenant}`, order: "id.asc", limit: "500" },
      [],
    );

    const archived = await GET(
      request("/api/pdf-templates?includeArchived=true"),
    );

    expect(archived.status).toBe(200);
    expect(database).toHaveBeenCalledTimes(3);
  });

  it("creates tenant-scoped document templates without provider calls (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    const created = templateRow({
      name: "Tax Receipt",
      category: "tax_receipt",
      html: "<p>{{full_name}}</p>",
      description: "Year-end donor receipt",
    });

    respondToCommand("create_pdf_template", created);

    const response = await POST(
      jsonRequest("/api/pdf-templates", {
        id: TEMPLATE_ID,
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
      template: created,
    });
    expect(database).toHaveBeenCalledOnce();

    const payload: unknown = expect.objectContaining({
      id: TEMPLATE_ID,
      name: "Tax Receipt",
      category: "tax_receipt",
      design: { body: { rows: [] } },
      html: "<p>{{full_name}}</p>",
      description: "Year-end donor receipt",
      page_size: "Letter",
      orientation: "portrait",
      status: "draft",
    });

    expect(commands).toHaveBeenCalledExactlyOnceWith("create_pdf_template", {
      p_tenant_id: tenant,
      p_payload: payload,
    });
  });

  it("accepts native missionary report templates while keeping DocRaptor server-only (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    const created = templateRow({
      name: "Missionary report",
      category: "missionary_report",
      engine: "asym_pdf_document_builder",
      native_schema_version: 1,
      migration_status: "manual_rebuild_required",
      design: { version: 1, content: { type: "doc", content: [] } },
      migration_report: { unsupportedFeatures: ["legacy custom HTML block"] },
    });

    respondToCommand("create_pdf_template", created);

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
      template: created,
    });
    expect(database).toHaveBeenCalledOnce();

    const payload: unknown = expect.objectContaining({
      name: "Missionary report",
      category: "missionary_report",
      engine: "asym_pdf_document_builder",
      html: null,
      migration_status: "manual_rebuild_required",
      native_schema_version: 1,
      design: { version: 1, content: { type: "doc", content: [] } },
      migration_report: { unsupportedFeatures: ["legacy custom HTML block"] },
    });

    expect(commands).toHaveBeenCalledExactlyOnceWith("create_pdf_template", {
      p_tenant_id: tenant,
      p_payload: payload,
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
    expect(reads).not.toHaveBeenCalled();
    expect(database).not.toHaveBeenCalled();
  });

  it("hides archived templates from direct reads", async () => {
    respondToRead({ tenant_id: `eq.${tenant}`, id: `eq.${TEMPLATE_ID}` }, [
      templateRow({ name: "Retired", status: "archived" }),
    ]);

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
    const updated = templateRow({
      name: "Updated receipt",
      status: "published",
    });

    respondToCommand("update_pdf_template", updated);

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
      template: updated,
    });
    expect(database).toHaveBeenCalledOnce();
    expect(commands).toHaveBeenCalledExactlyOnceWith("update_pdf_template", {
      p_tenant_id: tenant,
      p_template_id: TEMPLATE_ID,
      p_patch: { name: "Updated receipt", status: "published" },
    });
  });

  it("archives templates instead of hard-deleting operational history (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    respondToCommand("archive_pdf_template", null);

    const response = await DELETE_TEMPLATE(
      request(`/api/pdf-templates/${TEMPLATE_ID}`, { method: "DELETE" }),
      templateContext(),
    );

    expect(response.status).toBe(204);
    expect(database).toHaveBeenCalledOnce();
    expect(commands).toHaveBeenCalledExactlyOnceWith("archive_pdf_template", {
      p_tenant_id: tenant,
      p_template_id: TEMPLATE_ID,
    });
  });
});
