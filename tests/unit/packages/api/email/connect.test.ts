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
  DELETE,
  GET,
  POST,
} from "../../../../../packages/api/src/email/connect";
import {
  FIXED_RESEND_VALIDATED_AT,
  verifiedResendValidationResult,
} from "./resend-validation-fixtures";

import {
  resendConnectAnswerSchema,
  resendConnectRefusalSchema,
  resendConnectionStateAnswerSchema,
  resendDisconnectAnswerSchema,
} from "../../../../../packages/api/src/email/resend-answers";

const {
  getAuthContextMock,
  requireRoleMock,
  validateResendApiKeyMock,
  encryptResendApiKeyMock,
  decryptResendApiKeyMock,
  readTenantEmailSettingsMock,
  upsertTenantEmailSettingsMock,
  recordVerifiedProviderFactsMock,
  disconnectTenantEmailSettingsMock,
  tenantEmailSettingsStorageUnavailableError,
  sessionClient,
} = vi.hoisted(() => ({
  sessionClient: { kind: "session" },
  getAuthContextMock: vi.fn(),
  requireRoleMock: vi.fn(),
  validateResendApiKeyMock: vi.fn(),
  encryptResendApiKeyMock: vi.fn(),
  decryptResendApiKeyMock: vi.fn(),
  readTenantEmailSettingsMock: vi.fn(),
  upsertTenantEmailSettingsMock: vi.fn(),
  recordVerifiedProviderFactsMock: vi.fn(),
  disconnectTenantEmailSettingsMock: vi.fn(),
  tenantEmailSettingsStorageUnavailableError: Object.assign(
    new Error("storage unavailable"),
    {
      name: "TenantEmailSettingsStorageUnavailableError",
      status: 503,
    },
  ),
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
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    createRequestSessionClient: async () => sessionClient,
  }),
);

vi.mock("@asym/email", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@asym/email")>();

  return {
    ...actual,
    validateResendApiKey: validateResendApiKeyMock,
  };
});

vi.mock("../../../../../packages/api/src/email/crypto", () => ({
  encryptResendApiKey: encryptResendApiKeyMock,
  decryptResendApiKey: decryptResendApiKeyMock,
}));

vi.mock("../../../../../packages/api/src/email/settings-store", () => ({
  readTenantEmailSettings: readTenantEmailSettingsMock,
  upsertTenantEmailSettings: upsertTenantEmailSettingsMock,
  disconnectTenantEmailSettings: disconnectTenantEmailSettingsMock,
  isTenantEmailSettingsStorageUnavailable: (error: unknown) =>
    error === tenantEmailSettingsStorageUnavailableError,
}));

vi.mock("../../../../../packages/api/src/email/sender-secrets", () => ({
  recordVerifiedProviderFacts: recordVerifiedProviderFactsMock,
}));

function createPostRequest(body: unknown): NextRequest {
  return new NextRequest("https://example.com/api/email/connect", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      authorization: "Bearer fixture",
    },
    body: JSON.stringify(body),
  });
}

function sessionRequest(method = "GET"): NextRequest {
  return new NextRequest("https://example.com/api/email/connect", {
    method,
    headers: { authorization: "Bearer fixture" },
  });
}

function verifiedDomain() {
  const { domainAuthentication } = verifiedResendValidationResult();
  assert.exists(domainAuthentication, "the verified result lists its domains");
  const [domain] = domainAuthentication;
  assert.exists(domain, "the verified result lists a domain");

  return domain;
}

describe("api/email/connect", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    getAuthContextMock.mockResolvedValue({
      tenantId: "tenant_1",
      userId: "user_1",
      role: "admin",
      assignment: { assignmentId: "assignment_1" },
    });
    requireRoleMock.mockReturnValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("persists validated Resend connection settings (D-18: AL-2677 WP4b Wave 3 fix W1: the session saves the connection and only the mail hub records the provider facts)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(FIXED_RESEND_VALIDATED_AT));

    validateResendApiKeyMock.mockResolvedValueOnce(
      verifiedResendValidationResult(),
    );
    encryptResendApiKeyMock.mockReturnValueOnce("encrypted-key");
    upsertTenantEmailSettingsMock.mockResolvedValueOnce({
      connection_verified_at: FIXED_RESEND_VALIDATED_AT,
    });
    recordVerifiedProviderFactsMock.mockResolvedValueOnce({});

    const response = await POST(
      createPostRequest({
        apiKey: "re_live_1234",
        defaultFromEmail: "from@example.com",
        defaultFromName: "From Team",
      }),
    );

    const body = resendConnectAnswerSchema.parse(await response.json());

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.sendReady).toBe(true);
    expect(body.validatedAt).toBe(FIXED_RESEND_VALIDATED_AT);
    const keyHint: unknown = expect.any(String);

    expect(upsertTenantEmailSettingsMock).toHaveBeenCalledWith({
      client: sessionClient,
      tenantId: "tenant_1",
      encryptedApiKey: "encrypted-key",
      apiKeyHint: keyHint,
      defaultFromEmail: "from@example.com",
      defaultFromName: "From Team",
      replyToEmail: undefined,
    });
    const validationTime: unknown = expect.any(String);

    const snapshot: unknown = expect.objectContaining({
      validatedAt: validationTime,
      domainAuthenticated: true,
      dkimVerified: true,
      spfVerified: true,
      deliverabilityScore: 100,
    });

    const verifiedFacts: unknown = expect.objectContaining({
      domainAuthenticated: true,
      dkimVerified: true,
      spfVerified: true,
      deliverabilityScore: 100,
      validationSnapshot: snapshot,
    });

    expect(recordVerifiedProviderFactsMock).toHaveBeenCalledWith({
      membershipId: "assignment_1",
      actorUserId: "user_1",
      connectionVerifiedAt: FIXED_RESEND_VALIDATED_AT,
      facts: verifiedFacts,
    });
  });

  it.each([
    [
      "the sender domain itself is listed as verified with the organization's key",
      "Team@Example.COM",
      verifiedResendValidationResult(),
      "example.com",
    ],
    [
      "the key cannot list domains",
      "team@example.com",
      verifiedResendValidationResult({
        senderIdentities: [],
        domainAuthentication: [],
        deliverabilityScore: 40,
        warnings: [
          {
            code: "RESTRICTED_API_KEY",
            severity: "warning",
            message: "This API key cannot list domains.",
          },
        ],
      }),
      null,
    ],
    [
      "only a parent of the sender domain is verified",
      "team@mail.example.com",
      verifiedResendValidationResult(),
      null,
    ],
    [
      "the sender domain is listed but not verified",
      "team@example.com",
      verifiedResendValidationResult({
        domainAuthentication: [
          {
            ...verifiedDomain(),
            valid: false,
          },
        ],
      }),
      null,
    ],
  ])(
    "AL-2681 P3b-2b fix 4: connecting stores the inbound proof only when %s (D-18: AL-2677 WP4b Wave 3 fix W1: the proof goes to the mail hub, not the session)",
    async (_case, defaultFromEmail, validation, proven) => {
      validateResendApiKeyMock.mockResolvedValueOnce(validation);
      encryptResendApiKeyMock.mockReturnValueOnce("encrypted-key");
      upsertTenantEmailSettingsMock.mockResolvedValueOnce({
        connection_verified_at: FIXED_RESEND_VALIDATED_AT,
      });
      recordVerifiedProviderFactsMock.mockResolvedValueOnce(null);

      const response = await POST(
        createPostRequest({
          apiKey: "re_live_1234",
          defaultFromEmail,
          defaultFromName: "From Team",
        }),
      );

      const anyProof: unknown = expect.anything();

      expect(upsertTenantEmailSettingsMock).toHaveBeenCalledExactlyOnceWith(
        expect.not.objectContaining({ inboundDomainProven: anyProof }),
      );

      const inboundFacts: unknown = expect.objectContaining({
        inboundDomainProven: proven,
      });

      expect(recordVerifiedProviderFactsMock).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          facts: inboundFacts,
        }),
      );
      expect(response.status).toBeLessThan(500);
    },
  );

  it("hydrates disconnected state when settings do not exist", async () => {
    readTenantEmailSettingsMock.mockResolvedValueOnce(null);

    const response = await GET(sessionRequest());
    const body = resendConnectionStateAnswerSchema.parse(await response.json());

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.connected).toBe(false);
    expect(body.sendReady).toBe(false);
  });

  it("hydrates disconnected persisted sender defaults when settings were previously configured", async () => {
    readTenantEmailSettingsMock.mockResolvedValueOnce({
      is_connected: false,
      resend_api_key_encrypted: null,
      resend_api_key_hint: null,
      default_from_email: "saved-from@example.com",
      default_from_name: "Saved Sender",
      reply_to_email: "reply@example.com",
      deliverability_score: null,
      validation_snapshot: null,
    });

    const response = await GET(sessionRequest());
    const body = resendConnectionStateAnswerSchema.parse(await response.json());

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.connected).toBe(false);
    expect(body.sendReady).toBe(false);
    expect(body.defaultFromEmail).toBe("saved-from@example.com");
    expect(body.defaultFromName).toBe("Saved Sender");
    expect(body.replyToEmail).toBe("reply@example.com");
    expect(validateResendApiKeyMock).not.toHaveBeenCalled();
  });

  it("hydrates persisted connected state from the stored validation snapshot without revalidating against Resend on GET", async () => {
    readTenantEmailSettingsMock.mockResolvedValueOnce({
      is_connected: true,
      resend_api_key_encrypted: "encrypted-key",
      resend_api_key_hint: "1234",
      default_from_email: "from@example.com",
      default_from_name: "From Team",
      reply_to_email: "reply@example.com",
      deliverability_score: 91,
      validation_snapshot: {
        senderIdentities: [
          {
            id: 1,
            nickname: "default",
            from_email: "from@example.com",
            from_name: "From Team",
            reply_to_email: "reply@example.com",
            verified: true,
          },
        ],
        domainAuthentication: [
          {
            id: 1,
            domain: "example.com",
            subdomain: null,
            valid: true,
            records: [
              {
                record: "SPF",
                type: "TXT",
                name: "send",
                value: '"v=spf1 include:amazonses.com ~all"',
                status: "verified",
              },
            ],
          },
        ],
        warnings: [],
        deliverabilityScore: 91,
        validatedAt: "2026-04-02T12:00:00.000Z",
        domainAuthenticated: true,
        dkimVerified: false,
        spfVerified: true,
      },
    });

    const response = await GET(sessionRequest());
    const body = resendConnectionStateAnswerSchema.parse(await response.json());

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.connected).toBe(true);
    expect(body.apiKeyHint).toBe("1234");
    expect(body.defaultFromEmail).toBe("from@example.com");
    expect(body.defaultFromName).toBe("From Team");
    expect(body.replyToEmail).toBe("reply@example.com");
    expect(body.deliverabilityScore).toBe(91);
    expect(body.validatedAt).toBe("2026-04-02T12:00:00.000Z");
    expect(body.sendReady).toBe(true);
    expect(body.senderIdentities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          from_email: "from@example.com",
        }),
      ]),
    );
    expect(body.domainAuthentication).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          domain: "example.com",
        }),
      ]),
    );
    expect(validateResendApiKeyMock).not.toHaveBeenCalled();
    expect(decryptResendApiKeyMock).not.toHaveBeenCalled();
  });

  it("marks legacy connected rows without a validation snapshot as requiring revalidation", async () => {
    readTenantEmailSettingsMock.mockResolvedValueOnce({
      is_connected: true,
      resend_api_key_encrypted: "encrypted-key",
      resend_api_key_hint: "1234",
      default_from_email: "from@example.com",
      default_from_name: "From Team",
      reply_to_email: "reply@example.com",
      deliverability_score: 91,
      validation_snapshot: null,
    });

    const response = await GET(sessionRequest());
    const body = resendConnectionStateAnswerSchema.parse(await response.json());

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.connected).toBe(true);
    expect(body.sendReady).toBe(false);
    expect(body.senderIdentities).toBeUndefined();
    expect(body.domainAuthentication).toBeUndefined();
    expect(body.deliverabilityScore).toBeUndefined();
    expect(body.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "RESEND_CONNECTION_REQUIRES_REVALIDATION",
        }),
      ]),
    );
    expect(validateResendApiKeyMock).not.toHaveBeenCalled();
  });

  it("disconnects tenant integration and clears persisted key (D-18: AL-2677 WP4b Wave 3: the caller's session client disconnects)", async () => {
    disconnectTenantEmailSettingsMock.mockResolvedValueOnce({});

    const response = await DELETE(sessionRequest("DELETE"));
    const body = resendDisconnectAnswerSchema.parse(await response.json());

    expect(response.status).toBe(200);
    expect(body.connected).toBe(false);
    expect(body.sendReady).toBe(false);
    expect(disconnectTenantEmailSettingsMock).toHaveBeenCalledWith(
      sessionClient,
      "tenant_1",
    );
  });

  it("returns disconnected session-only state when persistence storage is unavailable", async () => {
    readTenantEmailSettingsMock.mockRejectedValueOnce(
      tenantEmailSettingsStorageUnavailableError,
    );

    const response = await GET(sessionRequest());
    const body = resendConnectionStateAnswerSchema.parse(await response.json());

    expect(response.status).toBe(200);
    expect(body.connected).toBe(false);
    expect(body.persisted).toBe(false);
    expect(body.sendReady).toBe(false);
    expect(body.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "EMAIL_SETTINGS_STORAGE_UNAVAILABLE",
        }),
      ]),
    );
  });

  it("validates and returns a session-only connection when persistence storage is unavailable", async () => {
    validateResendApiKeyMock.mockResolvedValueOnce({
      valid: true,
      senderIdentities: [],
      domainAuthentication: [
        {
          id: 1,
          domain: "example.com",
          subdomain: null,
          valid: true,
        },
      ],
      deliverabilityScore: 88,
      warnings: [],
    });
    encryptResendApiKeyMock.mockReturnValueOnce("encrypted-key");
    upsertTenantEmailSettingsMock.mockRejectedValueOnce(
      tenantEmailSettingsStorageUnavailableError,
    );

    const response = await POST(
      createPostRequest({
        apiKey: "re_live_1234",
        defaultFromEmail: "from@example.com",
        defaultFromName: "From Team",
      }),
    );

    const body = resendConnectAnswerSchema.parse(await response.json());

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.persisted).toBe(false);
    expect(body.sendReady).toBe(true);
    expect(body.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "EMAIL_SETTINGS_STORAGE_UNAVAILABLE",
        }),
      ]),
    );
  });

  it("rejects a default sender on an unverified domain before persisting", async () => {
    validateResendApiKeyMock.mockResolvedValueOnce({
      valid: true,
      senderIdentities: [],
      domainAuthentication: [
        { id: 1, domain: "asymmetric.al", subdomain: null, valid: true },
      ],
      deliverabilityScore: 100,
      warnings: [
        {
          code: "DEFAULT_FROM_EMAIL_DOMAIN_NOT_VERIFIED",
          severity: "error",
          message:
            "conrad@globalfellowship.org does not use one of your exact verified Resend domains.",
        },
      ],
    });

    const response = await POST(
      createPostRequest({
        apiKey: "re_live_1234",
        defaultFromEmail: "conrad@globalfellowship.org",
        defaultFromName: "From Team",
      }),
    );

    const body = resendConnectRefusalSchema.parse(await response.json());

    expect(response.status).toBe(422);
    expect(body.success).toBe(false);
    expect(body.error).toContain("exact verified Resend domains");
    expect(upsertTenantEmailSettingsMock).not.toHaveBeenCalled();
  });
});
