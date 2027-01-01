import {
  stubIdentityRequests,
  ExpectedOutageError,
} from "./identity-transport";
import type { MailRecordStatus } from "../../../packages/api/src/email/gateway";
import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { NextRequest } from "next/server";
import { encryptResendApiKey } from "../../../packages/api/src/email/crypto";
import { z } from "zod";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import { createHash } from "node:crypto";

import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { isText } from "../../../packages/auth/guards";
import {
  CLAIM_RECEIVED,
  requestAccountClaim,
  readClaimPageState,
} from "../../../packages/api/src/auth/account-claim-request";
import {
  openWithVerifier,
  verifierDigest,
} from "../../../packages/api/src/auth/link-seal";

import type { AuthMail } from "../../../packages/api/src/auth/auth-mail";
import type {
  AuthMailRequest,
  AuthMailAnchor,
} from "../../../packages/api/src/identity/auth-mail-store";
import type { issueAccountClaimLink } from "../../../packages/api/src/identity/protected-links";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://sender.example.test");
});

const h = vi.hoisted(() => {
  const state = {
    after: new Array<() => Promise<void>>(),
    entry: vi.fn<() => Promise<{ siteId: string; tenantId: string } | null>>(),
    site: vi.fn<(tenantId: string) => Promise<string | null>>(),
    sender:
      vi.fn<
        typeof import("../../../packages/api/src/auth/auth-mail").readAuthSender
      >(),
    take: vi.fn(),
    lease: vi.fn(),
    extend: vi.fn(),
    release: vi.fn(),
    issue: vi.fn<typeof issueAccountClaimLink>(),
    end: vi.fn(),
    consent:
      vi.fn<Parameters<typeof requestAccountClaim>[1]["authMailConsent"]>(),
    deliver:
      vi.fn<
        (
          request: AuthMailRequest,
          mail: AuthMail,
          anchor: AuthMailAnchor,
          onProviderCall: () => void,
        ) => Promise<{ status: MailRecordStatus; called: boolean }>
      >(),
    getUser:
      vi.fn<
        () => Promise<{ data: { user: typeof USER | null }; error: null }>
      >(),
    answer:
      vi.fn<
        (name: string, args: unknown) => { data: unknown; error: unknown }
      >(),
    calls: new Array<{
      name: string;
      args: unknown;
      headers: Record<string, string>;
    }>(),
  };

  return state;
});

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const OTHER_TENANT = "2e2f3a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b";
const SITE = "a1a1a1a1-0000-4000-8000-000000000001";

const USER = {
  id: "6b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d",
  email: "giver@example.test",
};

const LEASE = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

const SENDER = {
  apiKey: "re_fixture",
  fromEmail: "care@a.example.test",
  fromName: "Give Hope",
  replyTo: null,
  id: "sender",
};

const ISSUED = {
  host: "donor.example.test",
  expiresAt: "2026-12-06T13:00:00.000Z",
  email: USER.email,
};

const session = Buffer.from(
  JSON.stringify({
    access_token: "unit-session",
    refresh_token: "unit-refresh",
    expires_at: 4_102_444_800,
  }),
).toString("base64url");

function inRequest<T>(
  input: Request,
  handle: (request: Request) => Promise<T>,
) {
  const request = new NextRequest(input.url, { headers: input.headers });
  request.cookies.set("__Host-sb-entry-auth-token", `base64-${session}`);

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
  return inRequest(request, (input) =>
    requestAccountClaim(input, {
      authMailConsent: h.consent,
      deliverAuthMail: h.deliver,
    }),
  );
}

function ask(body: unknown = {}, headers: Record<string, string> = {}) {
  return submit(
    new Request("https://give.asymmetric.al/api/account/claim", {
      method: "POST",
      headers: {
        host: "give.asymmetric.al",
        cookie: `asym-entry-site=v1.${SITE}.`,
        "content-type": "application/json",
        "x-asym-role-class": "donor",
        "x-asym-front-visitor": "198.51.100.23",
        "x-forwarded-for": "198.51.100.23",
        ...headers,
      },
      body: isText(body) ? body : JSON.stringify(body),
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

const callsOf = (name: string) => h.calls.filter((c) => c.name === name);
const work = () => [h.sender, h.take, h.consent, h.lease, h.issue, h.deliver];
const logs: string[] = [];

const unexpected: string[] = [];

beforeEach(() => {
  vi.stubEnv("RESEND_ENCRYPTION_KEY", "fixture-encryption-key");
  stubSupabasePublicEnv("https://entry.example.test");
  stubIdentityRequests(
    {
      takeLinkIssuance: h.take,
      takeLinkIssuanceLease: h.lease,
      extendLinkIssuanceLease: h.extend,
      releaseLinkIssuanceLease: h.release,
      issueAccountClaimLink: h.issue,
      endUnsentProtectedLink: h.end,
      readOrganizationAccountSite: h.site,
    },
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const query = new Request(input, init);

      if (
        query.headers.get("apikey") === "anon-key" &&
        query.headers.get("authorization") === "Bearer unit-session"
      ) {
        if (
          query.method === "GET" &&
          query.url === "https://entry.example.test/auth/v1/user"
        ) {
          const { data } = await h.getUser();

          return data.user
            ? Response.json(data.user)
            : Response.json({ message: "Signed out" }, { status: 403 });
        }

        for (const name of [
          "start_account_claim",
          "account_claim_status",
          "own_login_mailbox",
        ]) {
          if (
            query.method === "POST" &&
            query.url === `https://entry.example.test/rest/v1/rpc/${name}`
          ) {
            const args: unknown = await query.json();

            const headers = Object.fromEntries(
              [...query.headers].filter(([key]) => key.startsWith("x-asym-")),
            );

            h.calls.push({ name, args, headers });
            const { data, error } = h.answer(name, args);

            return error === null
              ? Response.json(data)
              : Response.json(error, { status: 500 });
          }
        }
      }

      if (
        query.method === "POST" &&
        query.url ===
          "https://sender.example.test/rest/v1/rpc/mail_read_tenant_sender" &&
        query.headers.get("apikey") === "fixture-sender-key"
      ) {
        const { p_tenant_id: tenantId } = z
          .strictObject({ p_tenant_id: z.string() })
          .parse(await query.json());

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
        query.method !== "POST" ||
        query.url !==
          "https://entry.example.test/rest/v1/rpc/check_website_hand_off" ||
        !z
          .strictObject({ p_site_id: z.literal(SITE), p_host: z.null() })
          .safeParse(await query.json()).success
      ) {
        unexpected.push(query.url);
        throw new Error("Unexpected claim hand-off");
      }

      const entry = await h.entry();

      return Response.json(
        entry ? [{ tenant_id: entry.tenantId, host_admitted: true }] : [],
      );
    },
  );
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "");
  h.after.length = 0;
  h.calls.length = 0;
  logs.length = 0;

  for (const fn of [
    h.entry,
    h.site,
    h.sender,
    h.take,
    h.lease,
    h.extend,
    h.release,
    h.issue,
    h.end,
    h.consent,
    h.deliver,
    h.getUser,
    h.answer,
  ]) {
    fn.mockReset();
  }

  h.entry.mockResolvedValue({ siteId: SITE, tenantId: TENANT });
  h.sender.mockResolvedValue(SENDER);
  h.take.mockResolvedValue(true);
  h.lease.mockResolvedValue(LEASE);
  h.extend.mockResolvedValue(true);
  h.release.mockResolvedValue(undefined);
  h.issue.mockResolvedValue(ISSUED);
  h.end.mockResolvedValue(true);
  h.consent.mockResolvedValue({ allowed: true });
  h.deliver.mockResolvedValue({ status: "sent", called: true });
  h.getUser.mockResolvedValue({ data: { user: USER }, error: null });
  h.answer.mockImplementation((name: string) =>
    name === "start_account_claim"
      ? { data: { status: "received" }, error: null }
      : { data: [], error: null },
  );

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

describe("AL-2678 WP5 claim B: asking, signed in on Core's donor name, for a link that adds an organization's giving history to the account", () => {
  it("is not there on an organization's name in either routing mode, nor on any surface but the donor's", async () => {
    for (const paths of ["", "1"]) {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", paths);
      expect((await ask({}, { host: "www.hope-mission.org" })).status).toBe(
        404,
      );

      for (const role of ["staff", "missionary"]) {
        expect((await ask({}, { "x-asym-role-class": role })).status).toBe(404);
      }
    }

    await settle();

    for (const fn of work()) {
      expect(fn).not.toHaveBeenCalled();
    }

    expect(h.calls).toEqual([]);
  });

  it("refuses a request with no session, a body that is not JSON, or no entry Site, with codes of their own, before any work", async () => {
    h.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    const signedOut = await ask();
    expect(signedOut.status).toBe(401);
    await expect(signedOut.json()).resolves.toMatchObject({
      code: "CLAIM_SIGN_IN",
    });

    const formPost = await submit(
      new Request("https://give.asymmetric.al/api/account/claim", {
        method: "POST",
        headers: {
          host: "give.asymmetric.al",
          cookie: `asym-entry-site=v1.${SITE}.`,
          "content-type": "application/x-www-form-urlencoded",
          "x-asym-role-class": "donor",
          "x-asym-front-visitor": "198.51.100.23",
        },
        body: "tenant=x",
      }),
    );

    expect(formPost.status).toBe(400);

    h.entry.mockResolvedValueOnce(null);
    const noSite = await ask();
    expect(noSite.status).toBe(409);
    await expect(noSite.json()).resolves.toMatchObject({
      code: "CLAIM_NO_SITE",
    });
    await settle();

    for (const fn of work()) {
      expect(fn).not.toHaveBeenCalled();
    }

    expect(h.calls).toEqual([]);
  });

  it("answers a login with a record, one without or already linked, an outage opening the claim, a limited one, a suppressed one, one whose lease is held, an organization with no sender and a failed send with one status, body and headers, before any work that depends on the address", async () => {
    const cases: (() => void)[] = [
      () => undefined,
      () => {
        h.issue.mockResolvedValueOnce(null);
      },
      () => {
        h.answer.mockReturnValueOnce({
          data: null,
          error: { code: "57014", message: "canceling statement" },
        });
      },
      () => {
        h.take.mockResolvedValueOnce(false);
      },
      () => {
        h.consent.mockResolvedValueOnce({ allowed: false });
      },
      () => {
        h.lease.mockResolvedValueOnce(null);
      },
      () => {
        h.sender.mockResolvedValueOnce(null);
      },
      () => {
        h.deliver.mockResolvedValueOnce({ status: "failed", called: true });
      },
    ];

    const answers = [];

    for (const arrange of cases) {
      arrange();
      const response = await ask();
      answers.push({
        status: response.status,
        body: await response.text(),
        headers: [...response.headers.entries()].sort((a, b) => {
          const left = a.join(",");
          const right = b.join(",");

          if (left === right) {
            return 0;
          }

          return left < right ? -1 : 1;
        }),
      });

      for (const fn of work()) {
        expect(fn).not.toHaveBeenCalled();
      }

      expect(callsOf("start_account_claim")).toEqual([]);
      await settle();

      for (const fn of work()) {
        fn.mockClear();
      }

      h.calls.length = 0;
    }

    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    const answer1 = answers[0];
    assert.isDefined(answer1);
    expect(answer1.status).toBe(200);
    const answer2 = answers[0];
    assert.isDefined(answer2);
    expect(JSON.parse(answer2.body)).toEqual(CLAIM_RECEIVED);
    const answer3 = answers[0];
    assert.isDefined(answer3);
    expect(
      answer3.headers.find(([name]) => name === "cache-control")?.[1],
    ).toMatch(/no-store/);
  });

  it("takes the organization from the stored Site and the address from the session: nothing the body names reaches a step", async () => {
    await ask({
      tenantId: OTHER_TENANT,
      siteId: "b2b2b2b2-0000-4000-8000-000000000002",
      claimId: "c3c3c3c3-0000-4000-8000-000000000003",
      email: "someone-else@example.test",
      userId: "7b0e4c1a-9d2f-4e6b-8a3c-5f1d2e0b9a47",
    });
    await settle();
    const [start] = callsOf("start_account_claim");
    expect(start).toEqual({
      name: "start_account_claim",
      args: { p_tenant_id: TENANT },
      headers: { "x-asym-tenant": TENANT },
    });
    const firstCall = h.issue.mock.calls[0];
    assert.isDefined(firstCall);
    expect(firstCall[0]).toMatchObject({
      site: SITE,
      userId: USER.id,
    });
    expect(h.take).toHaveBeenCalledWith(USER.email, "198.51.100.23");
    expect(h.consent).toHaveBeenCalledWith({
      tenantId: TENANT,
      purpose: "auth_account_claim",
      email: USER.email,
    });
    expect(h.lease).toHaveBeenCalledWith(USER.email);

    const everything = JSON.stringify([
      h.calls,
      h.issue.mock.calls,
      h.deliver.mock.calls,
      h.consent.mock.calls,
    ]);

    for (const named of [
      OTHER_TENANT,
      "someone-else@example.test",
      "b2b2b2b2-0000-4000-8000-000000000002",
      "c3c3c3c3-0000-4000-8000-000000000003",
      "7b0e4c1a-9d2f-4e6b-8a3c-5f1d2e0b9a47",
    ]) {
      expect(everything).not.toContain(named);
    }
  });

  it("counts and holds a claim asked at an organization's donor address for that organization alone", async () => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
    await ask(
      {},
      {
        "x-asym-account-tenant": TENANT,
        cookie: `entry-site=v1.${SITE}.`,
      },
    );
    await settle();
    await ask();
    await settle();

    const [own, shared] = h.take.mock.calls;
    expect(own).not.toContain(USER.email);
    expect(own).not.toContain("198.51.100.23");
    expect(shared).toEqual([USER.email, "198.51.100.23"]);

    const [first, second] = h.lease.mock.calls;
    expect(first).toEqual(second);
    expect(first).not.toContain(USER.email);
    expect(h.release.mock.calls[0]?.[0]).toBe(first?.[0]);
    expect(h.extend.mock.calls[0]?.[0]).toBe(first?.[0]);
  });

  it("counts, checks and holds the claim of a separate donor login by its mailbox, and does nothing while that cannot be read", async () => {
    const login = { ...USER, email: `${"4".repeat(32)}@donor-login.invalid` };
    h.getUser.mockResolvedValue({ data: { user: login }, error: null });
    h.answer.mockImplementation((name) => ({
      data: name === "own_login_mailbox" ? USER.email : null,
      error: null,
    }));
    expect((await ask()).status).toBe(200);
    await settle();
    expect(h.take.mock.calls[0]?.[0]).toBe(USER.email);
    expect(h.consent).toHaveBeenCalledWith(
      expect.objectContaining({ email: USER.email }),
    );
    expect(h.lease.mock.calls[0]?.[0]).toBe(USER.email);

    h.answer.mockReturnValue({ data: null, error: { message: "down" } });
    h.take.mockClear();
    const response = await ask();
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      code: "CLAIM_UNAVAILABLE",
    });
    await settle();
    expect(h.take).not.toHaveBeenCalled();
  });

  it("limits, checks consent and takes the lease before the claim is opened, and opens nothing when any of them refuses", async () => {
    await ask();
    await settle();

    const order = (fn: { mock: { invocationCallOrder: number[] } }) => {
      const first = fn.mock.invocationCallOrder[0];
      assert.isDefined(first);

      return first;
    };

    expect(order(h.take)).toBeLessThan(order(h.consent));
    expect(order(h.consent)).toBeLessThan(order(h.lease));
    expect(order(h.lease)).toBeLessThan(order(h.issue));
    expect(callsOf("start_account_claim")).toHaveLength(1);

    for (const refuse of [
      () => h.take.mockResolvedValueOnce(false),
      () => h.consent.mockResolvedValueOnce({ allowed: false }),
      () => h.lease.mockResolvedValueOnce(null),
      () => h.sender.mockResolvedValueOnce(null),
    ]) {
      h.calls.length = 0;
      h.issue.mockClear();
      refuse();
      await ask();
      await settle();
      expect(callsOf("start_account_claim")).toEqual([]);
      expect(h.issue).not.toHaveBeenCalled();
    }
  });

  it("issues a claim link sealed to a fresh token whose SHA-256 the claim stores, and mails it from the organization's sender as auth_account_claim to the address the claim was issued for, with the verifier only in the fragment", async () => {
    await ask();
    await settle();
    const firstCall1 = h.issue.mock.calls[0];
    assert.isDefined(firstCall1);
    const issued = firstCall1[0];
    expect(issued.selector).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const firstCall2 = h.deliver.mock.calls[0];
    assert.isDefined(firstCall2);
    const [request, mail, anchor] = firstCall2;
    expect(anchor).toEqual({ selector: issued.selector });
    const { requestId, ...envelope } = request;
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(envelope).toEqual({
      tenantId: TENANT,
      purpose: "auth_account_claim",
      recipient: { kind: "login", id: USER.id, email: ISSUED.email },
    });
    expect(mail.subject).toBe(
      "Add your giving history with Give Hope to your account",
    );
    expect(mail.text).toContain("Give Hope");
    expect(mail.text).toMatch(/one hour/);
    const url = /open this link: (\S+)/.exec(mail.text)?.[1];
    assert.isDefined(url);
    expect(mail.html).toContain(`href="${url}"`);
    const parsed = new URL(url);
    expect(parsed.origin).toBe("https://donor.example.test");
    expect(parsed.pathname).toBe(`/auth/link/${issued.selector}`);
    expect(parsed.search).toBe("");
    const verifier = /^#v1\.([A-Za-z0-9_-]{43})$/.exec(parsed.hash)?.[1];
    assert.isDefined(verifier);
    expect(
      issued.verifierDigest.equals(verifierDigest(issued.selector, verifier)),
    ).toBe(true);

    const token = openWithVerifier(issued.sealedCredential, verifier, {
      tenantId: TENANT,
      nameGeneration: 0,
      surface: "donor_account",
      kind: "account_claim",
      selector: issued.selector,
    });

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    assert.isNotNull(token);
    expect(
      issued.tokenSha256.equals(
        createHash("sha256").update(token, "utf-8").digest(),
      ),
    ).toBe(true);

    for (const line of logs) {
      expect(line).not.toContain(verifier);
      expect(line).not.toContain(token);
      expect(line).not.toContain(USER.email);
    }

    expect(h.extend).toHaveBeenCalledWith(USER.email, LEASE, 300);
    expect(h.release).toHaveBeenCalledWith(USER.email, LEASE);
    expect(h.end).not.toHaveBeenCalled();
  });

  it("ends a certainly-unsent link if the issuer fails after receiving its selector", async () => {
    h.issue.mockRejectedValueOnce(
      new ExpectedOutageError("issue response lost"),
    );
    await ask();
    await settle();
    const firstCall3 = h.issue.mock.calls[0];
    assert.isDefined(firstCall3);
    const issued = firstCall3[0];
    expect(h.end).toHaveBeenCalledWith(issued.selector, issued.verifierDigest);
    expect(h.deliver).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "ends the issued link on a mail exception only before provider submission (attempted: %s)",
    async (attempted) => {
      h.deliver.mockImplementationOnce(
        async (_request, _mail, _anchor, onProviderCall) => {
          if (attempted) {
            onProviderCall();
          }

          throw new Error("mail unavailable");
        },
      );
      await ask();
      await settle();
      expect(h.end).toHaveBeenCalledTimes(attempted ? 0 : 1);
      expect(h.release).toHaveBeenCalledWith(USER.email, LEASE);
    },
  );

  it.each([false, true])(
    "keeps a link with an uncertain delivery record only if the provider was called (%s)",
    async (calledProvider) => {
      h.deliver.mockImplementationOnce(
        async (_request, _mail, _anchor, beforeCall) => {
          if (calledProvider) {
            beforeCall();
          }

          return { status: "unknown", called: true };
        },
      );
      await ask();
      await settle();
      expect(h.end).toHaveBeenCalledTimes(calledProvider ? 0 : 1);
    },
  );

  it("ends a link whose mail was not sent, and sends nothing when no link was issued", async () => {
    h.deliver.mockResolvedValueOnce({ status: "suppressed", called: false });
    await ask();
    await settle();
    const firstCall4 = h.issue.mock.calls[0];
    assert.isDefined(firstCall4);
    const issued = firstCall4[0];
    expect(h.end).toHaveBeenCalledWith(issued.selector, issued.verifierDigest);
    expect(h.release).toHaveBeenCalledWith(USER.email, LEASE);

    h.issue.mockResolvedValueOnce(null);
    h.deliver.mockClear();
    await ask();
    await settle();
    expect(h.deliver).not.toHaveBeenCalled();
  });
});

describe("AL-2678 WP5 claim B: what the claim page shows", () => {
  const page = (cookie = `asym-entry-site=v1.${SITE}.`) =>
    inRequest(
      new Request("https://give.asymmetric.al/auth/claim", {
        headers: { host: "give.asymmetric.al", cookie },
      }),
      (request) => readClaimPageState(request.headers),
    );

  it("asks a signed-out visitor to sign in, and a visitor with no entry Site to come from an organization's website", async () => {
    h.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    await expect(page()).resolves.toBe("signed_out");
    h.entry.mockResolvedValueOnce(null);
    await expect(page()).resolves.toBe("no_site");
  });

  it.each([
    [
      "the auth server cannot say who is signed in",
      () => h.getUser.mockRejectedValue(new ExpectedOutageError("auth down")),
    ],
    [
      "the entry Site cannot be checked",
      () => h.entry.mockRejectedValue(new ExpectedOutageError("site down")),
    ],
  ])(
    "asks for another try, on the page and for the ask, while %s",
    async (_outage, arrange) => {
      arrange();
      await expect(page()).resolves.toBe("unavailable");

      const response = await ask();
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({
        code: "CLAIM_UNAVAILABLE",
      });
      await settle();

      for (const fn of work()) {
        expect(fn).not.toHaveBeenCalled();
      }

      expect(h.calls).toEqual([]);
    },
  );

  it("asks for another try while an organization's own address cannot name its Site", async () => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
    h.site.mockRejectedValue(new ExpectedOutageError("site down"));

    const own = { "x-asym-account-tenant": TENANT, cookie: "" };

    const state = await inRequest(
      new Request("https://give.asymmetric.al/auth/claim", {
        headers: { host: "give.asymmetric.al", ...own },
      }),
      (request) => readClaimPageState(request.headers),
    );

    expect(state).toBe("unavailable");

    const response = await ask({}, own);
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      code: "CLAIM_UNAVAILABLE",
    });
    await settle();

    for (const fn of work()) {
      expect(fn).not.toHaveBeenCalled();
    }
  });

  it("needs no website visit on an organization's own donor address, for the page and for the ask (AL-2671 FR-59)", async () => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
    h.entry.mockResolvedValue(null);
    h.site.mockResolvedValue(SITE);
    h.answer.mockReturnValue({ data: [], error: null });

    const here = (request: Request) => {
      request.headers.set("x-asym-account-tenant", TENANT);

      return readClaimPageState(request.headers);
    };

    await expect(
      inRequest(
        new Request("https://give.asymmetric.al/auth/claim", {
          headers: { host: "give.asymmetric.al" },
        }),
        here,
      ),
    ).resolves.toBe("claim");
    expect(h.site).toHaveBeenCalledWith(TENANT);
    await expect(page("")).resolves.toBe("no_site");
  });

  it("says the history is already linked when the login redeemed a claim in the Site's organization, asking with that organization only", async () => {
    h.answer.mockReturnValue({
      data: [{ status: "verified" }],
      error: null,
    });
    await expect(page()).resolves.toBe("linked");
    expect(callsOf("account_claim_status")).toEqual([
      {
        name: "account_claim_status",
        args: { p_tenant_id: TENANT },
        headers: { "x-asym-tenant": TENANT },
      },
    ]);
    h.answer.mockReturnValue({ data: [], error: null });
    await expect(page()).resolves.toBe("claim");
  });
});
