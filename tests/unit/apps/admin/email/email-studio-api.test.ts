import { assert, afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  fetchEmailTemplates,
  persistEmailTemplate,
  sendTemplateTestEmail,
} from "../../../../../apps/admin/app/(app)/email/email-studio-api";
import {
  RefusedWrite,
  UnknownOutcomeError,
} from "../../../../../apps/admin/features/mission-control/route-answer";

const exportResult = {
  builder: "react_email" as const,
  builderVersion: "1.5.3",
  design: { blocks: [] },
  html: "<p>Hi</p>",
  text: "Hi",
};

const UNREAD_TEMPLATES =
  "Email templates couldn’t be read. Reload the page to try again.";

const UNKNOWN_SAVE =
  "The template may have been saved, but its answer couldn’t be read. The saved templates are being read again: check them before you save again.";

const UNKNOWN_TEST_SEND =
  "The test email may have been sent, but its answer couldn’t be read. Check the inbox before you send another.";

type TemplateFields = {
  id?: string;
  name?: string;
  builder?: string;
  category?: string;
};

function templateRow(fields: TemplateFields = {}) {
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

function savedAnswer(fields: TemplateFields = {}) {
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
      Response.json(body, {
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
      UNKNOWN_SAVE,
    );
  });

  it("says the same of a template category this screen does not know", async () => {
    answering(savedAnswer({ category: "newsletter" }), 201);
    await expect(persistEmailTemplate(metadata, exportResult)).rejects.toThrow(
      UNKNOWN_SAVE,
    );
  });

  it("says a test email may have gone out when its answer cannot be read", async () => {
    answering({ success: "yes", messageId: 42 });
    await expect(
      sendTemplateTestEmail("qa@example.com", metadata, exportResult),
    ).rejects.toThrow(UNKNOWN_TEST_SEND);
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
    answering(savedAnswer({ id: "tmpl_7", name: "Welcome back" }), 201);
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
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json(savedAnswer({ id: "tmpl_1", name: "Welcome" })),
      );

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
    expect(fetchMock).toHaveBeenCalledOnce();
    const call = fetchMock.mock.calls[0];
    assert.isDefined(call);
    const [url, init] = call;
    assert.isDefined(init);
    expect(url).toBe("/api/email/templates");
    expect(init.method).toBe("POST");
    const body: unknown = JSON.parse(z.string().parse(init.body));
    expect(body).toHaveProperty("name", "Welcome");
    expect(body).toHaveProperty("builder", "react_email");
    expect(body).toHaveProperty("builderVersion", "1.5.3");
    expect(body).toHaveProperty("category", "campaign");
    expect(body).toHaveProperty("designJson", { blocks: [] });
    expect(body).toHaveProperty("htmlContent", "<p>Hi</p>");
    expect(body).toHaveProperty("textContent", "Hi");
    expect(body).toHaveProperty("defaultSubject", "Hello");
    expect(body).toHaveProperty("defaultPreheader", "Preview");
    expect(body).not.toHaveProperty("html");
    expect(body).toHaveProperty(
      "editorMetadata",
      expect.objectContaining({ source: "admin_email_studio" }),
    );
  });

  it("patches an existing template id with the same schema field names", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json(savedAnswer({ id: "tmpl_9", name: "Updated" })),
      );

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

    const call = fetchMock.mock.calls[0];
    assert.isDefined(call);
    const [url, init] = call;
    assert.isDefined(init);
    expect(url).toBe("/api/email/templates/tmpl_9");
    expect(init.method).toBe("PATCH");
    const body: unknown = JSON.parse(z.string().parse(init.body));
    expect(body).toHaveProperty("htmlContent", "<p>Hi</p>");
    expect(body).toHaveProperty("defaultSubject", null);
    expect(body).toHaveProperty("defaultPreheader", null);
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
    ).rejects.toThrow(UNKNOWN_SAVE);
  });
});

describe("sendTemplateTestEmail", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("posts html, builder, and optional preheader for a saved template", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        success: true,
        messageId: "msg_1",
        auditLogged: true,
      }),
    );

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
    const call = fetchMock.mock.calls[0];
    assert.isDefined(call);
    const [url, init] = call;
    assert.isDefined(init);
    expect(url).toBe("/api/email/templates/tmpl_1/test-send");
    const body: unknown = JSON.parse(z.string().parse(init.body));
    expect(body).toHaveProperty("toEmail", "qa@example.com");
    expect(body).toHaveProperty("subject", "Hello");
    expect(body).toHaveProperty("preheader", "Preview");
    expect(body).toHaveProperty("builder", "react_email");
    expect(body).toHaveProperty("builderVersion", "1.5.3");
    expect(body).toHaveProperty("designJson", { blocks: [] });
    expect(body).toHaveProperty("html", "<p>Hi</p>");
    expect(body).toHaveProperty("text", "Hi");
  });
});

describe("an email studio write whose outcome is unknown is never a failure and never a success (rule A)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const metadata = {
    id: null,
    name: "Welcome",
    subject: "Hello",
    preheader: "Preview",
  };

  function replying(reply: "throws" | "cut off" | [unknown, number]) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        if (reply === "throws") {
          throw new TypeError("Failed to fetch");
        }

        if (reply === "cut off") {
          return new Response('{"success":', {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }

        return Response.json(reply[0], {
          status: reply[1],
          headers: { "content-type": "application/json" },
        });
      }),
    );
  }

  it.each([
    ["an answer cut off", "cut off" as const],
    [
      "a 2xx that is not the save's receipt",
      [{ success: true, template: { id: "tmpl_1" } }, 201] as [unknown, number],
    ],
    [
      "a server failure",
      [{ error: "Internal error" }, 500] as [unknown, number],
    ],
    ["a request that threw after it was sent", "throws" as const],
  ])("says a save may have been made after %s", async (_, reply) => {
    replying(reply);

    const failure = await persistEmailTemplate(metadata, exportResult).catch(
      (error: unknown) => error,
    );

    assert.instanceOf(failure, UnknownOutcomeError);
    expect(failure.message).toBe(UNKNOWN_SAVE);
  });

  it("keeps a save the route refused a definite refusal, in the route's words", async () => {
    replying([{ error: "A template with this name already exists." }, 409]);

    const failure = await persistEmailTemplate(metadata, exportResult).catch(
      (error: unknown) => error,
    );

    assert.instanceOf(failure, RefusedWrite);
    expect(failure.message).toBe("A template with this name already exists.");
  });

  it.each([
    [
      "the provider's unanswered reply",
      [
        {
          success: false,
          error:
            "The mail provider did not answer. The test email may still arrive; if it does not, send another test.",
          code: "provider_unanswered",
          auditLogged: true,
        },
        502,
      ] as [unknown, number],
    ],
    [
      "a server failure that is not the route's refusal",
      [{ error: "Internal error" }, 500] as [unknown, number],
    ],
    ["an answer cut off", "cut off" as const],
    ["a request that threw after it was sent", "throws" as const],
  ])("says a test email may have been sent after %s", async (_, reply) => {
    replying(reply);

    const failure = await sendTemplateTestEmail(
      "qa@example.com",
      metadata,
      exportResult,
    ).catch((error: unknown) => error);

    assert.instanceOf(failure, UnknownOutcomeError);
    expect(failure.message).toBe(UNKNOWN_TEST_SEND);
  });

  it("keeps a test send the route refused before sending a definite refusal, in the route's words", async () => {
    replying([
      {
        success: false,
        error: "qa@example.com has unsubscribed and cannot be emailed.",
        code: "consent_unsubscribed",
        auditLogged: true,
      },
      422,
    ]);

    const failure = await sendTemplateTestEmail(
      "qa@example.com",
      metadata,
      exportResult,
    ).catch((error: unknown) => error);

    assert.instanceOf(failure, RefusedWrite);
    expect(failure.message).toBe(
      "qa@example.com has unsubscribed and cannot be emailed.",
    );
  });

  it("says the templates couldn't be read when the read threw, never the exception's words", async () => {
    replying("throws");
    await expect(fetchEmailTemplates()).rejects.toThrow(UNREAD_TEMPLATES);
  });
});
