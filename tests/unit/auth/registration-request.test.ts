import { stubIdentityRequests } from "./identity-transport";
import { providerAddress } from "./provider-address";
import type { MailRecordStatus } from "../../../packages/api/src/email/gateway";
import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { NextRequest } from "next/server";
import { encryptResendApiKey } from "../../../packages/api/src/email/crypto";
import { z } from "zod";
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
  openWithVerifier,
  verifierDigest,
} from "../../../packages/api/src/auth/link-seal";
import {
  registrationRoute,
  REGISTRATION_SENT,
} from "../../../packages/api/src/auth/registration-request";

import type { AuthMail } from "../../../packages/api/src/auth/auth-mail";
import type {
  AuthMailRequest,
  authMailConsent,
  AuthMailAnchor,
} from "../../../packages/api/src/identity/auth-mail-store";
import type { issueRegistrationLink } from "../../../packages/api/src/identity/protected-links";

const unexpected: string[] = [];

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://sender.example.test");
});

const h = vi.hoisted(() => ({
  after: new Array<() => Promise<void>>(),
  sender:
    vi.fn<
      typeof import("../../../packages/api/src/auth/auth-mail").readAuthSender
    >(),
  send: vi.fn<(request: AuthMailRequest, mail: AuthMail) => Promise<boolean>>(),
  token:
    vi.fn<
      typeof import("../../../packages/api/src/auth/auth-links").generateProviderToken
    >(),
  issue: vi.fn<typeof issueRegistrationLink>(),
  name: vi.fn<() => Response>(),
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
        request: AuthMailRequest,
        mail: AuthMail,
        anchor: AuthMailAnchor,
      ) => Promise<{ status: MailRecordStatus }>
    >(),
  admit: vi.fn(),
  sole: vi.fn(),
  site: vi.fn(),
  entry: vi.fn<() => Promise<{ tenantId: string; siteId: string } | null>>(),
  lease: vi.fn(),
  extend: vi.fn(),
  release: vi.fn(),
}));

const POST = registrationRoute({
  authMailConsent: h.consent,
  deliverAuthMail: h.deliver,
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
const TYPED = "a password typed before any press";
const SITE = "a1a1a1a1-0000-4000-8000-000000000001";

function inRequest<T>(
  input: Request,
  handle: (request: Request) => Promise<T>,
) {
  const request = new NextRequest(input.url, { headers: input.headers });

  const store = createRequestStoreForAPI(
    request,
    request.nextUrl,
    { tags: [], expirationsByCacheKind: new Map() },
    undefined,
    undefined,
    undefined,
  );

  const close: (() => void)[] = [];
  const pending: Promise<unknown>[] = [];
  const failures: unknown[] = [];

  const work = createWorkStore({
    page: "/route",
    buildId: "unit",
    deploymentId: "",
    previouslyRevalidatedTags: [],
    renderOpts: {
      cacheLifeProfiles: {
        default: { stale: 300, revalidate: 900, expire: 3600 },
      },
      staticPageGenerationTimeout: 60,
      cacheComponents: true,
      validationLevel: "warning",
      experimental: {
        authInterrupts: false,
        useCacheTimeout: 50,
        durableUseCacheEntries: false,
      },
      waitUntil: (task) => {
        pending.push(task);
      },
      onClose: (notifyClose) => {
        close.push(notifyClose);
      },
      onAfterTaskError: (error) => {
        failures.push(error);
      },
    },
  });

  h.after.push(async () => {
    for (const notifyClose of close) {
      notifyClose();
    }

    await Promise.all(pending);
    assert.deepEqual(failures, []);
  });

  return workAsyncStorage.run(work, () =>
    workUnitAsyncStorage.run(store, () => handle(input)),
  );
}

function submit(request: Request) {
  return inRequest(request, POST);
}

function ask(body: unknown, headers: Record<string, string> = {}) {
  return submit(
    new Request("https://give.asymmetric.al/api/auth/registration", {
      method: "POST",
      headers: {
        host: "give.asymmetric.al",
        "content-type": "application/json",
        "x-asym-role-class": "donor",
        "x-asym-front-visitor": "198.51.100.23",
        cookie: `asym-entry-site=v1.${SITE}.`,
        "x-forwarded-for": "198.51.100.23",
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  );
}

async function settle() {
  while (h.after.length > 0) {
    const task = h.after.shift();
    assert.isDefined(task);
    await task();
  }
}

const logs: string[] = [];

beforeEach(() => {
  vi.stubEnv("RESEND_ENCRYPTION_KEY", "fixture-encryption-key");
  vi.stubEnv("SUPABASE_SECRET_KEY", "fixture-provider-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://issuer.example.test");
  stubIdentityRequests(
    {
      issueRegistrationLink: h.issue,
      takeLinkIssuance: h.take,
      admitLinkRecipient: h.admit,
      readSoleRecoveryAssignment: h.sole,
      readOrganizationAccountSite: h.site,
      reserveDonorLogin: async (_anchor, mailbox) => providerAddress(mailbox),
      takeLinkIssuanceLease: h.lease,
      releaseLinkIssuanceLease: h.release,
      extendLinkIssuanceLease: h.extend,
    },
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);

      if (
        request.method === "POST" &&
        request.url ===
          "https://sender.example.test/rest/v1/rpc/mail_read_tenant_sender" &&
        request.headers.get("apikey") === "fixture-sender-key"
      ) {
        const { p_tenant_id: tenantId } = z
          .strictObject({ p_tenant_id: z.string() })
          .parse(await request.json());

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
        request.method === "POST" &&
        request.url ===
          "https://issuer.example.test/rest/v1/rpc/check_website_hand_off"
      ) {
        const binding = await h.entry();

        const body = z
          .object({ p_host: z.null(), p_site_id: z.string() })
          .parse(await request.json());

        if (body.p_site_id !== SITE) {
          unexpected.push(request.url);
        }

        return Response.json(
          binding ? [{ tenant_id: binding.tenantId, host_admitted: true }] : [],
        );
      }

      if (
        request.method === "GET" &&
        request.url ===
          `https://sender.example.test/rest/v1/tenants?select=name&id=eq.${TENANT}` &&
        request.headers.get("apikey") === "fixture-sender-key"
      ) {
        return h.name();
      }

      if (
        request.method !== "POST" ||
        request.url !==
          "https://issuer.example.test/auth/v1/admin/generate_link"
      ) {
        unexpected.push(request.url);
        throw new Error("Unexpected provider request");
      }

      const body = z
        .object({ type: z.enum(["signup", "recovery"]), email: z.string() })
        .parse(await request.json());

      const result = await h.token(
        body.type,
        body.email,
        request.headers.get("sb-forwarded-for"),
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
    },
  );
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "");
  h.after.length = 0;
  logs.length = 0;

  for (const fn of [
    h.sender,
    h.send,
    h.token,
    h.issue,
    h.name,
    h.take,
    h.suppressed,
    h.admit,
    h.sole,
    h.site,
    h.entry,
    h.lease,
    h.release,
    h.extend,
  ]) {
    fn.mockReset();
  }

  h.entry.mockResolvedValue({ siteId: SITE, tenantId: TENANT });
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

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  assert.deepEqual(unexpected.splice(0), []);
});

describe("AL-2671 N4 2b (ruling D4), amended by N5 part 2: asking to register on Core's donor name, for the entry Site's organization", () => {
  it("is not there on an organization's name in either routing mode, nor on any surface but the donor's", async () => {
    for (const paths of ["", "1"]) {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", paths);
      expect(
        (
          await ask(
            { email: "new@example.test" },
            { host: "www.hope-mission.org" },
          )
        ).status,
      ).toBe(404);

      for (const role of ["staff", "missionary"]) {
        expect(
          (
            await ask(
              { email: "new@example.test" },
              { "x-asym-role-class": role },
            )
          ).status,
        ).toBe(404);
      }
    }

    await settle();
    expect(h.sender).not.toHaveBeenCalled();
    expect(h.token).not.toHaveBeenCalled();
  });

  it("answers a new, an unconfirmed, a confirmed, a suppressed and a limited address with one body and status, before any work that depends on the address", async () => {
    h.token
      .mockResolvedValueOnce({
        userId: USER,
        email: providerAddress("new@example.test"),
        tokenHash: HASH,
        verificationType: "signup",
      })
      .mockResolvedValueOnce({
        userId: USER,
        email: providerAddress("unconfirmed@example.test"),
        tokenHash: HASH,
        verificationType: "signup",
      })
      .mockResolvedValueOnce(null);
    h.suppressed.mockImplementation(
      async (_tenant: string, email: string) =>
        email === "bounced@example.test",
    );
    h.take.mockImplementation(
      async (account: string) => !account.includes("limited"),
    );
    const answers = [];

    for (const email of [
      "new@example.test",
      "unconfirmed@example.test",
      "confirmed@example.test",
      "bounced@example.test",
      "limited@example.test",
    ]) {
      const response = await ask({ email });
      answers.push({
        status: response.status,
        body: await response.text(),
        cache: response.headers.get("cache-control"),
      });
      expect(h.take).not.toHaveBeenCalled();
      expect(h.token).not.toHaveBeenCalled();
    }

    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    const answer = answers[0];
    assert.isDefined(answer);
    expect(JSON.parse(answer.body)).toEqual(REGISTRATION_SENT);
    const answer1 = answers[0];
    assert.isDefined(answer1);
    expect(answer1.status).toBe(200);
    await settle();
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.consent).toHaveBeenCalledWith({
      tenantId: TENANT,
      purpose: "auth_registration",
      email: "bounced@example.test",
    });
    expect(
      h.send.mock.calls.map(([request]) => request.recipient.email),
    ).not.toContain("bounced@example.test");
  });

  it("at an organization's donor address registers with that organization, with or without a visit to its website first", async () => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");

    const DEFAULT_SITE = "a1a1a1a1-0000-4000-8000-000000000009";
    const answers = new Set<string>();
    h.token.mockResolvedValue(null);

    const cases = [
      ["no visit", TENANT, "", DEFAULT_SITE, DEFAULT_SITE],
      ["its website", TENANT, SITE, DEFAULT_SITE, SITE],
      ["suspended", TENANT, "", null, null],
      ["no id", "not-an-id", "", DEFAULT_SITE, null],
      ["shared address, no visit", null, "", DEFAULT_SITE, null],
      ["shared address, a visit", null, SITE, DEFAULT_SITE, SITE],
    ] as const;

    for (const [label, account, cookie, held, expected] of cases) {
      h.site.mockReset();
      h.site.mockResolvedValue(held);
      h.admit.mockClear();

      const visited = {
        cookie:
          cookie === ""
            ? ""
            : `${account === null ? "asym-entry-site" : "entry-site"}=v1.${cookie}.`,
      };

      const response = await ask(
        { email: "new@example.test" },
        account === null
          ? visited
          : { ...visited, "x-asym-account-tenant": account },
      );

      answers.add(`${response.status} ${await response.text()}`);
      await settle();
      expect(
        h.admit.mock.calls.map(([anchor]) => JSON.stringify(anchor)),
        label,
      ).toEqual(expected === null ? [] : [JSON.stringify({ site: expected })]);
      expect(h.site.mock.calls, label).toEqual(
        account === TENANT && cookie === "" ? [[TENANT]] : [],
      );
    }

    expect(answers.size).toBe(1);
  });

  it("admits the address as a registration on the donor surface before any provider call, then asks the provider for a sign-up token, never with anything the visitor typed but the address", async () => {
    h.token.mockResolvedValue({
      userId: USER,
      email: providerAddress("new@example.test"),
      tokenHash: HASH,
      verificationType: "signup",
    });
    await ask({
      email: "new@example.test",
      password: TYPED,
      firstName: "Typed",
    });
    await settle();
    expect(h.admit).toHaveBeenCalledWith(
      { site: SITE },
      "donor_account",
      "registration",
      "new@example.test",
    );
    expect(h.sole).not.toHaveBeenCalled();
    const callOrder = h.admit.mock.invocationCallOrder[0];
    assert.isDefined(callOrder);
    const callOrder1 = h.token.mock.invocationCallOrder[0];
    assert.isDefined(callOrder1);
    expect(callOrder).toBeLessThan(callOrder1);
    expect(h.token).toHaveBeenCalledWith(
      "signup",
      "new@example.test",
      "198.51.100.23",
    );

    const everything = JSON.stringify([
      h.token.mock.calls,
      h.issue.mock.calls,
      h.send.mock.calls,
    ]);

    expect(everything).not.toContain(TYPED);
    expect(everything).not.toContain("Typed");

    h.admit.mockResolvedValue(false);
    h.token.mockClear();
    await ask({ email: "confirmed@example.test" });
    await settle();
    expect(h.token).not.toHaveBeenCalled();
  });

  it("sends from the organization's sender a registration doorway link on the stored Core host, sealed to the sign-up token, with the verifier only in the fragment", async () => {
    h.token.mockResolvedValue({
      userId: USER,
      email: providerAddress("new@example.test"),
      tokenHash: HASH,
      verificationType: "signup",
    });
    await ask({ email: "new@example.test" });
    await settle();
    const firstCall = h.issue.mock.calls[0];
    assert.isDefined(firstCall);
    const issued = firstCall[0];
    expect(issued).not.toHaveProperty("nameGeneration");
    expect(issued).toMatchObject({
      site: SITE,
      recipientUserId: USER,
      recipientEmail: "new@example.test",
      lifetimeSeconds: 1800,
    });
    const firstCall1 = h.send.mock.calls[0];
    assert.isDefined(firstCall1);
    const [request, mail] = firstCall1;
    const { requestId, ...envelope } = request;
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(envelope).toEqual({
      tenantId: TENANT,
      purpose: "auth_registration",
      recipient: { kind: "login", id: USER, email: "new@example.test" },
    });
    expect(JSON.stringify(request)).not.toContain(issued.selector);
    expect(mail.subject).toBe("Finish creating your account with Give Hope");
    const url = /open this link: (\S+)/.exec(mail.text)?.[1];
    assert.isDefined(url);
    expect(mail.html).toContain(`href="${url}"`);
    const parsed = new URL(url);
    expect(parsed.origin).toBe("https://a.example.test");
    expect(parsed.pathname).toBe(`/auth/link/${issued.selector}`);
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
        surface: "donor_account",
        kind: "registration",
        selector: issued.selector,
      }),
    ).toBe(HASH);

    for (const line of logs) {
      expect(line).not.toContain(verifier);
      expect(line).not.toContain(HASH);
    }
  });

  it.each([
    [null, "Harbor Trust"],
    ["  ", "Harbor Trust"],
    ["Give Hope", "Give Hope"],
  ])(
    "names the organization in the mail: its sender's name (%s), or else its own",
    async (fromName, shown) => {
      h.sender.mockResolvedValue({ ...SENDER, fromName });
      h.name.mockReturnValue(Response.json([{ name: "Harbor Trust" }]));
      h.token.mockResolvedValue({
        userId: USER,
        email: providerAddress("new@example.test"),
        tokenHash: HASH,
        verificationType: "signup",
      });
      await ask({ email: "new@example.test" });
      await settle();
      const [, mail] = h.send.mock.calls[0] ?? [];
      expect(mail?.text).toContain(
        `create an account with ${shown} for this address. Finishing it also adds any giving history ${shown} can match to you by this address.`,
      );
    },
  );

  it.each([
    [
      "can't be read",
      () => Response.json({ message: "down" }, { status: 503 }),
      ["[auth] organization_name_not_read"],
    ],
    ["is blank", () => Response.json([{ name: " " }]), []],
    ["is not there", () => Response.json([]), []],
  ])(
    "makes no link and sends nothing when the organization's name %s, and still answers as sent",
    async (_what, name, cause) => {
      h.sender.mockResolvedValue({
        ...SENDER,
        fromName: null,
      });
      h.name.mockImplementation(name);
      const response = await ask({ email: "new@example.test" });
      await expect(response.json()).resolves.toEqual(REGISTRATION_SENT);
      await settle();
      expect(h.token).not.toHaveBeenCalled();
      expect(h.issue).not.toHaveBeenCalled();
      expect(h.send).not.toHaveBeenCalled();
      expect(h.release).toHaveBeenCalledTimes(h.lease.mock.calls.length);
      expect(logs).toEqual([...cause, "[auth] registration_link_unavailable"]);
    },
  );

  it("issues nothing when the organization has no ready sender, or when there is no entry Site, and answers every address as if sent", async () => {
    h.sender.mockResolvedValue(null);
    const first = await ask({ email: "new@example.test" });
    const second = await ask({ email: "confirmed@example.test" });
    expect(first.status).toBe(200);
    await expect(first.json()).resolves.toEqual(REGISTRATION_SENT);
    await expect(second.json()).resolves.toEqual(REGISTRATION_SENT);
    await settle();
    expect(h.token).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();

    h.sender.mockResolvedValue(SENDER);
    h.entry.mockResolvedValue(null);
    const unanchored = await ask({ email: "new@example.test" });
    expect(unanchored.status).toBe(200);
    await expect(unanchored.json()).resolves.toEqual(REGISTRATION_SENT);
    await settle();
    expect(h.sole).not.toHaveBeenCalled();
    expect(h.sender).toHaveBeenCalledTimes(2);
    expect(h.token).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });

  it("refuses a body without an address with its own code, and holds the lease around the provider call and the send", async () => {
    for (const body of [
      { password: TYPED },
      { email: `${"c".repeat(32)}@donor-login.invalid` },
    ]) {
      const refused = await ask(body);
      expect(refused.status).toBe(400);
      await expect(refused.json()).resolves.toMatchObject({
        code: "REGISTRATION_INVALID",
      });
    }

    h.token.mockResolvedValue({
      userId: USER,
      email: providerAddress("new@example.test"),
      tokenHash: HASH,
      verificationType: "signup",
    });
    await ask({ email: "new@example.test" });
    await settle();
    expect(h.lease).toHaveBeenCalledWith("new@example.test");
    expect(h.extend).toHaveBeenCalledWith("new@example.test", LEASE, 300);
    expect(h.release).toHaveBeenCalledWith("new@example.test", LEASE);
  });

  describe("the gift a registration interrupted (FR-102)", () => {
    const FUND = "40000000-0000-4000-8000-000000000001";
    const GIFT = `/checkout?fund_id=${FUND}&amount=25.00&frequency=monthly&coverFees=1`;

    const kept = (path: string) =>
      `asym-entry-gift=${Buffer.from(path).toString("base64url")}; Path=/; Max-Age=3600; HttpOnly; Secure; SameSite=Lax`;

    it("keeps the gift's terms in this browser with one answer for every address, and puts them in no link and no mail", async () => {
      h.token.mockResolvedValueOnce({
        userId: USER,
        email: providerAddress("new@example.test"),
        tokenHash: HASH,
        verificationType: "signup",
      });
      h.admit.mockImplementation(
        async (_anchor, _surface, _kind, email) => email === "new@example.test",
      );
      const answers = [];

      for (const email of ["new@example.test", "confirmed@example.test"]) {
        const response = await ask({
          email,
          next: `${GIFT}&sourceSiteId=${SITE}&return=https%3A%2F%2Fevil.test%2F`,
        });

        answers.push({
          status: response.status,
          body: await response.text(),
          headers: [...response.headers],
          cookies: response.headers.getSetCookie(),
        });
      }

      expect(answers[1]).toEqual(answers[0]);
      expect(answers[0]?.cookies).toEqual([kept(GIFT)]);
      await settle();
      expect(h.send).toHaveBeenCalledOnce();

      const everything = JSON.stringify([
        h.issue.mock.calls,
        h.send.mock.calls,
      ]);

      expect(everything).not.toContain(FUND);
      expect(everything).not.toContain("evil.test");
    });

    it.each([
      ["another site", `https://evil.test/checkout?fund_id=${FUND}`],
      ["a protocol-relative site", `//evil.test/checkout?fund_id=${FUND}`],
      ["a backslash site", `/\\evil.test/checkout?fund_id=${FUND}`],
      ["a script", ["javascript", "alert(1)"].join(":")],
      ["another page", `/donor-dashboard?fund_id=${FUND}`],
      ["a page below checkout", `/checkout/x?fund_id=${FUND}`],
      ["a gift to nobody", "/checkout?amount=25.00"],
      ["a target that is no ID", "/checkout?fund_id=https://evil.test"],
      ["nothing", ""],
      ["a value that is not text", { path: GIFT }],
    ])(
      "keeps nothing for %s, and still answers as sent",
      async (_label, next) => {
        h.admit.mockResolvedValue(false);
        const response = await ask({ email: "new@example.test", next });
        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual(REGISTRATION_SENT);
        expect(response.headers.getSetCookie()).toEqual([]);
        await settle();
      },
    );
  });
});
