import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fetchEmailTemplates,
  persistEmailTemplate,
  sendTemplateTestEmail,
} from "../../../../../apps/admin/app/(app)/email/email-studio-api";

const exportResult = {
  builder: "react_email" as const,
  builderVersion: "1.5.3",
  design: { blocks: [] },
  html: "<p>Hi</p>",
  text: "Hi",
};

const UNREAD_TEMPLATES =
  "Email templates couldn’t be read. Reload the page to try again.";
const UNREAD_SAVE =
  "The template may have been saved, but its answer couldn’t be read. Check the saved templates before you save again.";
const UNREAD_TEST_SEND =
  "The test email may have been sent, but its answer couldn’t be read. Check the inbox before you send another.";

function templateRow(fields: Record<string, unknown> = {}) {
  return {
    id: "tmpl_1",
    tenant_id: "00000000-0000-0000-0000-000000000001",
    name: "Welcome",
    description: null,
    category: "campaign",
    builder: "react_email",
    builder_version: "1.5.3",
    design_json: { blocks: [] },
    html_content: "<p>Hi</p>",
    html_exported_at: "2026-12-06T00:00:00.000Z",
    text_content: "Hi",
    text_exported_at: "2026-12-06T00:00:00.000Z",
    editor_metadata: { source: "admin_email_studio" },
    legacy_unlayer_project_id: null,
    default_subject: "Hello",
    default_preheader: "Preview",
    is_active: true,
    is_system: false,
    version: 1,
    created_at: "2026-12-06T00:00:00.000Z",
    updated_at: "2026-12-06T00:00:00.000Z",
    created_by: null,
    ...fields,
  };
}

function saved(fields: Record<string, unknown> = {}) {
  const template = templateRow(fields);
  return {
    success: true,
    template,
    version: {
      id: "version_1",
      template_id: template.id,
      tenant_id: template.tenant_id,
      version: template.version,
      builder: template.builder,
      builder_version: template.builder_version,
      design_json: template.design_json,
      html_content: template.html_content,
      text_content: template.text_content,
      subject: template.default_subject,
      preheader: template.default_preheader,
      editor_metadata: template.editor_metadata,
      created_at: template.created_at,
      created_by: null,
    },
  };
}

function answering(body: unknown, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
    ),
  );
}

describe("fetchEmailTemplates", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("treats a 200 with success false as an answer it cannot read, which the route never sends", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ success: false, error: "Tenant email is down" }),
      }),
    );

    await expect(fetchEmailTemplates()).rejects.toThrow(UNREAD_TEMPLATES);
  });
});

describe("The email studio reads each answer through its route's schema (review of pull request 2993, the same class)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const metadata = {
    id: null,
    name: "Welcome",
    subject: "Hello",
    preheader: "Preview",
  };

  it("says a template list of the wrong shape couldn't be read", async () => {
    answering({ success: true, templates: "x" });
    await expect(fetchEmailTemplates()).rejects.toThrow(UNREAD_TEMPLATES);
  });

  it("says the same of a builder this screen does not know", async () => {
    answering({ success: true, templates: [templateRow({ builder: "mjml" })] });
    await expect(fetchEmailTemplates()).rejects.toThrow(UNREAD_TEMPLATES);
  });

  it("says a save may have been made when its answer cannot be read", async () => {
    answering({ success: true, template: "tmpl_1" }, 201);
    await expect(persistEmailTemplate(metadata, exportResult)).rejects.toThrow(
      UNREAD_SAVE,
    );
  });

  it("says the same of a template category this screen does not know", async () => {
    answering(saved({ category: "newsletter" }), 201);
    await expect(persistEmailTemplate(metadata, exportResult)).rejects.toThrow(
      UNREAD_SAVE,
    );
  });

  it("says a test email may have gone out when its answer cannot be read", async () => {
    answering({ success: "yes", messageId: 42 });
    await expect(
      sendTemplateTestEmail("qa@example.com", metadata, exportResult),
    ).rejects.toThrow(UNREAD_TEST_SEND);
  });

  it.each([
    ["a refusal that is not text", { error: { message: "not text" } }],
    ["a blank refusal", { error: "   " }],
  ])("shows its own words for %s", async (_case, refusal) => {
    answering(refusal, 400);
    await expect(fetchEmailTemplates()).rejects.toThrow(
      "Failed to load templates",
    );
    answering(refusal, 400);
    await expect(persistEmailTemplate(metadata, exportResult)).rejects.toThrow(
      "Failed to save template",
    );
    answering(refusal, 400);
    await expect(
      sendTemplateTestEmail("qa@example.com", metadata, exportResult),
    ).rejects.toThrow("Failed to send test email");
  });

  it("reads a whole saved template", async () => {
    answering(saved({ id: "tmpl_7", name: "Welcome back" }), 201);
    await expect(persistEmailTemplate(metadata, exportResult)).resolves.toEqual(
      { id: "tmpl_7", name: "Welcome back" },
    );
  });
});

describe("persistEmailTemplate", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("posts schema field names, trimmed name, and React Email design JSON", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        template: {
          id: "tmpl_1",
          name: "Welcome",
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const saved = await persistEmailTemplate(
      {
        id: null,
        name: "  Welcome  ",
        subject: "Hello",
        preheader: "Preview",
      },
      exportResult,
    );

    expect(saved).toEqual({ id: "tmpl_1", name: "Welcome" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/email/templates");
    expect(init.method).toBe("POST");
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.name).toBe("Welcome");
    expect(body.builder).toBe("react_email");
    expect(body.builderVersion).toBe("1.5.3");
    expect(body.category).toBe("campaign");
    expect(body.designJson).toEqual({ blocks: [] });
    expect(body.htmlContent).toBe("<p>Hi</p>");
    expect(body.textContent).toBe("Hi");
    expect(body.defaultSubject).toBe("Hello");
    expect(body.defaultPreheader).toBe("Preview");
    expect(body).not.toHaveProperty("html");
    expect(body.editorMetadata).toEqual(
      expect.objectContaining({ source: "admin_email_studio" }),
    );
  });

  it("patches an existing template id with the same schema field names", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        template: { id: "tmpl_9", name: "Updated" },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await persistEmailTemplate(
      {
        id: "tmpl_9",
        name: "Updated",
        subject: "",
        preheader: "",
      },
      exportResult,
    );

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/email/templates/tmpl_9");
    expect(init.method).toBe("PATCH");
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.htmlContent).toBe("<p>Hi</p>");
    expect(body.defaultSubject).toBeNull();
    expect(body.defaultPreheader).toBeNull();
  });

  it("says the save may have been made when its answer has no template id", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ success: true, template: { name: "Welcome" } }),
      }),
    );

    await expect(
      persistEmailTemplate(
        {
          id: null,
          name: "Welcome",
          subject: "Hello",
          preheader: "Preview",
        },
        exportResult,
      ),
    ).rejects.toThrow(UNREAD_SAVE);
  });
});

describe("sendTemplateTestEmail", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("posts html, builder, and optional preheader for a saved template", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, messageId: "msg_1" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await sendTemplateTestEmail(
      "qa@example.com",
      {
        id: "tmpl_1",
        name: "Welcome",
        subject: "Hello",
        preheader: "Preview",
      },
      exportResult,
    );

    expect(result.messageId).toBe("msg_1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/email/templates/tmpl_1/test-send");
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.toEmail).toBe("qa@example.com");
    expect(body.subject).toBe("Hello");
    expect(body.preheader).toBe("Preview");
    expect(body.builder).toBe("react_email");
    expect(body.builderVersion).toBe("1.5.3");
    expect(body.designJson).toEqual({ blocks: [] });
    expect(body.html).toBe("<p>Hi</p>");
    expect(body.text).toBe("Hi");
  });
});
