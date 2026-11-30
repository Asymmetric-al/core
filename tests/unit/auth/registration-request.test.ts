import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  after: [] as Array<() => Promise<void> | void>,
  sender: vi.fn(),
  send: vi.fn(),
  token: vi.fn(),
  issue: vi.fn(),
  take: vi.fn(),
  suppressed: vi.fn(),
  admit: vi.fn(),
  admitRecovery: vi.fn(),
  lease: vi.fn(),
  extend: vi.fn(),
  release: vi.fn(),
}));

vi.mock("next/server", async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  after: (task: () => Promise<void>) => {
    h.after.push(task);
  },
}));
vi.mock("../../../packages/api/src/auth/auth-mail", async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  readAuthSender: h.sender,
  sendAuthMail: h.send,
}));
vi.mock("../../../packages/api/src/auth/auth-links", () => ({
  generateProviderToken: h.token,
}));
vi.mock("../../../packages/api/src/identity/protected-links", () => ({
  issueProtectedLink: h.issue,
  takeLinkIssuance: h.take,
  admitLinkRecipient: h.admit,
  admitRecoveryRecipient: h.admitRecovery,
  takeLinkIssuanceLease: h.lease,
  releaseLinkIssuanceLease: h.release,
  extendLinkIssuanceLease: h.extend,
}));
vi.mock("../../../packages/api/src/identity/auth-mail-store", () => ({
  hasHardSuppression: h.suppressed,
}));

import {
  openWithVerifier,
  verifierDigest,
} from "../../../packages/api/src/auth/link-seal";
import {
  POST,
  REGISTRATION_SENT,
} from "../../../packages/api/src/auth/registration-request";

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
const TYPED = "a password typed before any press";

function ask(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("https://request-host.example.test/api/auth/registration", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-asym-name-tenant": TENANT,
        "x-asym-name-generation": "7",
        "x-forwarded-for": "198.51.100.23",
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  );
}

async function settle() {
  while (h.after.length) await h.after.shift()!();
}

const logs: string[] = [];

beforeEach(() => {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "");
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
    h.admitRecovery,
    h.lease,
    h.release,
    h.extend,
  ])
    fn.mockReset();
  h.extend.mockResolvedValue(true);
  h.admit.mockResolvedValue(true);
  h.lease.mockResolvedValue(LEASE);
  h.release.mockResolvedValue(undefined);
  h.sender.mockResolvedValue(SENDER);
  h.take.mockResolvedValue(true);
  h.suppressed.mockResolvedValue(false);
  h.send.mockResolvedValue(true);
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

describe("AL-2671 N4 2b (ruling D4): asking to register on the organization's name", () => {
  it("is not there with the switch off, nor on any surface but the donor's", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    expect((await ask({ email: "new@example.test" })).status).toBe(404);
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    for (const base of ["/admin", "/missionary"]) {
      vi.stubEnv("CORE_APP_BASE_PATH", base);
      expect((await ask({ email: "new@example.test" })).status).toBe(404);
    }
    await settle();
    expect(h.sender).not.toHaveBeenCalled();
    expect(h.token).not.toHaveBeenCalled();
  });

  it("answers a new, an unconfirmed, a confirmed, a suppressed and a limited address with one body and status, before any work that depends on the address", async () => {
    h.token
      .mockResolvedValueOnce({
        userId: USER,
        email: "new@example.test",
        tokenHash: HASH,
      })
      .mockResolvedValueOnce({
        userId: USER,
        email: "unconfirmed@example.test",
        tokenHash: HASH,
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
    expect(JSON.parse(answers[0]!.body)).toEqual(REGISTRATION_SENT);
    expect(answers[0]!.status).toBe(200);
    await settle();
    expect(h.send).toHaveBeenCalledTimes(2);
  });

  it("admits the address as a registration on the donor surface before any provider call, then asks the provider for a sign-up token, never with anything the visitor typed but the address", async () => {
    h.token.mockResolvedValue({
      userId: USER,
      email: "new@example.test",
      tokenHash: HASH,
    });
    await ask({
      email: "new@example.test",
      password: TYPED,
      firstName: "Typed",
    });
    await settle();
    expect(h.admit).toHaveBeenCalledWith(
      7,
      "donor_account",
      "registration",
      "new@example.test",
    );
    expect(h.admitRecovery).not.toHaveBeenCalled();
    expect(h.admit.mock.invocationCallOrder[0]!).toBeLessThan(
      h.token.mock.invocationCallOrder[0]!,
    );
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

  it("sends from the organization's sender a registration doorway link on the stored name, sealed to the sign-up token, with the verifier only in the fragment", async () => {
    h.token.mockResolvedValue({
      userId: USER,
      email: "new@example.test",
      tokenHash: HASH,
    });
    await ask({ email: "new@example.test" });
    await settle();
    const issued = h.issue.mock.calls[0]![0];
    expect(issued).toMatchObject({
      nameGeneration: 7,
      surface: "donor_account",
      kind: "registration",
      recipientUserId: USER,
      recipientEmail: "new@example.test",
      lifetimeSeconds: 1800,
    });
    const [sender, to, mail, key] = h.send.mock.calls[0]!;
    expect(sender).toEqual(SENDER);
    expect(to).toBe("new@example.test");
    expect(key).toBe(`auth-link:${issued.selector}`);
    expect(mail.subject).toBe("Finish creating your account");
    const url = /open this link: (\S+)/.exec(mail.text)![1]!;
    expect(mail.html).toContain(`href="${url}"`);
    const parsed = new URL(url);
    expect(parsed.origin).toBe("https://a.example.test");
    expect(parsed.pathname).toBe(`/auth/link/${issued.selector}`);
    expect(parsed.search).toBe("");
    const verifier = /^#v1\.([A-Za-z0-9_-]{43})$/.exec(parsed.hash)![1]!;
    expect(
      issued.verifierDigest.equals(verifierDigest(issued.selector, verifier)),
    ).toBe(true);
    expect(
      openWithVerifier(issued.sealedCredential, verifier, {
        tenantId: TENANT,
        nameGeneration: 7,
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

  it("issues nothing when the organization has no ready sender, and answers every address alike", async () => {
    h.sender.mockResolvedValue(null);
    const first = await ask({ email: "new@example.test" });
    const second = await ask({ email: "confirmed@example.test" });
    expect(first.status).toBe(503);
    expect(await first.json()).toMatchObject({
      code: "REGISTRATION_MAIL_UNAVAILABLE",
    });
    expect(await second.json()).toMatchObject({
      code: "REGISTRATION_MAIL_UNAVAILABLE",
    });
    await settle();
    expect(h.token).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });

  it("refuses a body without an address with its own code, and holds the lease around the provider call and the send", async () => {
    const refused = await ask({ password: TYPED });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({
      code: "REGISTRATION_INVALID",
    });
    h.token.mockResolvedValue({
      userId: USER,
      email: "new@example.test",
      tokenHash: HASH,
    });
    await ask({ email: "new@example.test" });
    await settle();
    expect(h.lease).toHaveBeenCalledWith("new@example.test");
    expect(h.extend).toHaveBeenCalledWith("new@example.test", LEASE, 300);
    expect(h.release).toHaveBeenCalledWith("new@example.test", LEASE);
  });
});
