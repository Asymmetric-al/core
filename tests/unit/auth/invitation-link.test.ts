import { providerAddress } from "./provider-address";
import { encryptResendApiKey } from "../../../packages/api/src/email/crypto";
import { z } from "zod";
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
  deliveryOf,
  dispatchInvitationLink,
  readyToInvite,
} from "../../../packages/api/src/auth/invitation-link";
import {
  openWithVerifier,
  verifierDigest,
} from "../../../packages/api/src/auth/link-seal";

import type { MailRecordStatus } from "../../../packages/api/src/email/gateway";
import { issueInvitationLink } from "../../../packages/api/src/identity/protected-links";

const unexpected: string[] = [];

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://sender.example.test");
});

type Dispatch = Parameters<typeof dispatchInvitationLink>[1];

type SentMail = Awaited<ReturnType<Dispatch["deliverAuthMail"]>> & {
  called: boolean;
};

const h = {
  deliver:
    vi.fn<
      (...args: Parameters<Dispatch["deliverAuthMail"]>) => Promise<SentMail>
    >(),
  refuse: vi.fn<Dispatch["refuseAuthMail"]>(),
  token:
    vi.fn<
      typeof import("../../../packages/api/src/auth/auth-links").generateProviderToken
    >(),
  admit: vi.fn<Dispatch["admitLinkRecipient"]>(),
  issue: vi.fn<typeof issueInvitationLink>(),
  lease: vi.fn<(account: string) => Promise<string | null>>(),
  extend:
    vi.fn<
      (account: string, token: string, seconds: number) => Promise<boolean>
    >(),
  release: vi.fn<(account: string, token: string) => Promise<void>>(),
  sender:
    vi.fn<
      typeof import("../../../packages/api/src/auth/auth-mail").readAuthSender
    >(),
  end: vi.fn<(selector: string, digest: Buffer) => Promise<boolean>>(),
  tenantName: vi.fn<() => string | null>(),
};

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const USER = "6b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const STAFF = "5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d";
const LEASE = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const HASH = "pkce_5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b";
const ADDRESS = "invitee@example.test";

const SENDER = {
  apiKey: "re_fixture",
  fromEmail: "care@a.example.test",
  fromName: "Give Hope",
  replyTo: null,
  id: "sender",
  organization: "Give Hope",
};

const INVITATION = {
  selector: "i".repeat(43),
  verifier: "v".repeat(43),
};

const DAY = 24 * 60 * 60;

const inDays = (days: number) =>
  new Date(Date.now() + days * DAY * 1000).toISOString();

const submitInvitation = vi.fn(issueInvitationLink);

const deliver = (
  overrides: Partial<Parameters<typeof dispatchInvitationLink>[0]> = {},
) =>
  dispatchInvitationLink(
    {
      tenantId: TENANT,
      inviterId: STAFF,
      email: ADDRESS,
      role: "staff",
      invitation: { ...INVITATION, expiresAt: inDays(3) },
      visitor: "198.51.100.23",
      sender: SENDER,
      ...overrides,
    },
    {
      refuseAuthMail: h.refuse,
      deliverAuthMail: h.deliver,
      admitLinkRecipient: h.admit,
      issueInvitationLink: submitInvitation,
    },
  );

const refusal = (reason: "suppressed" | "do_not_contact") => ({
  status: "suppressed" as const,
  called: false,
  errorCode: reason,
  consent: { allowed: false, reason },
});

const logs: string[] = [];

const bytes = z
  .string()
  .regex(/^\\x(?:[a-f0-9]{2})+$/u)
  .transform((value) => Buffer.from(value.slice(2), "hex"));

const account = z.strictObject({ p_account: z.string() });
const lease = account.extend({ p_token: z.string() });

async function rpcResponse(result: Promise<unknown>) {
  let value: unknown;

  try {
    value = await result;
  } catch {
    return Response.json({ message: "Store unavailable" }, { status: 400 });
  }

  return Response.json(value);
}

async function protectedLink(request: Request) {
  const body: unknown = await request.json();

  switch (request.url) {
    case "https://sender.example.test/rest/v1/rpc/take_link_issuance_lease": {
      return await rpcResponse(h.lease(account.parse(body).p_account));
    }

    case "https://sender.example.test/rest/v1/rpc/extend_link_issuance_lease": {
      const args = lease.extend({ p_seconds: z.literal(300) }).parse(body);

      return await rpcResponse(
        h.extend(args.p_account, args.p_token, args.p_seconds),
      );
    }

    case "https://sender.example.test/rest/v1/rpc/release_link_issuance_lease": {
      const args = lease.parse(body);
      await h.release(args.p_account, args.p_token);

      return new Response(null, { status: 204 });
    }

    case "https://sender.example.test/rest/v1/rpc/end_unsent_protected_link": {
      const args = z
        .strictObject({ p_selector: z.string(), p_verifier_digest: bytes })
        .parse(body);

      return await rpcResponse(
        h
          .end(args.p_selector, args.p_verifier_digest)
          .then((ended) => ({ ended })),
      );
    }

    case "https://sender.example.test/rest/v1/rpc/issue_invitation_link": {
      const args = z
        .strictObject({
          p_surface: z.enum(["missionary", "staff"]),
          p_recipient_user_id: z.string().nullable(),
          p_recipient_email: z.string(),
          p_invitation_selector: z.string(),
          p_selector: z.string(),
          p_verifier_digest: bytes,
          p_sealed_credential: bytes,
          p_lifetime_seconds: z.number().int(),
        })
        .parse(body);

      const issued = h.issue({
        surface: args.p_surface,
        recipientUserId: args.p_recipient_user_id,
        recipientEmail: args.p_recipient_email,
        invitationSelector: args.p_invitation_selector,
        selector: args.p_selector,
        verifierDigest: args.p_verifier_digest,
        sealedCredential: args.p_sealed_credential,
        lifetimeSeconds: args.p_lifetime_seconds,
      });

      return await rpcResponse(
        issued.then((value) =>
          value
            ? { issued: true, host: value.host, expires_at: value.expiresAt }
            : { issued: false },
        ),
      );
    }

    default: {
      throw new Error("Unexpected protected link request");
    }
  }
}

beforeEach(() => {
  vi.stubEnv("RESEND_ENCRYPTION_KEY", "fixture-encryption-key");
  vi.stubEnv("SUPABASE_SECRET_KEY", "fixture-provider-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://issuer.example.test");
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(input, init);

      if (
        request.method === "GET" &&
        request.headers.get("authorization") === "Bearer fixture-sender-key" &&
        request.url ===
          `https://sender.example.test/rest/v1/tenants?select=name&id=eq.${TENANT}`
      ) {
        const name = h.tenantName();

        return name === "unavailable"
          ? Response.json({ message: "Down" }, { status: 400 })
          : Response.json(name === null ? [] : [{ name }]);
      }

      if (
        request.method === "POST" &&
        request.headers.get("apikey") === "fixture-sender-key" &&
        request.headers.get("authorization") === "Bearer fixture-sender-key"
      ) {
        if (
          request.url !==
          "https://sender.example.test/rest/v1/rpc/mail_read_tenant_sender"
        ) {
          return await protectedLink(request);
        }

        const { p_tenant_id: tenantId } = z
          .strictObject({ p_tenant_id: z.string() })
          .parse(await request.json());

        const sender = await h
          .sender(tenantId)
          .catch(() => "unavailable" as const);

        if (sender === "unavailable") {
          return Response.json(
            { message: "Sender unavailable" },
            { status: 400 },
          );
        }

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
        request.method !== "POST" ||
        request.headers.get("apikey") !== "fixture-provider-key" ||
        request.headers.get("authorization") !==
          "Bearer fixture-provider-key" ||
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
    }),
  );
  logs.length = 0;

  for (const fn of Object.values(h)) {
    fn.mockReset();
  }

  h.admit.mockResolvedValue(true);
  h.refuse.mockResolvedValue(null);
  h.lease.mockResolvedValue(LEASE);
  h.extend.mockResolvedValue(true);
  h.release.mockResolvedValue(undefined);
  h.token.mockResolvedValue({
    userId: USER,
    email: providerAddress(ADDRESS),
    tokenHash: HASH,
    verificationType: "recovery",
  });
  h.issue.mockResolvedValue({ host: "a.example.test", expiresAt: inDays(3) });
  h.deliver.mockResolvedValue({
    status: "sent",
    called: true,
    consent: { reason: null },
  });
  h.end.mockResolvedValue(true);

  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
  }
});

afterEach(() => {
  const results = vi.mocked(fetch).mock.settledResults;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  assert.deepEqual(unexpected.splice(0), []);
  assert.deepEqual(
    results.filter((result) => result.type !== "fulfilled"),
    [],
  );
});

test("uses the dispatch identity and frozen Core invite address for queued Members mail", async () => {
  const id = crypto.randomUUID();
  await expect(
    deliver({ dispatch: { id, host: "a.example.test" } }),
  ).resolves.toBe("sent");
  expect(h.deliver.mock.calls[0]?.[0].requestId).toBe(id);

  const delivery = h.deliver.mock.calls[0];
  assert.isDefined(delivery);
  const match = /https?:\/\/[^\s]+/u.exec(delivery[1].text);
  assert.isNotNull(match);
  const url = new URL(match[0]);

  expect(url.pathname).toMatch(/\/invite\/[A-Za-z0-9_-]{43}$/);
  expect(url.hash.startsWith("#v1.")).toBe(true);
});

test("does not submit a dispatched invitation when its Core mapping has moved", async () => {
  await expect(
    deliver({
      dispatch: { id: crypto.randomUUID(), host: "other.example.test" },
    }),
  ).resolves.toBe("unavailable");
  expect(h.deliver).not.toHaveBeenCalled();
});

describe("AL-2671 N4 2b (invariants 5, 7 and 12), through the mail gateway (AL-2681 P3b-2a): mailing an invitation on the organization's name", () => {
  it("answers unavailable for a Unicode recipient domain before issuing an invitation link", async () => {
    await expect(deliver({ email: "reader@bücher.de" })).resolves.toBe(
      "unavailable",
    );
    expect(h.refuse).not.toHaveBeenCalled();
    expect(h.issue).not.toHaveBeenCalled();
    expect(h.deliver).not.toHaveBeenCalled();
  });

  it("asks the store whether to refuse before anything is admitted or issued, then mails through it a doorway link sealed to the invitation, as one typed record naming the inviting staff member", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    await expect(deliver()).resolves.toBe("sent");
    const firstCall = h.refuse.mock.calls[0];
    assert.isDefined(firstCall);
    const [asked] = firstCall;
    const { requestId, ...envelope } = asked;
    expect(requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(envelope).toEqual({
      tenantId: TENANT,
      purpose: "auth_invitation",
      recipient: { kind: "typed", id: STAFF, email: ADDRESS },
    });
    const callOrder = h.refuse.mock.invocationCallOrder[0];
    assert.isDefined(callOrder);
    const callOrder1 = h.admit.mock.invocationCallOrder[0];
    assert.isDefined(callOrder1);
    expect(callOrder).toBeLessThan(callOrder1);
    expect(h.admit).toHaveBeenCalledWith(
      { invitation: INVITATION.selector },
      "staff",
      "invitation",
      ADDRESS,
    );
    const callOrder2 = h.admit.mock.invocationCallOrder[0];
    assert.isDefined(callOrder2);
    const callOrder3 = h.token.mock.invocationCallOrder[0];
    assert.isDefined(callOrder3);
    expect(callOrder2).toBeLessThan(callOrder3);
    expect(h.token).toHaveBeenCalledWith("signup", ADDRESS, "198.51.100.23");
    const firstCall1 = h.issue.mock.calls[0];
    assert.isDefined(firstCall1);
    const issued = firstCall1[0];
    expect(issued).not.toHaveProperty("nameGeneration");
    const [submission] = submitInvitation.mock.calls;
    assert.isDefined(submission);
    expect(submission[0]).not.toHaveProperty("nameGeneration");
    expect(issued).toMatchObject({
      surface: "staff",
      recipientUserId: USER,
      recipientEmail: ADDRESS,
      invitationSelector: INVITATION.selector,
    });
    const firstCall2 = h.deliver.mock.calls[0];
    assert.isDefined(firstCall2);
    const [request, mail] = firstCall2;
    expect(request).toEqual(asked);
    const callOrder4 = h.extend.mock.invocationCallOrder[0];
    assert.isDefined(callOrder4);
    const callOrder5 = h.deliver.mock.invocationCallOrder[0];
    assert.isDefined(callOrder5);
    expect(callOrder4).toBeLessThan(callOrder5);
    expect(mail.subject).toBe("You’re invited to join Give Hope");
    const url = /open this link: (\S+)/.exec(mail.text)?.[1];
    assert.isDefined(url);
    expect(mail.html).toContain(`href="${url}"`);
    const parsed = new URL(url);
    expect(parsed.origin).toBe("https://a.example.test");
    expect(parsed.pathname).toBe(`/admin/auth/link/${issued.selector}`);
    const verifier = /^#v1\.([A-Za-z0-9_-]{43})$/.exec(parsed.hash)?.[1];
    assert.isDefined(verifier);
    expect(
      issued.verifierDigest.equals(verifierDigest(issued.selector, verifier)),
    ).toBe(true);

    const sealed = openWithVerifier(issued.sealedCredential, verifier, {
      tenantId: TENANT,
      nameGeneration: 0,
      surface: "staff",
      kind: "invitation",
      selector: issued.selector,
    });

    assert.isNotNull(sealed);
    expect(JSON.parse(sealed)).toEqual({
      ...INVITATION,
      email: ADDRESS,
    });
    expect(sealed).not.toContain(HASH);
    expect(JSON.stringify(request)).not.toContain(issued.selector);

    for (const line of logs) {
      expect(line).not.toContain(verifier);
      expect(line).not.toContain(INVITATION.verifier);
      expect(line).not.toContain(HASH);
    }
  });

  it("sends a missionary's invitation to the missionary workspace, and an address whose login is confirmed to the login it has, naming no recipient", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    h.token.mockResolvedValue(null);
    await expect(deliver({ role: "missionary" })).resolves.toBe("sent");
    const firstCall3 = h.issue.mock.calls[0];
    assert.isDefined(firstCall3);
    const issued = firstCall3[0];
    expect(issued).toMatchObject({
      surface: "missionary",
      recipientUserId: null,
    });

    const firstCall4 = h.deliver.mock.calls[0];
    assert.isDefined(firstCall4);

    const url = /open this link: (\S+)/.exec(firstCall4[1].text)?.[1];
    assert.isDefined(url);

    expect(new URL(url).pathname).toBe(
      `/missionary/auth/link/${issued.selector}`,
    );
  });

  it("lives as long as its invitation, at most seven days, and is not mailed when less than a minute is left", async () => {
    await deliver({ invitation: { ...INVITATION, expiresAt: inDays(3) } });
    const firstCall5 = h.issue.mock.calls[0];
    assert.isDefined(firstCall5);
    expect(firstCall5[0].lifetimeSeconds).toBeGreaterThan(3 * DAY - 60);
    const firstCall6 = h.issue.mock.calls[0];
    assert.isDefined(firstCall6);
    expect(firstCall6[0].lifetimeSeconds).toBeLessThanOrEqual(3 * DAY);
    await deliver({ invitation: { ...INVITATION, expiresAt: inDays(30) } });
    const secondCall = h.issue.mock.calls[1];
    assert.isDefined(secondCall);
    expect(secondCall[0].lifetimeSeconds).toBe(7 * DAY);
    h.token.mockClear();
    h.refuse.mockClear();
    await expect(
      deliver({
        invitation: {
          ...INVITATION,
          expiresAt: new Date(Date.now() + 30_000).toISOString(),
        },
      }),
    ).resolves.toBe("unavailable");
    expect(h.refuse).not.toHaveBeenCalled();
    expect(h.token).not.toHaveBeenCalled();
  });

  it.each(["do_not_contact", "suppressed"] as const)(
    "answers %s when the store refuses the address before issuance: no provider call, no link and no mail, so the invitation is left with no link",
    async (reason) => {
      h.refuse.mockResolvedValueOnce(refusal(reason));
      await expect(deliver()).resolves.toBe(reason);
      expect(h.admit).not.toHaveBeenCalled();
      expect(h.lease).not.toHaveBeenCalled();
      expect(h.token).not.toHaveBeenCalled();
      expect(h.issue).not.toHaveBeenCalled();
      expect(h.deliver).not.toHaveBeenCalled();
    },
  );

  it.each(["do_not_contact", "suppressed"] as const)(
    "answers %s when the refusal comes only at the send, after the link was issued",
    async (reason) => {
      h.deliver.mockResolvedValueOnce(refusal(reason));
      await expect(deliver()).resolves.toBe(reason);
      expect(h.issue).toHaveBeenCalledOnce();
    },
  );

  it("answers unavailable, calling the provider for nothing and mailing nothing, to an address not admitted or while another issuance holds the lease", async () => {
    const cases: (() => void)[] = [
      () => {
        h.admit.mockResolvedValueOnce(false);
      },
      () => {
        h.lease.mockResolvedValueOnce(null);
      },
    ];

    for (const arrange of cases) {
      arrange();
      await expect(deliver()).resolves.toBe("unavailable");
    }

    expect(h.token).not.toHaveBeenCalled();
    expect(h.issue).not.toHaveBeenCalled();
    expect(h.deliver).not.toHaveBeenCalled();
  });

  it("answers unavailable when the provider, the store or the send fails, or the mail is not answered, releases the lease whatever happens, and logs no address", async () => {
    h.token.mockResolvedValueOnce("unavailable");
    await expect(deliver()).resolves.toBe("unavailable");
    expect(h.issue).not.toHaveBeenCalled();

    for (const status of [
      "failed",
      "unknown",
      "submitting",
      "not_sent",
    ] as const) {
      h.deliver.mockResolvedValueOnce({
        status,
        called: true,
        consent: { reason: null },
      });
      await expect(deliver()).resolves.toBe("unavailable");
    }

    h.deliver.mockRejectedValueOnce(new Error(`no record for ${ADDRESS}`));
    await expect(deliver()).resolves.toBe("unavailable");
    h.issue.mockRejectedValueOnce(new Error("store down"));
    await expect(deliver()).resolves.toBe("unavailable");
    expect(h.release).toHaveBeenCalledTimes(7);

    for (const call of h.release.mock.calls) {
      expect(call).toEqual([ADDRESS, LEASE]);
    }

    h.refuse.mockRejectedValueOnce(new Error(`consent for ${ADDRESS}`));
    await expect(deliver()).resolves.toBe("unavailable");

    for (const line of logs) {
      expect(line).not.toContain(ADDRESS);
    }
  });

  describe("a link whose mail certainly did not go is ended in the same request (review of pull request 2993)", () => {
    const issuedLink = () => {
      const lastIssue = h.issue.mock.calls.at(-1);
      assert.isDefined(lastIssue);
      const issued = lastIssue[0];

      return [issued.selector, issued.verifierDigest];
    };

    it.each([
      ["suppressed at the send", refusal("suppressed"), "suppressed"],
      [
        "do_not_contact at the send",
        refusal("do_not_contact"),
        "do_not_contact",
      ],
      [
        "not_sent",
        { status: "not_sent", called: false, consent: { reason: null } },
        "unavailable",
      ],
      [
        "failed",
        { status: "failed", called: true, consent: { reason: null } },
        "unavailable",
      ],
    ] as const)(
      "%s: the link record is ended after the answer, and staff are told what they were told before",
      async (_label, mailed, told) => {
        h.deliver.mockResolvedValueOnce(mailed);
        await expect(deliver()).resolves.toBe(told);
        expect(h.end.mock.calls).toEqual([issuedLink()]);
        const callOrder6 = h.end.mock.invocationCallOrder[0];
        assert.isDefined(callOrder6);
        const callOrder7 = h.deliver.mock.invocationCallOrder[0];
        assert.isDefined(callOrder7);
        expect(callOrder6).toBeGreaterThan(callOrder7);
        expect(h.release).toHaveBeenCalledOnce();
      },
    );

    it.each<MailRecordStatus>(["submitting", "unknown", "pending", "sent"])(
      "keeps the link when the mail may have gone (%s)",
      async (status) => {
        h.deliver.mockResolvedValueOnce({
          status,
          called: true,
          consent: { reason: null },
        });
        await deliver();
        expect(h.end).not.toHaveBeenCalled();
      },
    );

    it("keeps the link when the send threw, since it may have gone", async () => {
      h.deliver.mockRejectedValueOnce(new Error("timeout"));
      await expect(deliver()).resolves.toBe("unavailable");
      expect(h.end).not.toHaveBeenCalled();
    });

    it("ends the link when the mail was never asked for: the lease was lost, or could not be stretched", async () => {
      h.extend.mockResolvedValueOnce(false);
      await expect(deliver()).resolves.toBe("unavailable");
      expect(h.end.mock.calls).toEqual([issuedLink()]);
      h.extend.mockRejectedValueOnce(new Error("store down"));
      await expect(deliver()).resolves.toBe("unavailable");
      expect(h.end).toHaveBeenCalledTimes(2);
      expect(h.end.mock.calls[1]).toEqual(issuedLink());
      expect(h.deliver).not.toHaveBeenCalled();
    });

    it("ends nothing when no link was issued", async () => {
      h.issue.mockResolvedValueOnce(null);
      await expect(deliver()).resolves.toBe("unavailable");
      expect(h.end).not.toHaveBeenCalled();
    });

    it.each([
      [
        "could not reach the guard",
        () => h.end.mockRejectedValueOnce(new Error("down")),
      ],
      ["found nothing to end", () => h.end.mockResolvedValueOnce(false)],
    ])(
      "reports an ending that %s with a countable code, and still tells staff what it would have told them",
      async (_label, arrange) => {
        arrange();
        h.deliver.mockResolvedValueOnce(refusal("suppressed"));
        await expect(deliver()).resolves.toBe("suppressed");
        expect(logs.join("\n")).toContain("invitation_link_not_ended");

        for (const line of logs) {
          expect(line).not.toContain(ADDRESS);
        }
      },
    );
  });

  it("answers staff the delivery and, when nothing was mailed, the reason, which is a fact of the organization's own records", () => {
    expect(deliveryOf("sent")).toEqual({ delivery: "mailed" });

    for (const reason of [
      "suppressed",
      "do_not_contact",
      "unavailable",
    ] as const) {
      expect(deliveryOf(reason)).toEqual({ delivery: "not-mailed", reason });
    }
  });
});

describe("AL-2671 N4 2b fix round F5 (ruling Q1), amended by N5 part 2: ready to invite before any row is written", () => {
  const asked = (host = "app.asymmetric.al") =>
    new Request(`https://${host}/api/admin/members/invitations`, {
      method: "POST",
      headers: { host },
    });

  beforeEach(() => {
    h.sender.mockReset().mockResolvedValue(SENDER);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ["unset", ""],
    ["set", "1"],
  ])(
    "is ready on Core's name with the organization's sender alone, with CORE_SERVE_UNDER_PATHS %s",
    async (_mode, paths) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", paths);
      await expect(
        readyToInvite(asked(), TENANT, "missionary"),
      ).resolves.toEqual({
        sender: SENDER,
      });
      expect(h.sender).toHaveBeenCalledWith(TENANT);
    },
  );

  it("refuses on an organization's name before it reads the sender", async () => {
    await expect(
      readyToInvite(asked("www.hope-mission.org"), TENANT, "staff"),
    ).resolves.toMatchObject({
      refusal: { status: 404, body: { code: "INVITATION_NOT_HERE" } },
    });
    expect(h.sender).not.toHaveBeenCalled();
  });

  it("refuses with the sender's own answers when the organization cannot send, or the records fail", async () => {
    h.sender.mockResolvedValueOnce(null);
    await expect(
      readyToInvite(asked(), TENANT, "staff"),
    ).resolves.toMatchObject({
      refusal: { status: 503, body: { code: "INVITATION_MAIL_UNAVAILABLE" } },
    });
    h.sender.mockRejectedValueOnce(new Error("down"));
    await expect(
      readyToInvite(asked(), TENANT, "staff"),
    ).resolves.toMatchObject({
      refusal: { status: 503, body: { code: "INVITATION_UNAVAILABLE" } },
    });
  });

  it("refuses while the organization's name cannot be read, and lets one without a name invite (FR-59)", async () => {
    h.sender.mockResolvedValue({ ...SENDER, fromName: null });
    h.tenantName.mockReturnValueOnce("unavailable");
    await expect(
      readyToInvite(asked(), TENANT, "staff"),
    ).resolves.toMatchObject({
      refusal: { status: 503, body: { code: "INVITATION_UNAVAILABLE" } },
    });

    for (const [name, organization] of [
      ["Hope Trust", "Hope Trust"],
      [null, null],
    ]) {
      h.tenantName.mockReturnValueOnce(name ?? null);
      await expect(
        readyToInvite(asked(), TENANT, "staff"),
      ).resolves.toMatchObject({ sender: { organization } });
    }
  });
});

describe("AL-2681 P3b-2a fix 2: an invitation is mailed to the address its login is created under", () => {
  it("checks and mails an address typed in mixed case as the lower-case address the identity provider creates the login under", async () => {
    await expect(deliver({ email: "Invitee@Example.TEST" })).resolves.toBe(
      "sent",
    );
    const firstCall7 = h.refuse.mock.calls[0];
    assert.isDefined(firstCall7);
    expect(firstCall7[0].recipient.email).toBe(ADDRESS);
    const firstCall8 = h.deliver.mock.calls[0];
    assert.isDefined(firstCall8);
    expect(firstCall8[0].recipient.email).toBe(ADDRESS);
  });
});
