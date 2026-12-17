import { encryptResendApiKey } from "../../../../../packages/api/src/email/crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { mailRpc } from "./mail-gateway-emulation";
import {
  DEFAULT_MERGE_TAG_REGISTRY,
  getMergeTagSamples,
} from "../../../../../packages/email/merge-tags";
import {
  POST,
  POST_STORED_TEMPLATE,
} from "../../../../../packages/api/src/email/template-test-send";
import { strictReadFetch } from "../admin/organization-funds-fixture";

import {
  resendTestSendAnswerSchema,
  resendTestSendRefusalSchema,
} from "../../../../../packages/api/src/email/resend-answers";

import type { Json } from "@asym/database/types";
import type { MailWorld } from "./mail-gateway-emulation";

type ConsentState = {
  donor: { do_not_email: boolean; do_not_contact: boolean } | null;
  suppressions: { suppression_type: string }[];
};

type WebsiteHostState = { host: string | null };

type TableRow = Record<string, string | boolean | null>;

const sentContent = z.object({ html: z.string(), text: z.string() });

const {
  getAuthContextMock,
  requireRoleMock,
  testSenderMock,
  validateResendApiKeyMock,
  sendEmailMock,
  insertMock,
  consentState,
  websiteHostState,
} = vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-mail");
  const state: ConsentState = { donor: null, suppressions: [] };

  const hostState: WebsiteHostState = { host: null };

  const insert = vi.fn().mockResolvedValue({ data: null, error: null });

  return {
    getAuthContextMock: vi.fn(),
    requireRoleMock: vi.fn(),
    testSenderMock: vi.fn(),
    validateResendApiKeyMock: vi.fn(),
    sendEmailMock: vi.fn(),
    insertMock: insert,
    consentState: state,
    websiteHostState: hostState,
  };
});

vi.mock("@asym/auth/context", () => ({
  getAuthContext: getAuthContextMock,
  requireRole: requireRoleMock,
  // AL-2675: the gates that replaced requireRole, stubbed alike.
  requireCapability: requireRoleMock,
  requireTenantAdministrator: requireRoleMock,
  requireRoleClass: requireRoleMock,
  requireAuth: () => undefined,
  requestScopeOf: (ctx: { tenantId?: string }) =>
    ctx.tenantId
      ? { tenantId: ctx.tenantId, assignmentId: "assignment_1" }
      : null,
}));

const transport = vi.fn<typeof fetch>();

const template = {
  id: "template_1",
  version: 3,
  builder: "react_email",
  builder_version: "1.3.8",
  design_json: {},
  html_content: "<p>Hello</p>",
  text_content: "Hello",
  default_subject: "Hello",
  default_preheader: null,
  category: "transactional",
  tenant_id: "tenant_1",
  name: "Hello",
  description: null,
  html_exported_at: null,
  text_exported_at: null,
  editor_metadata: {},
  legacy_unlayer_project_id: null,
  is_active: true,
  is_system: false,
  created_at: "2026-07-01T00:00:00Z",
  updated_at: "2026-07-01T00:00:00Z",
  created_by: null,
};

const templateVersion = {
  id: "version_3",
  version: 3,
  template_id: template.id,
  tenant_id: template.tenant_id,
  builder: template.builder,
  builder_version: template.builder_version,
  design_json: {},
  html_content: template.html_content,
  text_content: template.text_content,
  subject: template.default_subject,
  preheader: null,
  editor_metadata: {},
  created_at: template.created_at,
  created_by: null,
};

vi.mock("@asym/email", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@asym/email")>();

  return {
    ...actual,
    sendEmail: sendEmailMock,
    validateResendApiKey: validateResendApiKeyMock,
  };
});

const RECIPIENT_KEY = "recipient@example.com";

function consentTables() {
  const row = (fields: TableRow) => ({
    profile_id: null,
    party_id: null,
    email_normalized: RECIPIENT_KEY,
    ...fields,
  });

  return strictReadFetch({
    tenant_email_settings: [
      { id: "saved-settings", tenant_id: "tenant_1" },
      { id: "other-settings", tenant_id: "tenant_2" },
    ],
    donors: [
      row({
        id: "donor_elsewhere",
        tenant_id: "tenant_2",
        do_not_email: true,
        do_not_contact: true,
      }),
      ...(consentState.donor
        ? [row({ id: "donor_1", tenant_id: "tenant_1", ...consentState.donor })]
        : []),
    ],
    account_links: [],
  });
}

function createRequest(body: unknown): NextRequest {
  return new NextRequest("https://example.com/api/email/templates/test-send", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer fixture",
    },
    body: JSON.stringify(body),
  });
}

describe("api/email/templates/test-send", () => {
  let logs: MailWorld["logs"];

  const rpc =
    vi.fn<
      (name: string, args: Record<string, Json>) => ReturnType<typeof mailRpc>
    >();

  beforeEach(() => {
    vi.clearAllMocks();
    // Default: recipient is not a donor and not suppressed -> gate allows.
    consentState.donor = null;
    consentState.suppressions = [];
    websiteHostState.host = null;
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(
      "00000000-0000-4000-8000-000000001234",
    );
    getAuthContextMock.mockResolvedValue({
      tenantId: "tenant_1",
      profileId: "profile_1",
      userId: "user_1",
      role: "admin",
      assignment: { assignmentId: "assignment_1" },
    });
    requireRoleMock.mockReturnValue(undefined);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-mail");
    vi.stubEnv("RESEND_ENCRYPTION_KEY", "fixture-template-encryption");
    transport.mockImplementation(async (input, init) => {
      const call = new Request(input, init);
      const url = new URL(call.url);
      const { pathname, searchParams } = url;

      if (
        url.origin === "http://127.0.0.1:54321" &&
        call.headers.get("authorization") === "Bearer fixture-mail"
      ) {
        if (
          call.method === "GET" &&
          pathname === "/rest/v1/email_suppressions" &&
          searchParams.get("tenant_id") === "eq.tenant_1" &&
          searchParams.has("email")
        ) {
          return Response.json(consentState.suppressions);
        }

        if (
          call.method === "GET" &&
          [
            "/rest/v1/donors",
            "/rest/v1/account_links",
            "/rest/v1/tenant_email_settings",
          ].includes(pathname)
        ) {
          return await consentTables()(input, init);
        }

        if (call.method === "POST" && pathname === "/rest/v1/email_send_logs") {
          await insertMock(await call.json());

          return new Response(null, { status: 201 });
        }

        if (
          call.method === "POST" &&
          pathname.startsWith("/rest/v1/rpc/") &&
          !url.search
        ) {
          const args = z.record(z.string(), z.json()).parse(await call.json());

          const result = await rpc(
            pathname.slice("/rest/v1/rpc/".length),
            args,
          );

          if (
            !result ||
            (result.error?.code === "42883" &&
              pathname !== "/rest/v1/rpc/record_mail_suppression_audit")
          ) {
            throw new Error(`Unexpected mail RPC ${url}`);
          }

          return Response.json(result.error ?? result.data, {
            status: result.error === null ? 200 : 400,
          });
        }

        throw new Error(`Unexpected mail operation ${url}`);
      }

      if (
        url.origin !== "http://127.0.0.1:54321" ||
        call.headers.get("authorization") !== "Bearer fixture" ||
        call.headers.get("x-asym-tenant") !== "tenant_1" ||
        call.headers.get("x-asym-assignment") !== "assignment_1"
      ) {
        throw new Error(`Unexpected template client ${url}`);
      }

      if (
        call.method === "POST" &&
        pathname === "/rest/v1/rpc/organization_website_host" &&
        !url.search
      ) {
        return Response.json(
          websiteHostState.host ? [{ host: websiteHostState.host }] : [],
        );
      }

      if (
        call.method === "GET" &&
        searchParams.get("tenant_id") === "eq.tenant_1"
      ) {
        if (
          pathname === "/rest/v1/email_templates" &&
          searchParams.get("id") === "eq.template_1"
        ) {
          return Response.json([template]);
        }

        if (
          pathname === "/rest/v1/email_template_versions" &&
          searchParams.get("template_id") === "eq.template_1"
        ) {
          return Response.json([templateVersion]);
        }
      }

      throw new Error(`Unexpected template request ${call.method} ${url}`);
    });
    vi.stubGlobal("fetch", transport);
    testSenderMock.mockResolvedValue({
      id: "saved-settings",
      is_connected: true,
      resend_api_key_encrypted: encryptResendApiKey("re_stored_key"),
      default_from_email: "from@example.com",
      default_from_name: "From Team",
      reply_to_email: "reply@example.com",
    });

    validateResendApiKeyMock.mockResolvedValue({
      valid: true,
      warnings: [],
    });
    sendEmailMock.mockResolvedValue({
      success: true,
      messageId: "msg_1",
      correlationId: "corr_1",
    });
    logs = [];
    const world = { logs, gift: () => undefined };
    rpc.mockImplementation(async (name, args) =>
      name === "mail_read_test_sender"
        ? { data: await testSenderMock(args), error: null }
        : ((await mailRpc(world, name, args)) ?? {
            data: null,
            error: { code: "42883", message: name },
          }),
    );
  });

  it("sends the current edited template content through Resend (D-18: AL-2677 WP4b Wave 3: the mail hub reads the sender through mail_read_test_sender)", async () => {
    const response = await POST(
      createRequest({
        toEmail: "recipient@example.com",
        subject: "Hello {{first_name}}",
        builder: "react_email",
        builderVersion: "1.3.8",
        designJson: { type: "doc", content: [] },
        html: "<p>Hello {{first_name}}</p>",
        text: "Hello {{first_name}}",
        sampleMergeTags: { first_name: "Jordan" },
      }),
    );

    const body = resendTestSendAnswerSchema.parse(await response.json());

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(rpc).toHaveBeenCalledWith("mail_read_test_sender", {
      p_membership_id: "assignment_1",
      p_actor_user_id: "user_1",
    });
    expect(rpc).toHaveBeenCalledWith("mail_prepare_test_request", {
      p_expected_tenant_id: "tenant_1",
      p_membership_id: "admin-membership",
      p_settings_id: "saved-settings",
      p_request_id: "00000000-0000-4000-8000-000000001234",
    });
    expect(sendEmailMock).toHaveBeenCalledWith(
      "re_stored_key",
      expect.objectContaining({
        subject: "Hello {{first_name}}",
        html: "<p>Hello Jordan</p>",
        text: "Hello Jordan",
        idempotencyKey:
          "template-test-send/tenant_1/draft/00000000-0000-4000-8000-000000001234",
      }),
    );
    expect(insertMock).not.toHaveBeenCalled();
    expect(logs).toEqual([
      expect.objectContaining({
        tenant_id: "tenant_1",
        purpose: "test_send",
        source_kind: "test_request",
        recipient_kind: "typed",
        recipient_id: "profile_1",
        status: "sent",
      }),
    ]);
    expect(logs[0]?.metadata).toEqual(
      expect.objectContaining({
        source: "email_studio_template_test_send",
        builder: "react_email",
        mergeTags: ["first_name"],
      }),
    );
    expect(JSON.stringify(logs)).not.toContain("recipient@example.com");
  });

  it("takes the transactional rule for a campaign test: an address that opted out of marketing email still gets it", async () => {
    consentState.donor = { do_not_email: true, do_not_contact: false };

    const response = await POST(
      createRequest({
        toEmail: "recipient@example.com",
        subject: "Hello",
        html: '<p>Hello</p><a href="{{unsubscribe_link}}">Unsubscribe</a>',
        text: "Hello. Unsubscribe: {{unsubscribe_link}}",
        messageType: "marketing",
      }),
    );

    expect(response.status).toBe(200);
    expect(sendEmailMock).toHaveBeenCalledOnce();
  });

  it("refuses an address whose donor asked for no contact, and says why", async () => {
    consentState.donor = { do_not_email: false, do_not_contact: true };

    const response = await POST(
      createRequest({
        toEmail: "recipient@example.com",
        subject: "Hello",
        html: "<p>Hello</p>",
        text: "Hello",
      }),
    );

    const body = resendTestSendRefusalSchema.parse(await response.json());

    expect(response.status).toBe(422);
    expect(body.code).toBe("consent_do_not_contact");
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(logs).toEqual([
      expect.objectContaining({
        purpose: "test_send",
        status: "suppressed",
        error_code: "do_not_contact",
      }),
    ]);
  });

  it("a check that fails inside the send answers through the route's error mapping, for a draft and for a stored template", async () => {
    validateResendApiKeyMock.mockRejectedValue(new Error("provider down"));

    const draft = await POST(
      createRequest({
        toEmail: "recipient@example.com",
        subject: "Hello",
        html: "<p>Hello</p>",
        text: "Hello",
      }),
    );

    const stored = await POST_STORED_TEMPLATE(
      createRequest({ toEmail: "recipient@example.com" }),
      { params: Promise.resolve({ templateId: "template_1" }) },
    );

    for (const response of [draft, stored]) {
      expect(response.status).toBe(500);
      const body: unknown = await response.json();
      expect(body).toMatchObject({ error: "Internal error" });
      expect(body).not.toHaveProperty("success");
    }

    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("refuses to test-send to a suppressed address without calling Resend", async () => {
    // A hard bounce blocks even a transactional test send.
    consentState.suppressions = [{ suppression_type: "bounce" }];

    const response = await POST(
      createRequest({
        toEmail: "bounced@example.com",
        subject: "Hello",
        html: "<p>Hello</p>",
        text: "Hello",
      }),
    );

    const body = resendTestSendRefusalSchema.parse(await response.json());

    expect(response.status).toBe(422);
    expect(body.success).toBe(false);
    expect(body.code).toBe("consent_suppressed");
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(insertMock).not.toHaveBeenCalled();
    expect(logs).toEqual([
      expect.objectContaining({ purpose: "test_send", status: "suppressed" }),
    ]);
  });

  it("replaces sample site and donate URLs with the live organization website host", async () => {
    const samples = getMergeTagSamples();
    expect(samples.org_website).toBe("https://example.org");
    expect(samples.donate_link).toBe(
      "https://example.org/#support-our-ministry",
    );

    websiteHostState.host = "harbor.example.org";

    const liveResponse = await POST(
      createRequest({
        toEmail: "recipient@example.com",
        subject: "Site links",
        html: '<a href="{{org_website}}">Home</a><a href="{{donate_link}}">Give</a>',
        text: "Site: {{org_website}} Give: {{donate_link}}",
      }),
    );

    expect(liveResponse.status).toBe(200);

    const liveSent = sentContent.parse(sendEmailMock.mock.calls[0]?.[1]);

    expect(liveSent.html).toContain('href="https://harbor.example.org"');
    expect(liveSent.html).toContain(
      'href="https://harbor.example.org/#support-our-ministry"',
    );
    expect(liveSent.text).toContain("https://harbor.example.org");
    expect(liveSent.text).toContain(
      "https://harbor.example.org/#support-our-ministry",
    );
  });

  it("never emits givehope.org or /donate when no live Site is admitted", async () => {
    websiteHostState.host = null;

    const offlineResponse = await POST(
      createRequest({
        toEmail: "recipient@example.com",
        subject: "Site links",
        html: '<p>{{org_website}}</p><a href="{{donate_link}}">Give</a>',
        text: "Site: {{org_website}} Give: {{donate_link}}",
      }),
    );

    expect(offlineResponse.status).toBe(200);

    const offlineSent = sentContent.parse(sendEmailMock.mock.calls[0]?.[1]);

    expect(offlineSent.html).not.toContain("givehope.org");
    expect(offlineSent.html).not.toContain("/donate");
    expect(offlineSent.text).not.toContain("givehope.org");
    expect(offlineSent.text).not.toContain("/donate");
  });

  it("keeps givehope.org out of every default merge-tag sample", () => {
    for (const category of Object.values(DEFAULT_MERGE_TAG_REGISTRY)) {
      for (const tag of category.tags) {
        expect
          .soft(tag.sample, `sample for ${tag.key}`)
          .not.toContain("givehope.org");
      }
    }
  });

  it.each([
    ["harbor.example.org", "marketing"],
    ["harbor.example.org", "transactional"],
    [null, "marketing"],
    [null, "transactional"],
  ] as const)(
    "emits zero givehope.org URLs in %s %s test sends",
    async (host, messageType) => {
      websiteHostState.host = host;

      const response = await POST(
        createRequest({
          toEmail: "recipient@example.com",
          subject: "All tags",
          messageType,
          html: '<p>{{org_email}}</p><a href="{{org_website}}">Site</a><a href="{{donate_link}}">Give</a><a href="{{unsubscribe_link}}">Unsub</a><a href="{{view_in_browser}}">View</a><a href="{{profile_link}}">Profile</a><a href="{{preferences_link}}">Prefs</a>',
          text: "{{org_email}} {{org_website}} {{donate_link}} {{unsubscribe_link}} {{view_in_browser}} {{profile_link}} {{preferences_link}}",
        }),
      );

      expect(response.status).toBe(200);

      const sent = sentContent.parse(sendEmailMock.mock.calls[0]?.[1]);

      expect(sent.html).not.toContain("givehope.org");
      expect(sent.text).not.toContain("givehope.org");
    },
  );

  it.each([
    [
      "harbor.example.org",
      "https://harbor.example.org",
      "https://harbor.example.org/#support-our-ministry",
    ],
    [null, "https://example.org", "https://example.org/#support-our-ministry"],
  ] as const)(
    "keeps organization-controlled org_website and donate_link authoritative over caller sampleMergeTags for %s while preserving other caller overrides",
    async (host, expectedWebsite, expectedDonate) => {
      websiteHostState.host = host;

      const response = await POST(
        createRequest({
          toEmail: "recipient@example.com",
          subject: "Hello",
          html: '<p>Hi {{first_name}}</p><a href="{{org_website}}">Home</a><a href="{{donate_link}}">Give</a>',
          text: "Hi {{first_name}} {{org_website}} {{donate_link}}",
          sampleMergeTags: {
            first_name: "Jordan",
            org_website: "https://spoofed.example.com",
            donate_link: "https://spoofed.example.com/donate",
          },
        }),
      );

      expect(response.status).toBe(200);

      const sent = sentContent.parse(sendEmailMock.mock.calls[0]?.[1]);

      expect(sent.html).toContain("<p>Hi Jordan</p>");
      expect(sent.html).toContain(`href="${expectedWebsite}"`);
      expect(sent.html).toContain(`href="${expectedDonate}"`);
      expect(sent.html).not.toContain("spoofed.example.com");
      expect(sent.text).not.toContain("spoofed.example.com");
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      if (result.value instanceof Error) {
        throw result.value;
      }

      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});
