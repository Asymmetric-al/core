import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mailRpc } from "./mail-gateway-emulation";
import {
  DEFAULT_MERGE_TAG_REGISTRY,
  getMergeTagSamples,
} from "../../../../../packages/email/merge-tags";
import {
  POST,
  POST_STORED_TEMPLATE,
} from "../../../../../packages/api/src/email/template-test-send";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";

import {
  resendTestSendAnswerSchema,
  resendTestSendRefusalSchema,
} from "../../../../../packages/api/src/email/resend-answers";

const {
  getAuthContextMock,
  requireRoleMock,
  testSenderMock,
  decryptResendApiKeyMock,
  validateResendApiKeyMock,
  getFirstBlockingDeliverabilityWarningMock,
  toTestSendBlockingErrorCodeMock,
  sendEmailMock,
  getAdminClientMock,
  fromMock,
  insertMock,
  consentState,
  websiteHostState,
} = vi.hoisted(() => {
  // The real consent gate runs against this client (we intentionally do NOT
  // mock the consent module — path-based module mocks are unreliable in the
  // full suite because of workspace-symlink realpath mismatches). `donors` and
  // `email_suppressions` are chainable and driven by mutable `state`.
  const state: {
    donor: Record<string, unknown> | null;
    suppressions: { suppression_type: string }[];
  } = { donor: null, suppressions: [] };

  const hostState: { host: string | null } = { host: null };

  const insert = vi.fn().mockResolvedValue({ data: null, error: null });

  const makeQuery = (
    result: unknown,
    listed: unknown = result,
    narrowed: (filters: [string, unknown][]) => unknown = () => listed,
  ) => {
    const chain: Record<string, unknown> = {};
    const filters: [string, unknown][] = [];
    Object.assign(chain, {
      select: vi.fn(() => chain),
      eq: vi.fn((column: string, value: unknown) => {
        filters.push([column, value]);

        return chain;
      }),
      ilike: vi.fn(() => chain),
      in: vi.fn(() => chain),
      then: (
        resolve: (value: unknown) => unknown,
        reject?: (reason: unknown) => unknown,
      ) => Promise.resolve(narrowed(filters)).then(resolve, reject),
      limit: vi.fn(() => {
        const settled = Promise.resolve(result);
        const rows = Promise.resolve(narrowed(filters));

        return {
          maybeSingle: vi.fn(() => settled),
          then: rows.then.bind(rows),
          catch: rows.catch.bind(rows),
          finally: rows.finally.bind(rows),
        };
      }),
    });

    return chain;
  };

  const from = vi.fn((table: string) => {
    if (table === "email_send_logs") {
      return { insert };
    }

    if (table === "email_suppressions") {
      return makeQuery({ data: state.suppressions, error: null });
    }

    throw new Error(`Unexpected table: ${table}`);
  });

  return {
    getAuthContextMock: vi.fn(),
    requireRoleMock: vi.fn(),
    testSenderMock: vi.fn(),
    decryptResendApiKeyMock: vi.fn(),
    validateResendApiKeyMock: vi.fn(),
    getFirstBlockingDeliverabilityWarningMock: vi.fn(
      (
        warnings:
          | {
              severity?: "info" | "warning" | "error";
            }[]
          | undefined,
      ) => warnings?.find((warning) => warning.severity === "error"),
    ),
    toTestSendBlockingErrorCodeMock: vi.fn(
      (warning: { code: string }) => warning.code,
    ),
    sendEmailMock: vi.fn(),
    getAdminClientMock: vi.fn(),
    fromMock: from,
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

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  () => ({
    requestCarriesSupabaseSession: () => true,
    createRequestSessionClient: async () => ({
      rpc: async (name: string) =>
        name === "organization_website_host"
          ? {
              data: websiteHostState.host
                ? [{ host: websiteHostState.host }]
                : [],
              error: null,
            }
          : { data: null, error: { code: "42883", message: name } },
    }),
  }),
);

vi.mock("@asym/email", async () => {
  const actual = (await vi.importActual("@asym/email")) as Record<
    string,
    unknown
  >;

  return {
    ...actual,
    RESEND_ERROR_CODES: {
      UNAUTHORIZED: "unauthorized",
      FORBIDDEN: "forbidden",
      RATE_LIMITED: "rate_limited",
      CONFLICT: "conflict",
      INVALID_EMAIL: "invalid_email",
      VALIDATION_ERROR: "validation_error",
      INVALID_API_KEY: "invalid_api_key",
      DOMAIN_NOT_AUTHENTICATED: "domain_not_authenticated",
      DEFAULT_FROM_EMAIL_DOMAIN_NOT_VERIFIED:
        "default_from_email_domain_not_verified",
      SENDER_NOT_VERIFIED: "sender_not_verified",
      SERVER_ERROR: "server_error",
    },
    sendEmail: sendEmailMock,
    validateResendApiKey: validateResendApiKeyMock,
    getFirstBlockingDeliverabilityWarning:
      getFirstBlockingDeliverabilityWarningMock,
    toTestSendBlockingErrorCode: toTestSendBlockingErrorCodeMock,
  };
});

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: getAdminClientMock,
}));

vi.mock("../../../../../packages/api/src/email/crypto", () => ({
  decryptResendApiKey: decryptResendApiKeyMock,
}));

vi.mock("../../../../../packages/api/src/email/template-store", () => ({
  requireEmailTemplate: vi.fn(async () => ({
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
  })),
  listEmailTemplateVersions: vi.fn(async () => [
    { id: "version_3", version: 3 },
  ]),
}));

const RECIPIENT_KEY = "recipient@example.com";

function consentTables() {
  const row = (fields: Record<string, unknown>) => ({
    profile_id: null,
    party_id: null,
    email_normalized: RECIPIENT_KEY,
    ...fields,
  });

  return strictTableClient({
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
  let logs: Record<string, unknown>[];

  const rpc =
    vi.fn<
      (
        name: string,
        args: Record<string, unknown>,
      ) => ReturnType<typeof mailRpc>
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
    testSenderMock.mockResolvedValue({
      id: "saved-settings",
      is_connected: true,
      resend_api_key_encrypted: "encrypted",
      default_from_email: "from@example.com",
      default_from_name: "From Team",
      reply_to_email: "reply@example.com",
    });
    decryptResendApiKeyMock.mockReturnValue("re_stored_key");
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
    getAdminClientMock.mockReturnValue({
      client: {
        from: (table: string) =>
          table === "donors" ||
          table === "account_links" ||
          table === "tenant_email_settings"
            ? consentTables().from(table)
            : fromMock(table),
        rpc,
      },
      error: null,
    });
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
        metadata: expect.objectContaining({
          source: "email_studio_template_test_send",
          builder: "react_email",
          mergeTags: ["first_name"],
        }),
      }),
    ]);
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

    const liveSent = sendEmailMock.mock.calls[0]?.[1] as {
      html: string;
      text: string;
    };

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

    const offlineSent = sendEmailMock.mock.calls[0]?.[1] as {
      html: string;
      text: string;
    };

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

      const sent = sendEmailMock.mock.calls[0]?.[1] as {
        html: string;
        text: string;
      };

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

      const sent = sendEmailMock.mock.calls[0]?.[1] as {
        html: string;
        text: string;
      };

      expect(sent.html).toContain("<p>Hi Jordan</p>");
      expect(sent.html).toContain(`href="${expectedWebsite}"`);
      expect(sent.html).toContain(`href="${expectedDonate}"`);
      expect(sent.html).not.toContain("spoofed.example.com");
      expect(sent.text).not.toContain("spoofed.example.com");
    },
  );
});
