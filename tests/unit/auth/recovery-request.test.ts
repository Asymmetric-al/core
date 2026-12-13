import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mailedLinkBody } from "../../../packages/api/src/auth/link-request";

const h = vi.hoisted(() => ({
  after: [] as Array<() => Promise<void> | void>,
  sender: vi.fn(),
  send: vi.fn(),
  token: vi.fn(),
  issue: vi.fn(),
  take: vi.fn(),
  suppressed: vi.fn(),
  consent: vi.fn(),
  deliver: vi.fn(),
  admit: vi.fn(),
  lease: vi.fn(),
  extend: vi.fn(),
  release: vi.fn(),
  entry: vi.fn(),
  sole: vi.fn(),
  end: vi.fn(),
}));

vi.mock("next/server", async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  after: (task: () => Promise<void>) => {
    h.after.push(task);
  },
}));

vi.mock("../../../packages/api/src/auth/website-hand-off", () => ({
  readEntrySite: h.entry,
}));

vi.mock("../../../packages/api/src/auth/auth-mail", async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  readAuthSender: h.sender,
}));

vi.mock("../../../packages/api/src/auth/auth-links", () => ({
  generateProviderToken: h.token,
}));

vi.mock("../../../packages/api/src/identity/protected-links", () => ({
  issueProtectedLink: h.issue,
  takeLinkIssuance: h.take,
  admitLinkRecipient: h.admit,
  takeLinkIssuanceLease: h.lease,
  releaseLinkIssuanceLease: h.release,
  extendLinkIssuanceLease: h.extend,
  readSoleRecoveryAssignment: h.sole,
  endUnsentProtectedLink: h.end,
}));

vi.mock("../../../packages/api/src/identity/auth-mail-store", () => ({
  authMailConsent: h.consent,
  deliverAuthMail: h.deliver,
}));

import {
  openWithVerifier,
  verifierDigest,
} from "../../../packages/api/src/auth/link-seal";
import {
  POST,
  RECOVERY_SENT,
} from "../../../packages/api/src/auth/recovery-request";

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const USER = "6b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";

const SENDER = {
  apiKey: "re_fixture",
  fromEmail: "care@a.example.test",
  fromName: "Give Hope",
  replyTo: null,
};

const HASH = "pkce_5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b";
const LEASE = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const MEMBERSHIP = "b0b0b0b0-0000-4000-8000-0000000000b1";

function ask(email: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("https://app.asymmetric.al/admin/api/auth/recovery", {
      method: "POST",
      headers: {
        host: "app.asymmetric.al",
        "content-type": "application/json",
        "x-asym-role-class": "staff",
        "x-asym-front-visitor": "198.51.100.23",
        ...headers,
      },
      body: JSON.stringify({ email }),
    }),
  );
}

async function settle() {
  while (h.after.length) await h.after.shift()!();
}

const logs: string[] = [];

beforeEach(() => {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  h.after.length = 0;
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
    h.entry,
    h.sole,
    h.end,
  ])
    fn.mockReset();
  h.end.mockResolvedValue(true);
  h.entry.mockResolvedValue(null);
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
  h.deliver.mockImplementation(async (request: unknown, mail: unknown) => ({
    status: (await h.send(request, mail)) ? "sent" : "failed",
  }));
  h.issue.mockResolvedValue({ host: "a.example.test", expiresAt: "x" });

  for (const level of ["log", "info", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("AL-2671 N4 2a, amended by N5 part 2: asking for a recovery link on Core's name, for the one organization of the address's live assignment", () => {
  it("answers known, unknown and unconfirmed addresses with one body and status before any work that depends on the address", async () => {
    h.token
      .mockResolvedValueOnce({
        userId: USER,
        email: "known@example.test",
        tokenHash: HASH,
      })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        userId: USER,
        email: "unconfirmed@example.test",
        tokenHash: HASH,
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
    expect(JSON.parse(answers[0]!.body)).toEqual(RECOVERY_SENT);
    await settle();
    expect(h.token).toHaveBeenCalledTimes(3);
  });

  it("issues nothing and sends nothing when the organization has no ready sender, with the same answer as a sent link", async () => {
    h.sender.mockResolvedValue(null);
    const first = await ask("known@example.test");
    const second = await ask("nobody@example.test");
    expect(first.status).toBe(200);
    expect(await first.text()).toBe(await second.text());
    await settle();
    expect(h.token).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });

  it("sends from the organization's sender a doorway link whose origin is the stored Core host's, never the request's host, with the verifier only in the fragment", async () => {
    h.token.mockResolvedValue({
      userId: USER,
      email: "known@example.test",
      tokenHash: HASH,
    });
    await ask("Known@Example.test");
    await settle();
    const issued = h.issue.mock.calls[0]![0];
    expect(issued).not.toHaveProperty("nameGeneration");
    expect(issued).toMatchObject({
      anchor: { membership: MEMBERSHIP },
      surface: "staff",
      kind: "recovery",
      recipientUserId: USER,
      recipientEmail: "known@example.test",
      lifetimeSeconds: 1800,
    });
    const [request, mail] = h.send.mock.calls[0]!;
    expect(request).toEqual({
      tenantId: TENANT,
      purpose: "auth_recovery",
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      recipient: { kind: "login", id: USER, email: "known@example.test" },
    });
    expect(JSON.stringify(request)).not.toContain(issued.selector);
    expect(mail.subject).toBe("Reset your password");
    const url = /https:\/\/[^\s"<]+/.exec(mail.text)![0];
    const parsed = new URL(url);
    expect(parsed.origin).toBe("https://a.example.test");
    expect(parsed.pathname).toBe(`/admin/auth/link/${issued.selector}`);
    expect(parsed.search).toBe("");
    const verifier = /^#v1\.([A-Za-z0-9_-]{43})$/.exec(parsed.hash)![1]!;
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
    expect(await limited.text()).toBe(await suppressed.text());
  });

  it("asks consent and mails under the organization the server chose, whatever organization the request names", async () => {
    const other = "9e9e9e9e-0000-4000-8000-000000000009";
    h.token.mockResolvedValue({
      userId: USER,
      email: "known@example.test",
      tokenHash: HASH,
    });
    await POST(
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
    expect(h.consent.mock.calls[0]![0].tenantId).toBe(TENANT);
    expect(h.deliver.mock.calls[0]![0].tenantId).toBe(TENANT);
    expect(JSON.stringify(h.deliver.mock.calls)).not.toContain(other);
  });

  it("logs no address when the store cannot answer, before or after the link is issued", async () => {
    h.token.mockResolvedValue({
      userId: USER,
      email: "known@example.test",
      tokenHash: HASH,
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

    for (const line of logs) expect(line).not.toContain("known@example.test");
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
      email: "member@example.test",
      tokenHash: HASH,
    });
    const admitted = await ask("member@example.test");
    await settle();
    expect(h.token).toHaveBeenCalledOnce();
    expect(await refused.text()).toBe(await admitted.text());
    expect(refused.status).toBe(admitted.status);
  });

  it("holds the login's issuance lease from before the provider call until the mail is sent, releases it whatever happens, and calls the provider for nothing while another issuance holds it (fix round F6)", async () => {
    h.token.mockResolvedValue({
      userId: USER,
      email: "known@example.test",
      tokenHash: HASH,
    });
    await ask("known@example.test");
    await settle();
    expect(h.lease).toHaveBeenCalledWith("known@example.test");
    expect(h.release).toHaveBeenCalledWith("known@example.test", LEASE);
    expect(h.lease.mock.invocationCallOrder[0]!).toBeLessThan(
      h.token.mock.invocationCallOrder[0]!,
    );
    expect(h.send.mock.invocationCallOrder[0]!).toBeLessThan(
      h.release.mock.invocationCallOrder[0]!,
    );

    h.token.mockReset();
    h.release.mockReset();
    h.lease.mockResolvedValue(null);
    await ask("known@example.test");
    await settle();
    expect(h.token).not.toHaveBeenCalled();
    expect(h.release).not.toHaveBeenCalled();

    h.lease.mockResolvedValue(LEASE);
    h.token.mockRejectedValue(new Error("provider down"));
    await ask("known@example.test");
    await settle();
    expect(h.release).toHaveBeenCalledWith("known@example.test", LEASE);
  });

  it("extends the lease to cover the send just before sending, and sends nothing once the lease is lost (issue 2877 item 23)", async () => {
    h.token.mockResolvedValue({
      userId: USER,
      email: "known@example.test",
      tokenHash: HASH,
    });
    await ask("known@example.test");
    await settle();
    expect(h.extend).toHaveBeenCalledWith("known@example.test", LEASE, 300);
    expect(h.issue.mock.invocationCallOrder[0]!).toBeLessThan(
      h.extend.mock.invocationCallOrder[0]!,
    );
    expect(h.extend.mock.invocationCallOrder[0]!).toBeLessThan(
      h.send.mock.invocationCallOrder[0]!,
    );

    h.send.mockClear();
    h.release.mockClear();
    h.extend.mockResolvedValue(false);
    await ask("known@example.test");
    await settle();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.release).toHaveBeenCalledWith("known@example.test", LEASE);
  });

  it("answers that it cannot send a link right now, before scheduling anything, when the request carries no client address (fix round F6)", async () => {
    const response = await POST(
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
    expect(await response.json()).toMatchObject({
      ok: false,
      code: "RECOVERY_UNAVAILABLE",
    });
    expect(h.after).toHaveLength(0);
  });

  it("is not served on an organization's name, in either routing mode", async () => {
    for (const paths of ["", "1"]) {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", paths);

      const response = await ask("known@example.test", {
        host: "www.hope-mission.org",
      });

      expect(response.status).toBe(404);
    }

    expect(h.after).toHaveLength(0);
  });

  describe("a recovery link whose mail certainly did not go is ended in the same request (review of pull request 2993)", () => {
    beforeEach(() => {
      h.token.mockResolvedValue({
        userId: USER,
        email: "known@example.test",
        tokenHash: HASH,
      });
    });

    const issuedLink = () => {
      const issued = h.issue.mock.calls.at(-1)![0];

      return [issued.selector, issued.verifierDigest];
    };

    it("ends the issued link when its pre-delivery selector lookup fails", async () => {
      const { deliverAuthMail } = await vi.importActual<
        typeof import("../../../packages/api/src/identity/auth-mail-store")
      >("../../../packages/api/src/identity/auth-mail-store");

      const db = await import("@asym/database/supabase/admin");

      const lookup = vi.fn(async (name: string) => {
        expect(name).toBe("mail_link_source_id");

        return { data: null, error: { message: "unavailable" } };
      });

      const admin = vi
        .spyOn(db, "getAdminClient")
        .mockReturnValue({ client: { rpc: lookup }, error: null } as never);

      try {
        h.deliver.mockImplementationOnce(deliverAuthMail);
        await ask("known@example.test");
        await settle();
        expect(lookup).toHaveBeenCalledTimes(1);
        expect(h.end.mock.calls).toEqual([issuedLink()]);
        expect(h.send).not.toHaveBeenCalled();
      } finally {
        admin.mockRestore();
      }
    });

    it("rethrows 42501 mail_anchor_not_found from deliverAuthMail while returning mail_source_unavailable on transient lookup errors", async () => {
      const { deliverAuthMail } = await vi.importActual<
        typeof import("../../../packages/api/src/identity/auth-mail-store")
      >("../../../packages/api/src/identity/auth-mail-store");

      const db = await import("@asym/database/supabase/admin");

      const lookup = vi
        .fn()
        .mockResolvedValueOnce({ data: null, error: null })
        .mockResolvedValueOnce({
          data: null,
          error: { message: "unavailable" },
        });

      const admin = vi
        .spyOn(db, "getAdminClient")
        .mockReturnValue({ client: { rpc: lookup }, error: null } as never);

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

      try {
        await expect(
          deliverAuthMail(request, mail, { selector: "missing-or-other-org" }),
        ).rejects.toMatchObject({
          code: "42501",
          message: "mail_anchor_not_found",
        });
        await expect(
          deliverAuthMail(request, mail, { selector: "transient-failure" }),
        ).resolves.toMatchObject({
          status: "not_sent",
          errorCode: "mail_source_unavailable",
        });
      } finally {
        admin.mockRestore();
      }
    });
    it.each(["suppressed", "not_sent", "failed"])(
      "ends the record after a %s answer, and the person is told what they were told before",
      async (status) => {
        h.deliver.mockResolvedValueOnce({ status });
        const response = await ask("known@example.test");
        await settle();
        expect(await response.json()).toEqual(RECOVERY_SENT);
        expect(h.end.mock.calls).toEqual([issuedLink()]);
        expect(h.end.mock.invocationCallOrder[0]!).toBeGreaterThan(
          h.deliver.mock.invocationCallOrder[0]!,
        );
      },
    );

    it.each(["submitting", "unknown", "pending", "sent"])(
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

      h.extend.mockRejectedValueOnce(new Error("store down"));
      await ask("known@example.test");
      await settle();
      expect(h.end).toHaveBeenCalledTimes(2);
      expect(h.end.mock.calls[1]).toEqual(issuedLink());
    });

    it("reports an ending that fails with a countable code and no address", async () => {
      h.end.mockRejectedValueOnce(new Error("down"));
      h.deliver.mockResolvedValueOnce({ status: "suppressed" });
      await ask("known@example.test");
      await settle();
      expect(logs.join("\n")).toContain("recovery_link_not_ended");

      for (const line of logs) expect(line).not.toContain("known@example.test");
    });
  });
});

describe("AL-2671 N4 2c item 40: the mailed-link body", () => {
  it("is parsed by its named schema: an object whose address is text, and nothing else", () => {
    expect(mailedLinkBody.safeParse({ email: "a@example.test" }).success).toBe(
      true,
    );

    for (const body of [["a@example.test"], "a@example.test", null, 7, {}])
      expect(mailedLinkBody.safeParse(body).success, JSON.stringify(body)).toBe(
        false,
      );
  });
});
