import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import {
  DELETE,
  GET,
  createConnectHandler,
  POST as defaultPost,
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

import { callerHeaders } from "../admin/organization-funds-fixture";
import { mailCaller, mailRequests, sessionRequests } from "./mail-requests";
import { decryptResendApiKey } from "../../../../../packages/api/src/email/crypto";
import { z } from "zod";
import type { validateResendApiKey } from "@asym/email";
import type { JsonObject } from "@asym/database/types";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "connection-fixture");
});

const transport = mailRequests();
const validateResendApiKeyMock = vi.fn<typeof validateResendApiKey>();
const POST = createConnectHandler(validateResendApiKeyMock);

const readTenantEmailSettingsMock = vi.fn<() => Promise<JsonObject | null>>(
  async () => {
    throw new Error("Unexpected settings read");
  },
);

const upsertTenantEmailSettingsMock = vi.fn<
  (args: JsonObject) => Promise<JsonObject>
>(async () => {
  throw new Error("Unexpected settings write");
});

const recordVerifiedProviderFactsMock = vi.fn<
  (args: JsonObject) => Promise<JsonObject | null>
>(async () => {
  throw new Error("Unexpected provider facts");
});

const disconnectTenantEmailSettingsMock = vi.fn<
  (args: JsonObject) => Promise<JsonObject>
>(async () => {
  throw new Error("Unexpected disconnect");
});

const selectedColumns = vi.fn<(columns: string) => void>();

const tenantEmailSettingsStorageUnavailableError = new Error(
  "tenant_email_settings unavailable",
);

const rpcBody = z.record(z.string(), z.json());

function settings(overrides: JsonObject) {
  return {
    id: "settings",
    tenant_id: mailCaller.tenantId,
    is_connected: true,
    connection_verified_at: FIXED_RESEND_VALIDATED_AT,
    last_error: null,
    inbound_domain_proven: null,
    inbound_domain_proven_at: null,
    default_from_email: "from@example.com",
    default_from_name: "From Team",
    reply_to_email: null,
    resend_api_key_hint: "1234",
    domain_authenticated: true,
    dkim_verified: true,
    spf_verified: true,
    deliverability_score: 100,
    webhook_url: null,
    validation_snapshot: null,
    updated_at: FIXED_RESEND_VALIDATED_AT,
    ...overrides,
  };
}

const session = sessionRequests(async (url, request) => {
  try {
    if (
      request.method === "GET" &&
      url.pathname === "/rest/v1/tenant_email_settings"
    ) {
      const columns = z.string().parse(url.searchParams.get("select"));
      selectedColumns(columns);

      if (
        columns.includes("resend_api_key_encrypted") ||
        columns.includes("*") ||
        url.searchParams.size !== 1
      ) {
        throw new Error("Unexpected settings projection");
      }

      const row = await readTenantEmailSettingsMock();

      return Response.json(row ? [settings(row)] : []);
    }

    if (request.method === "POST" && !url.search) {
      const args = rpcBody.parse(await request.json());

      if (url.pathname === "/rest/v1/rpc/upsert_tenant_email_settings") {
        const saved = await upsertTenantEmailSettingsMock(args);

        return Response.json(settings(saved));
      }

      if (url.pathname === "/rest/v1/rpc/disconnect_tenant_email_settings") {
        const saved = await disconnectTenantEmailSettingsMock(args);

        return Response.json(settings({ ...saved, is_connected: false }));
      }
    }

    throw new Error("Unexpected settings request");
  } catch (error) {
    if (error !== tenantEmailSettingsStorageUnavailableError) {
      throw error;
    }

    return Response.json(
      { code: "42P01", message: "tenant_email_settings does not exist" },
      { status: 400 },
    );
  }
});

function settingsRequests() {
  return transport.mock.calls.map(
    ([input]) => new URL(input instanceof Request ? input.url : input).pathname,
  );
}

const readOnlySettingsRequests = [
  "/auth/v1/user",
  "/rest/v1/profiles",
  "/rest/v1/rpc/current_user_assignments",
  "/rest/v1/tenant_email_settings",
];

function createPostRequest(body: unknown): NextRequest {
  return new NextRequest("https://example.com/api/email/connect", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...callerHeaders(mailCaller),
    },
    body: JSON.stringify(body),
  });
}

function sessionRequest(method = "GET"): NextRequest {
  return new NextRequest("https://example.com/api/email/connect", {
    method,
    headers: { ...callerHeaders(mailCaller) },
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
    vi.stubEnv("RESEND_ENCRYPTION_KEY", "fixture-encryption");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "connection-fixture");
    transport.mockImplementation(async (input, init) => {
      const request = new Request(input, init);

      if (request.headers.get("authorization") === "Bearer fixture") {
        return await session(request);
      }

      if (
        request.url !==
          "http://127.0.0.1:54321/rest/v1/rpc/record_tenant_email_provider_facts" ||
        request.method !== "POST" ||
        request.headers.get("authorization") !== "Bearer connection-fixture" ||
        request.headers.get("apikey") !== "connection-fixture"
      ) {
        throw new Error("Unexpected mail hub request");
      }

      const row = await recordVerifiedProviderFactsMock(
        rpcBody.parse(await request.json()),
      );

      return Response.json(row ? settings(row) : null);
    });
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

    const ciphertext = z
      .object({
        p_settings: z.object({ resend_api_key_encrypted: z.string() }),
      })
      .parse(upsertTenantEmailSettingsMock.mock.calls[0]?.[0])
      .p_settings.resend_api_key_encrypted;

    expect(decryptResendApiKey(ciphertext)).toBe("re_live_1234");
    expect(upsertTenantEmailSettingsMock).toHaveBeenCalledExactlyOnceWith({
      p_tenant_id: mailCaller.tenantId,
      p_settings: {
        resend_api_key_encrypted: ciphertext,
        resend_api_key_hint: "1234",
        default_from_email: "from@example.com",
        default_from_name: "From Team",
        reply_to_email: null,
        webhook_url: null,
      },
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
      domain_authenticated: true,
      dkim_verified: true,
      spf_verified: true,
      deliverability_score: 100,
      validation_snapshot: snapshot,
    });

    expect(recordVerifiedProviderFactsMock).toHaveBeenCalledExactlyOnceWith({
      p_membership_id: mailCaller.assignmentId,
      p_actor_user_id: mailCaller.userId,
      p_connection_verified_at: FIXED_RESEND_VALIDATED_AT,
      p_facts: verifiedFacts,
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

      expect(upsertTenantEmailSettingsMock).toHaveBeenCalledOnce();
      const write = upsertTenantEmailSettingsMock.mock.calls[0]?.[0];
      expect(write).not.toHaveProperty("inboundDomainProven");
      expect(write).not.toHaveProperty("p_settings.inbound_domain_proven");
      expect(write).not.toHaveProperty("p_settings.inboundDomainProven");
      expect(write).not.toHaveProperty("p_inbound_domain_proven");

      const inboundFacts: unknown = expect.objectContaining({
        inbound_domain_proven: proven,
      });

      expect(recordVerifiedProviderFactsMock).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          p_facts: inboundFacts,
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
    expect(settingsRequests()).toEqual(readOnlySettingsRequests);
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
    expect(settingsRequests()).toEqual(readOnlySettingsRequests);
    expect(
      readFileSync("packages/api/src/email/connect.ts", "utf-8"),
    ).not.toMatch(/\bdecryptResendApiKey\b/u);
    expect(selectedColumns).toHaveBeenCalledOnce();
    expect(selectedColumns.mock.calls[0]?.[0]).not.toContain(
      "resend_api_key_encrypted",
    );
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
    expect(settingsRequests()).toEqual(readOnlySettingsRequests);
  });

  it("disconnects tenant integration and clears persisted key (D-18: AL-2677 WP4b Wave 3: the caller's session client disconnects)", async () => {
    disconnectTenantEmailSettingsMock.mockResolvedValueOnce({});

    const response = await DELETE(sessionRequest("DELETE"));
    const body = resendDisconnectAnswerSchema.parse(await response.json());

    expect(response.status).toBe(200);
    expect(body.connected).toBe(false);
    expect(body.sendReady).toBe(false);
    expect(disconnectTenantEmailSettingsMock).toHaveBeenCalledExactlyOnceWith({
      p_tenant_id: mailCaller.tenantId,
    });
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

test("rejects an invalid provider key on the default route without saving anything", async () => {
  transport.mockImplementation(session);

  const response = await defaultPost(
    createPostRequest({
      apiKey: "invalid",
      defaultFromEmail: "from@example.com",
      defaultFromName: "From Team",
    }),
  );

  expect(response.status).toBe(400);
  expect(upsertTenantEmailSettingsMock).not.toHaveBeenCalled();
  expect(recordVerifiedProviderFactsMock).not.toHaveBeenCalled();
});

test("validates the default connection with the real Resend client before the caller saves the key", async () => {
  const requests: string[] = [];
  const providerFacts = vi.fn<(input: unknown) => void>();

  const domain = {
    id: "example",
    name: "example.com",
    status: "verified",
    records: verifiedDomain().records,
  };

  vi.stubEnv("RESEND_ENCRYPTION_KEY", "offline-connection-key");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "connection-fixture");
  upsertTenantEmailSettingsMock.mockResolvedValueOnce({
    connection_verified_at: FIXED_RESEND_VALIDATED_AT,
  });
  transport.mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

    if (request.headers.get("authorization") === "Bearer fixture") {
      return await session(request);
    }

    requests.push(url.pathname + url.search);

    if (
      request.url ===
        "http://127.0.0.1:54321/rest/v1/rpc/record_tenant_email_provider_facts" &&
      request.method === "POST" &&
      request.headers.get("authorization") === "Bearer connection-fixture" &&
      request.headers.get("apikey") === "connection-fixture"
    ) {
      const args: unknown = await request.json();
      providerFacts(args);

      return Response.json(null);
    }

    if (
      url.origin !== "https://api.resend.com" ||
      request.method !== "GET" ||
      request.headers.get("authorization") !== "Bearer re_offline"
    ) {
      throw new Error("Unexpected provider connection");
    }

    if (url.pathname === "/domains" && url.search === "?limit=100") {
      return Response.json({ data: [domain], has_more: false });
    }

    if (url.pathname === "/domains/example" && !url.search) {
      return Response.json(domain);
    }

    if (url.pathname === "/api-keys" && url.search === "?limit=1") {
      return Response.json({ data: [], has_more: false });
    }

    throw new Error("Unexpected provider lookup");
  });

  const response = await defaultPost(
    createPostRequest({
      apiKey: "re_offline",
      defaultFromEmail: "from@example.com",
      defaultFromName: "From Team",
    }),
  );

  expect(response.status).toBe(200);
  expect(upsertTenantEmailSettingsMock).toHaveBeenCalledOnce();
  expect(providerFacts.mock.calls[0]?.[0]).toMatchObject({
    p_membership_id: mailCaller.assignmentId,
    p_actor_user_id: mailCaller.userId,
    p_facts: {
      inbound_domain_proven: "example.com",
      deliverability_score: 100,
    },
  });
  expect(requests).toEqual([
    "/domains?limit=100",
    "/domains/example",
    "/api-keys?limit=1",
    "/rest/v1/rpc/record_tenant_email_provider_facts",
  ]);
});
