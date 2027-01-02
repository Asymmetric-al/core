import {
  stubIdentityRequests,
  ExpectedOutageError,
} from "./identity-transport";
import { providerAddress } from "./provider-address";
import type { MailRecordStatus } from "../../../packages/api/src/email/gateway";
import { createAuthRequests } from "./next-auth-request";
import { deliverAuthMail } from "../../../packages/api/src/identity/auth-mail-store";
import { z } from "zod";
import { encryptResendApiKey } from "../../../packages/api/src/email/crypto";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@asym/database/types";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { mailedLinkBody } from "../../../packages/api/src/auth/link-request";
import {
  openWithVerifier,
  verifierDigest,
} from "../../../packages/api/src/auth/link-seal";
import {
  recoveryRoute,
  RECOVERY_SENT,
} from "../../../packages/api/src/auth/recovery-request";

import type { AuthMail } from "../../../packages/api/src/auth/auth-mail";
import type {
  AuthMailRequest,
  authMailConsent,
  deliverAuthMail as DeliverAuthMail,
} from "../../../packages/api/src/identity/auth-mail-store";
import { issueProtectedLink } from "../../../packages/api/src/identity/protected-links";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://sender.example.test");
});

const unexpected: string[] = [];

const { inRequest, scheduled, settle } = createAuthRequests();

const h = vi.hoisted(() => ({
  sender:
    vi.fn<
      typeof import("../../../packages/api/src/auth/auth-mail").readAuthSender
    >(),
  send: vi.fn<(request: AuthMailRequest, mail: AuthMail) => Promise<boolean>>(),
  token:
    vi.fn<
      typeof import("../../../packages/api/src/auth/auth-links").generateProviderToken
    >(),
  issue: vi.fn<typeof issueProtectedLink>(),
  take: vi.fn(),
  suppressed: vi.fn<(tenantId: string, email: string) => Promise<boolean>>(),
  consent:
    vi.fn<
      (
        input: Parameters<typeof authMailConsent>[0],
      ) => Promise<{ allowed: boolean }>
    >(),
  deliver:
    vi.fn<
      (
        ...args: Parameters<typeof DeliverAuthMail>
      ) => Promise<{ status: MailRecordStatus }>
    >(),
  admit: vi.fn(),
  lease: vi.fn(),
  extend: vi.fn(),
  release: vi.fn(),
  sole: vi.fn(),
  held: vi.fn(),
  end: vi.fn(),
}));

const submitLink = vi.fn(issueProtectedLink);

const POST = recoveryRoute({
  authMailConsent: h.consent,
  deliverAuthMail: h.deliver,
  issueProtectedLink: submitLink,
});

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const USER = "6b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";

const SENDER = {
  apiKey: "re_fixture",
  fromEmail: "care@a.example.test",
  fromName: "Give Hope",
  replyTo: null,
  id: "sender",
};

const HASH = "pkce_5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b";
const LEASE = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const MEMBERSHIP = "b0b0b0b0-0000-4000-8000-0000000000b1";

function mailLookupClient(
  lookup: (
    name: string,
  ) => Promise<{ data: null; error: { message: string } | null }>,
) {
  return createClient<Database>("https://lookup.example.test", "fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);

        if (
          request.method !== "POST" ||
          request.url !==
            "https://lookup.example.test/rest/v1/rpc/mail_link_source_id"
        ) {
          unexpected.push(request.url);
          throw new Error("Unexpected mail lookup");
        }

        const result = await lookup("mail_link_source_id");

        return result.error
          ? Response.json(result.error, { status: 400 })
          : Response.json(result.data);
      },
    },
  });
}

function submit(request: Request) {
  return inRequest(request, POST);
}

function ask(
  email: unknown,
  headers: Record<string, string> = {},
  extra: Record<string, string> = {},
) {
  return submit(
    new Request("https://app.asymmetric.al/admin/api/auth/recovery", {
      method: "POST",
      headers: {
        host: "app.asymmetric.al",
        "content-type": "application/json",
        "x-asym-role-class": "staff",
        "x-asym-front-visitor": "198.51.100.23",
        ...headers,
      },
      body: JSON.stringify({ email, ...extra }),
    }),
  );
}

const logs: string[] = [];

beforeEach(() => {
  vi.stubEnv("SUPABASE_SECRET_KEY", "recovery-provider-fixture");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://recovery.example.test");
  vi.stubEnv("RESEND_ENCRYPTION_KEY", "fixture-encryption-key");
  stubIdentityRequests(
    {
      issueProtectedLink: h.issue,
      takeLinkIssuance: h.take,
      admitLinkRecipient: h.admit,
      takeLinkIssuanceLease: h.lease,
      releaseLinkIssuanceLease: h.release,
      extendLinkIssuanceLease: h.extend,
      readSoleRecoveryAssignment: h.sole,
      readOrganizationAccount: h.held,
      readLoginAddress: async (_tenantId, mailbox) => providerAddress(mailbox),
      endUnsentProtectedLink: h.end,
    },
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const senderRequest = new Request(input, init);

      if (
        senderRequest.method === "POST" &&
        senderRequest.url ===
          "https://sender.example.test/rest/v1/rpc/mail_read_tenant_sender" &&
        senderRequest.headers.get("apikey") === "fixture-sender-key"
      ) {
        const { p_tenant_id: tenantId } = z
          .strictObject({ p_tenant_id: z.string() })
          .parse(await senderRequest.json());

        const sender = await h.sender(tenantId);

        if (!sender) {
          return Response.json(null);
        }

        return Response.json({
          id: "sender",
          tenant_id: tenantId,
          is_connected: true,
          domain_authenticated: true,
          default_from_email: sender.fromEmail,
          default_from_name: sender.fromName,
          reply_to_email: sender.replyTo,
          resend_api_key_encrypted: encryptResendApiKey(sender.apiKey),
        });
      }

      if (
        senderRequest.method === "POST" &&
        senderRequest.url ===
          "https://recovery.example.test/auth/v1/admin/generate_link" &&
        senderRequest.headers.get("apikey") === "recovery-provider-fixture" &&
        senderRequest.headers.get("authorization") ===
          "Bearer recovery-provider-fixture"
      ) {
        const body = z
          .strictObject({ type: z.literal("recovery"), email: z.string() })
          .safeParse(await senderRequest.json());

        if (body.success) {
          const result = await h.token(
            body.data.type,
            body.data.email,
            senderRequest.headers.get("sb-forwarded-for"),
          );

          if (result === null) {
            return Response.json({}, { status: 422 });
          }

          if (result === "unavailable") {
            return Response.json({}, { status: 503 });
          }

          return Response.json({
            id: result.userId,
            email: result.email,
            hashed_token: result.tokenHash,
          });
        }
      }

      if (
        senderRequest.url.startsWith(
          "https://sender.example.test/rest/v1/tenants?",
        )
      ) {
        return Response.json({ message: "Unavailable" }, { status: 500 });
      }

      unexpected.push(senderRequest.url);
      throw new Error("Unexpected sender request");
    },
  );

  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  logs.length = 0;

  for (const fn of [
    h.sender,
    h.send,
    h.token,
    h.issue,
    h.take,
    h.suppressed,
    h.admit,
    h.lease,
    h.release,
    h.extend,
    h.sole,
    h.held,
    h.end,
  ]) {
    fn.mockReset();
  }

  h.end.mockResolvedValue(true);
  h.sole.mockResolvedValue({ membershipId: MEMBERSHIP, tenantId: TENANT });
  h.extend.mockResolvedValue(true);
  h.admit.mockResolvedValue(true);
  h.lease.mockResolvedValue(LEASE);
  h.release.mockResolvedValue(undefined);
  h.sender.mockResolvedValue(SENDER);
  h.take.mockResolvedValue(true);
  h.suppressed.mockResolvedValue(false);
  h.send.mockResolvedValue(true);
  h.consent.mockReset();
  h.consent.mockImplementation(
    async (asked: { tenantId: string; email: string }) => ({
      allowed: !(await h.suppressed(asked.tenantId, asked.email)),
    }),
  );
  h.deliver.mockReset();
  h.deliver.mockImplementation(async (request, mail) => ({
    status: (await h.send(request, mail)) ? "sent" : "failed",
  }));
  h.issue.mockResolvedValue({ host: "a.example.test", expiresAt: "x" });

  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
  }
});

afterEach(async () => {
  try {
    await settle();
  } finally {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    assert.deepEqual(unexpected.splice(0), []);
  }
});

describe("AL-2671 N4 2a, amended by N5 part 2: asking for a recovery link on Core's name, for the one organization of the address's live assignment", () => {
  it("answers known, unknown and unconfirmed addresses with one body and status before any work that depends on the address", async () => {
    h.token
      .mockResolvedValueOnce({
        userId: USER,
        email: providerAddress("known@example.test"),
        tokenHash: HASH,
        verificationType: "recovery",
      })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        userId: USER,
        email: providerAddress("unconfirmed@example.test"),
        tokenHash: HASH,
        verificationType: "recovery",
      });
    const answers = [];

    for (const email of [
      "known@example.test",
      "nobody@example.test",
      "unconfirmed@example.test",
    ]) {
      const response = await ask(email);
      answers.push({
        status: response.status,
        body: await response.text(),
        cache: response.headers.get("cache-control"),
      });
      expect(h.token).not.toHaveBeenCalled();
    }

    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    const answer = answers[0];
    assert.isDefined(answer);
    expect(JSON.parse(answer.body)).toEqual(RECOVERY_SENT);
    await settle();
    expect(h.token).toHaveBeenCalledTimes(3);
  });

  it("issues nothing and sends nothing when the organization has no ready sender, with the same answer as a sent link", async () => {
    h.sender.mockResolvedValue(null);
    const first = await ask("known@example.test");
    const second = await ask("nobody@example.test");
    expect(first.status).toBe(200);
    await expect(first.text()).resolves.toBe(await second.text());
    await settle();
    expect(h.token).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });

  it("sends from the organization's sender a doorway link whose origin is the stored Core host's, never the request's host, with the verifier only in the fragment", async () => {
    h.token.mockResolvedValue({
      userId: USER,
      email: providerAddress("known@example.test"),
      tokenHash: HASH,
      verificationType: "recovery",
    });
    await ask("Known@Example.test");
    await settle();
    const firstCall = h.issue.mock.calls[0];
    assert.isDefined(firstCall);
    const issued = firstCall[0];
    expect(issued).not.toHaveProperty("nameGeneration");
    const [submission] = submitLink.mock.calls;
    assert.isDefined(submission);
    expect(submission[0]).not.toHaveProperty("nameGeneration");
    expect(issued).toMatchObject({
      anchor: { membership: MEMBERSHIP },
      surface: "staff",
      kind: "recovery",
      recipientUserId: USER,
      recipientEmail: "known@example.test",
      lifetimeSeconds: 1800,
    });
    const firstCall1 = h.send.mock.calls[0];
    assert.isDefined(firstCall1);
    const [request, mail] = firstCall1;
    const { requestId, ...envelope } = request;
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(envelope).toEqual({
      tenantId: TENANT,
      purpose: "auth_recovery",
      recipient: { kind: "login", id: USER, email: "known@example.test" },
    });
    expect(JSON.stringify(request)).not.toContain(issued.selector);
    expect(mail.subject).toBe("Reset your password for Give Hope");
    const url = /https:\/\/[^\s"<]+/.exec(mail.text)?.[0];
    assert.isDefined(url);
    const parsed = new URL(url);
    expect(parsed.origin).toBe("https://a.example.test");
    expect(parsed.pathname).toBe(`/admin/auth/link/${issued.selector}`);
    expect(parsed.search).toBe("");
    const verifier = /^#v1\.([A-Za-z0-9_-]{43})$/.exec(parsed.hash)?.[1];
    assert.isDefined(verifier);
    expect(
      issued.verifierDigest.equals(verifierDigest(issued.selector, verifier)),
    ).toBe(true);
    expect(
      openWithVerifier(issued.sealedCredential, verifier, {
        tenantId: TENANT,
        nameGeneration: 0,
        surface: "staff",
        kind: "recovery",
        selector: issued.selector,
      }),
    ).toBe(HASH);
    expect(url).not.toContain("app.asymmetric.al");

    for (const line of logs) {
      expect(line).not.toContain(verifier);
      expect(line).not.toContain(HASH);
    }
  });

  it("calls the provider for no address over Core's issuance limit, and sends nothing to a hard-suppressed address, with the same answer", async () => {
    h.take.mockResolvedValue(false);
    const limited = await ask("known@example.test");
    await settle();
    expect(h.token).not.toHaveBeenCalled();
    h.take.mockResolvedValue(true);
    h.suppressed.mockResolvedValue(true);
    const suppressed = await ask("bounced@example.test");
    await settle();
    expect(h.consent).toHaveBeenCalledWith({
      tenantId: TENANT,
      purpose: "auth_recovery",
      email: "bounced@example.test",
    });
    expect(h.token).not.toHaveBeenCalled();
    expect(h.issue).not.toHaveBeenCalled();
    expect(h.deliver).not.toHaveBeenCalled();
    await expect(limited.text()).resolves.toBe(await suppressed.text());
  });

  it("asks consent and mails under the organization the server chose, whatever organization the request names", async () => {
    const other = "9e9e9e9e-0000-4000-8000-000000000009";
    h.token.mockResolvedValue({
      userId: USER,
      email: providerAddress("known@example.test"),
      tokenHash: HASH,
      verificationType: "recovery",
    });
    await submit(
      new Request("https://app.asymmetric.al/admin/api/auth/recovery", {
        method: "POST",
        headers: {
          host: "app.asymmetric.al",
          "content-type": "application/json",
          "x-asym-role-class": "staff",
          "x-asym-front-visitor": "198.51.100.23",
          "x-tenant-id": other,
          "x-asym-tenant-id": other,
        },
        body: JSON.stringify({
          email: "known@example.test",
          tenantId: other,
          tenant_id: other,
        }),
      }),
    );
    await settle();
    const firstCall2 = h.consent.mock.calls[0];
    assert.isDefined(firstCall2);
    expect(firstCall2[0].tenantId).toBe(TENANT);
    const firstCall3 = h.deliver.mock.calls[0];
    assert.isDefined(firstCall3);
    expect(firstCall3[0].tenantId).toBe(TENANT);
    expect(JSON.stringify(h.deliver.mock.calls)).not.toContain(other);
  });

  const OTHER = "2f2e3d4c-5b6a-4978-8877-665544332211";
  const MEMBERSHIP_OTHER = "b0b0b0b0-0000-4000-8000-0000000000b2";

  const askAt = (account: string | undefined, email = "known@example.test") =>
    ask(email, {
      "x-asym-role-class": "donor",
      ...(account === undefined
        ? undefined
        : { "x-asym-account-tenant": account }),
    });

  it("at an organization's donor address mails the account a person has there, whatever they have elsewhere, with one answer for everybody", async () => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
    h.sole.mockResolvedValue(null);
    h.held.mockImplementation(async (tenantId: string, email: string) => {
      if (email !== "both@example.test") {
        return null;
      }

      return tenantId === TENANT ? MEMBERSHIP : MEMBERSHIP_OTHER;
    });
    h.token.mockResolvedValue({
      userId: USER,
      email: providerAddress("both@example.test"),
      tokenHash: HASH,
      verificationType: "recovery",
    });

    const answers = new Set<string>();

    for (const [account, email, membership] of [
      [TENANT, "both@example.test", MEMBERSHIP],
      [OTHER, "both@example.test", MEMBERSHIP_OTHER],
      [TENANT, "nobody@example.test", null],
      ["not-an-id", "both@example.test", null],
      [undefined, "both@example.test", null],
    ] as const) {
      for (const fn of [h.sender, h.issue, h.deliver]) {
        fn.mockClear();
      }

      const response = await askAt(account, email);
      answers.add(
        JSON.stringify([
          response.status,
          await response.text(),
          [...response.headers],
        ]),
      );
      await settle();

      expect(
        h.sender.mock.calls.map(([tenant]) => tenant),
        `${account} ${email}`,
      ).toEqual(membership === null ? [] : [account]);
      expect(h.issue.mock.calls.map(([link]) => link.anchor)).toEqual(
        membership === null ? [] : [{ membership }],
      );
      expect(h.deliver.mock.calls.map(([mail]) => mail.tenantId)).toEqual(
        membership === null ? [] : [account],
      );
    }

    expect(answers.size).toBe(1);
  });

  it("mails in neutral words when the organization's name cannot be read, except at an organization's own address, which then sends nothing", async () => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
    h.sender.mockResolvedValue({ ...SENDER, fromName: null });
    h.held.mockResolvedValue(MEMBERSHIP);
    h.token.mockResolvedValue({
      userId: USER,
      email: providerAddress("known@example.test"),
      tokenHash: HASH,
      verificationType: "recovery",
    });

    for (const role of ["staff", "missionary", "donor"]) {
      h.deliver.mockClear();
      await ask("known@example.test", { "x-asym-role-class": role });
      await settle();
      const [sent] = h.deliver.mock.calls;
      assert.isDefined(sent, role);
      expect(sent[1].subject).toBe("Reset your password");
      expect(sent[1].text).toContain("your account with your organization.");
    }

    h.deliver.mockClear();
    h.issue.mockClear();
    await askAt(TENANT);
    await settle();
    expect(h.issue).not.toHaveBeenCalled();
    expect(h.deliver).not.toHaveBeenCalled();
  });

  it("asks at an organization's address for nobody's sole membership, and on the shared address for nobody's account at an organization", async () => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
    h.held.mockResolvedValue(MEMBERSHIP);
    h.token.mockResolvedValue(null);

    await askAt(TENANT);
    await settle();
    expect(h.sole).not.toHaveBeenCalled();
    expect(h.held).toHaveBeenCalledWith(TENANT, "known@example.test");
    expect(h.token).toHaveBeenCalledOnce();

    h.held.mockClear();
    await askAt(undefined);
    await settle();
    expect(h.sole).toHaveBeenCalledOnce();
    expect(h.held).not.toHaveBeenCalled();
    expect(h.token).toHaveBeenCalledTimes(2);
  });

  it("counts what is asked at one organization's address apart from another's and from the shared address, and holds one send per organization", async () => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
    h.held.mockResolvedValue(MEMBERSHIP);
    h.token.mockResolvedValue(null);

    for (const account of [TENANT, OTHER, undefined, TENANT]) {
      await askAt(account);
    }

    await settle();
    const limits = h.take.mock.calls.map((call) => JSON.stringify(call));
    expect(limits).toHaveLength(4);
    expect(new Set(limits).size).toBe(3);
    expect(limits[3]).toBe(limits[0]);
    expect(h.take.mock.calls[2]).toEqual([
      "known@example.test",
      "198.51.100.23",
    ]);

    const leases = h.lease.mock.calls.map(([key]) => String(key));
    expect(leases[0]).not.toBe(leases[1]);
    expect(leases[2]).toBe(leases[0]);
    expect(h.release.mock.calls.map(([key]) => String(key))).toEqual(leases);
  });

  it("sends two mails when a person asks at two organizations at the same time", async () => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
    const taken = new Set<string>();
    h.held.mockResolvedValue(MEMBERSHIP);
    h.token.mockResolvedValue({
      userId: USER,
      email: providerAddress("known@example.test"),
      tokenHash: HASH,
      verificationType: "recovery",
    });
    h.lease.mockImplementation(async (key: string) => {
      if (taken.has(key)) {
        return null;
      }

      taken.add(key);

      return LEASE;
    });

    await Promise.all([askAt(TENANT), askAt(OTHER), askAt(TENANT)]);
    await settle();
    expect(
      h.deliver.mock.calls.map(([mail]) => mail.tenantId).toSorted(),
    ).toEqual([TENANT, OTHER].toSorted());
  });

  it("logs no address when the store cannot answer, before or after the link is issued", async () => {
    h.token.mockResolvedValue({
      userId: USER,
      email: providerAddress("known@example.test"),
      tokenHash: HASH,
      verificationType: "recovery",
    });
    h.consent.mockRejectedValueOnce(
      new Error("consent for known@example.test"),
    );
    await ask("known@example.test");
    await settle();
    expect(h.token).not.toHaveBeenCalled();
    h.deliver.mockRejectedValueOnce(
      new Error("no record for known@example.test"),
    );
    await ask("known@example.test");
    await settle();
    h.deliver.mockResolvedValueOnce({ status: "failed" });
    await ask("known@example.test");
    await settle();
    expect(logs.length).toBeGreaterThan(0);

    for (const line of logs) {
      expect(line).not.toContain("known@example.test");
    }
  });

  it("asks whether the address belongs to an unprivileged member of this organization before any provider call: anyone else gets no provider call, no record and no mail, and the same answer (fix round F1)", async () => {
    h.admit.mockResolvedValue(false);
    const refused = await ask("outsider@example.test");
    await settle();
    expect(h.admit).toHaveBeenCalledWith(
      { membership: MEMBERSHIP },
      "staff",
      "recovery",
      "outsider@example.test",
    );
    expect(h.token).not.toHaveBeenCalled();
    expect(h.issue).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
    h.admit.mockResolvedValue(true);
    h.token.mockResolvedValue({
      userId: USER,
      email: providerAddress("member@example.test"),
      tokenHash: HASH,
      verificationType: "recovery",
    });
    const admitted = await ask("member@example.test");
    await settle();
    expect(h.token).toHaveBeenCalledOnce();
    await expect(refused.text()).resolves.toBe(await admitted.text());
    expect(refused.status).toBe(admitted.status);
  });

  it("holds the login's issuance lease from before the provider call until the mail is sent, releases it whatever happens, and calls the provider for nothing while another issuance holds it (fix round F6)", async () => {
    h.token.mockResolvedValue({
      userId: USER,
      email: providerAddress("known@example.test"),
      tokenHash: HASH,
      verificationType: "recovery",
    });
    await ask("known@example.test");
    await settle();
    expect(h.lease).toHaveBeenCalledWith("known@example.test");
    expect(h.release).toHaveBeenCalledWith("known@example.test", LEASE);
    const callOrder = h.lease.mock.invocationCallOrder[0];
    assert.isDefined(callOrder);
    const callOrder1 = h.token.mock.invocationCallOrder[0];
    assert.isDefined(callOrder1);
    expect(callOrder).toBeLessThan(callOrder1);
    const callOrder2 = h.send.mock.invocationCallOrder[0];
    assert.isDefined(callOrder2);
    const callOrder3 = h.release.mock.invocationCallOrder[0];
    assert.isDefined(callOrder3);
    expect(callOrder2).toBeLessThan(callOrder3);

    h.token.mockReset();
    h.release.mockReset();
    h.lease.mockResolvedValue(null);
    await ask("known@example.test");
    await settle();
    expect(h.token).not.toHaveBeenCalled();
    expect(h.release).not.toHaveBeenCalled();

    h.lease.mockResolvedValue(LEASE);
    h.token.mockRejectedValue(new ExpectedOutageError("provider down"));
    await ask("known@example.test");
    await settle();
    expect(h.release).toHaveBeenCalledWith("known@example.test", LEASE);
  });

  it("extends the lease to cover the send just before sending, and sends nothing once the lease is lost (issue 2877 item 23)", async () => {
    h.token.mockResolvedValue({
      userId: USER,
      email: providerAddress("known@example.test"),
      tokenHash: HASH,
      verificationType: "recovery",
    });
    await ask("known@example.test");
    await settle();
    expect(h.extend).toHaveBeenCalledWith("known@example.test", LEASE, 300);
    const callOrder4 = h.issue.mock.invocationCallOrder[0];
    assert.isDefined(callOrder4);
    const callOrder5 = h.extend.mock.invocationCallOrder[0];
    assert.isDefined(callOrder5);
    expect(callOrder4).toBeLessThan(callOrder5);
    const callOrder6 = h.extend.mock.invocationCallOrder[0];
    assert.isDefined(callOrder6);
    const callOrder7 = h.send.mock.invocationCallOrder[0];
    assert.isDefined(callOrder7);
    expect(callOrder6).toBeLessThan(callOrder7);

    h.send.mockClear();
    h.release.mockClear();
    h.extend.mockResolvedValue(false);
    await ask("known@example.test");
    await settle();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.release).toHaveBeenCalledWith("known@example.test", LEASE);
  });

  it("keeps no gift in the browser: only a registration does (FR-102)", async () => {
    h.token.mockResolvedValueOnce(null);

    const response = await ask(
      "nobody@example.test",
      {},
      { next: "/checkout?fund_id=40000000-0000-4000-8000-000000000001" },
    );

    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual([]);
    await expect(response.json()).resolves.toEqual(RECOVERY_SENT);
    await settle();
  });

  it("answers that it cannot send a link right now, before scheduling anything, when the request carries no client address (fix round F6)", async () => {
    const response = await submit(
      new Request("https://app.asymmetric.al/admin/api/auth/recovery", {
        method: "POST",
        headers: {
          host: "app.asymmetric.al",
          "content-type": "application/json",
          "x-asym-role-class": "staff",
        },
        body: JSON.stringify({ email: "known@example.test" }),
      }),
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      code: "RECOVERY_UNAVAILABLE",
    });
    expect(scheduled()).toHaveLength(0);
  });

  it("is not served on an organization's name, in either routing mode", async () => {
    for (const paths of ["", "1"]) {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", paths);

      const response = await ask("known@example.test", {
        host: "www.hope-mission.org",
      });

      expect(response.status).toBe(404);
    }

    expect(scheduled()).toHaveLength(0);
  });

  describe("a recovery link whose mail certainly did not go is ended in the same request (review of pull request 2993)", () => {
    beforeEach(() => {
      h.token.mockResolvedValue({
        userId: USER,
        email: providerAddress("known@example.test"),
        tokenHash: HASH,
        verificationType: "recovery",
      });
    });

    const issuedLink = () => {
      const lastIssue = h.issue.mock.calls.at(-1);
      assert.isDefined(lastIssue);
      const issued = lastIssue[0];

      return [issued.selector, issued.verifierDigest];
    };

    it("ends the issued link when its pre-delivery selector lookup fails", async () => {
      const lookup = vi.fn(async (name: string) => {
        expect(name).toBe("mail_link_source_id");

        return { data: null, error: { message: "unavailable" } };
      });

      h.deliver.mockImplementationOnce(
        (...args: Parameters<typeof deliverAuthMail>) =>
          deliverAuthMail(
            args[0],
            args[1],
            args[2],
            args[3],
            mailLookupClient(lookup),
          ),
      );
      await ask("known@example.test");
      await settle();
      expect(lookup).toHaveBeenCalledOnce();
      expect(h.end.mock.calls).toEqual([issuedLink()]);
      expect(h.send).not.toHaveBeenCalled();
    });

    it("rethrows 42501 mail_anchor_not_found from deliverAuthMail while returning mail_source_unavailable on transient lookup errors", async () => {
      const lookup = vi
        .fn()
        .mockResolvedValueOnce({ data: null, error: null })
        .mockResolvedValueOnce({
          data: null,
          error: { message: "unavailable" },
        });

      const request = {
        purpose: "auth_recovery" as const,
        tenantId: "11111111-1111-4111-8111-111111111111",
        requestId: "22222222-2222-4222-8222-222222222222",
        recipient: {
          kind: "login" as const,
          id: USER,
          email: "known@example.test",
        },
      };

      const mail = {
        subject: "Reset password",
        html: "<p>Reset</p>",
        text: "Reset",
      };

      await expect(
        deliverAuthMail(
          request,
          mail,
          { selector: "missing-or-other-org" },
          undefined,
          mailLookupClient(lookup),
        ),
      ).rejects.toMatchObject({
        code: "42501",
        message: "mail_anchor_not_found",
      });
      await expect(
        deliverAuthMail(
          request,
          mail,
          { selector: "transient-failure" },
          undefined,
          mailLookupClient(lookup),
        ),
      ).resolves.toMatchObject({
        status: "not_sent",
        errorCode: "mail_source_unavailable",
      });
    });

    it.each(["suppressed", "not_sent", "failed"] as const)(
      "ends the record after a %s answer, and the person is told what they were told before",
      async (status) => {
        h.deliver.mockResolvedValueOnce({ status });
        const response = await ask("known@example.test");
        await settle();
        await expect(response.json()).resolves.toEqual(RECOVERY_SENT);
        expect(h.end.mock.calls).toEqual([issuedLink()]);
        const callOrder8 = h.end.mock.invocationCallOrder[0];
        assert.isDefined(callOrder8);
        const callOrder9 = h.deliver.mock.invocationCallOrder[0];
        assert.isDefined(callOrder9);
        expect(callOrder8).toBeGreaterThan(callOrder9);
      },
    );

    it.each(["submitting", "unknown", "pending", "sent"] as const)(
      "keeps the record when the mail may have gone (%s)",
      async (status) => {
        h.deliver.mockResolvedValueOnce({ status });
        await ask("known@example.test");
        await settle();
        expect(h.end).not.toHaveBeenCalled();
      },
    );

    it("keeps the record when the send threw, and ends it when the mail was never asked for because the lease was lost or could not be stretched", async () => {
      h.deliver.mockRejectedValueOnce(new Error("timeout"));
      await ask("known@example.test");
      await settle();
      expect(h.end).not.toHaveBeenCalled();

      h.extend.mockResolvedValueOnce(false);
      await ask("known@example.test");
      await settle();
      expect(h.end.mock.calls).toEqual([issuedLink()]);

      h.extend.mockRejectedValueOnce(new ExpectedOutageError("store down"));
      await ask("known@example.test");
      await settle();
      expect(h.end).toHaveBeenCalledTimes(2);
      expect(h.end.mock.calls[1]).toEqual(issuedLink());
    });

    it("reports an ending that fails with a countable code and no address", async () => {
      h.end.mockRejectedValueOnce(new ExpectedOutageError("down"));
      h.deliver.mockResolvedValueOnce({ status: "suppressed" });
      await ask("known@example.test");
      await settle();
      expect(logs.join("\n")).toContain("recovery_link_not_ended");

      for (const line of logs) {
        expect(line).not.toContain("known@example.test");
      }
    });
  });
});

describe("AL-2671 N4 2c item 40: the mailed-link body", () => {
  it("is parsed by its named schema: an object whose address is text, and nothing else", () => {
    expect(mailedLinkBody.safeParse({ email: "a@example.test" }).success).toBe(
      true,
    );

    for (const body of [["a@example.test"], "a@example.test", null, 7, {}]) {
      expect(mailedLinkBody.safeParse(body).success, JSON.stringify(body)).toBe(
        false,
      );
    }
  });
});
