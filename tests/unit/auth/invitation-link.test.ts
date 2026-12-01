import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  send: vi.fn(),
  token: vi.fn(),
  home: vi.fn(),
  admit: vi.fn(),
  issue: vi.fn(),
  suppressed: vi.fn(),
  lease: vi.fn(),
  extend: vi.fn(),
  release: vi.fn(),
  sender: vi.fn(),
}));

vi.mock("../../../packages/api/src/auth/auth-mail", async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  sendAuthMail: h.send,
  readAuthSender: h.sender,
}));
vi.mock("../../../packages/api/src/auth/auth-links", () => ({
  generateProviderToken: h.token,
}));
vi.mock("../../../packages/api/src/identity/protected-links", () => ({
  nameHomeGeneration: h.home,
  admitLinkRecipient: h.admit,
  issueInvitationLink: h.issue,
  takeLinkIssuanceLease: h.lease,
  extendLinkIssuanceLease: h.extend,
  releaseLinkIssuanceLease: h.release,
}));
vi.mock("../../../packages/api/src/identity/auth-mail-store", () => ({
  hasHardSuppression: h.suppressed,
}));

import {
  mailInvitationLink,
  readyToInvite,
} from "../../../packages/api/src/auth/invitation-link";
import {
  openWithVerifier,
  verifierDigest,
} from "../../../packages/api/src/auth/link-seal";

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const USER = "6b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const LEASE = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const HASH = "pkce_5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b";
const SENDER = {
  apiKey: "re_fixture",
  fromEmail: "care@a.example.test",
  fromName: "Give Hope",
  replyTo: null,
};
const INVITATION = {
  selector: "i".repeat(43),
  verifier: "v".repeat(43),
};
const DAY = 24 * 60 * 60;
const inDays = (days: number) =>
  new Date(Date.now() + days * DAY * 1000).toISOString();

const deliver = (
  overrides: Partial<Parameters<typeof mailInvitationLink>[0]> = {},
) =>
  mailInvitationLink({
    tenantId: TENANT,
    email: "invitee@example.test",
    role: "staff",
    invitation: { ...INVITATION, expiresAt: inDays(3) },
    visitor: "198.51.100.23",
    sender: SENDER,
    homeGeneration: 7,
    ...overrides,
  });

const logs: string[] = [];

beforeEach(() => {
  logs.length = 0;
  for (const fn of Object.values(h)) fn.mockReset();
  h.home.mockResolvedValue(7);
  h.admit.mockResolvedValue(true);
  h.suppressed.mockResolvedValue(false);
  h.lease.mockResolvedValue(LEASE);
  h.extend.mockResolvedValue(true);
  h.release.mockResolvedValue(undefined);
  h.token.mockResolvedValue({
    userId: USER,
    email: "invitee@example.test",
    tokenHash: HASH,
  });
  h.issue.mockResolvedValue({ host: "a.example.test", expiresAt: "x" });
  h.send.mockResolvedValue(true);
  for (const level of ["log", "info", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("AL-2671 N4 2b (invariants 5, 7 and 12): mailing an invitation on the organization's name", () => {
  it("admits the address on the stored home name of the invited surface before any provider call, and mails from the organization's sender a doorway link sealed to the invitation itself", async () => {
    expect(await deliver()).toBe("sent");
    expect(h.home).not.toHaveBeenCalled();
    expect(h.admit).toHaveBeenCalledWith(
      7,
      "staff",
      "invitation",
      "invitee@example.test",
    );
    expect(h.admit.mock.invocationCallOrder[0]!).toBeLessThan(
      h.token.mock.invocationCallOrder[0]!,
    );
    expect(h.token).toHaveBeenCalledWith(
      "signup",
      "invitee@example.test",
      "198.51.100.23",
    );
    const issued = h.issue.mock.calls[0]![0];
    expect(issued).toMatchObject({
      nameGeneration: 7,
      surface: "staff",
      recipientUserId: USER,
      recipientEmail: "invitee@example.test",
      invitationSelector: INVITATION.selector,
    });
    const [sender, to, mail, key] = h.send.mock.calls[0]!;
    expect(sender).toEqual(SENDER);
    expect(to).toBe("invitee@example.test");
    expect(key).toBe(`auth-link:${issued.selector}`);
    expect(mail.subject).toBe("You’re invited to join Give Hope");
    const url = /open this link: (\S+)/.exec(mail.text)![1]!;
    expect(mail.html).toContain(`href="${url}"`);
    const parsed = new URL(url);
    expect(parsed.origin).toBe("https://a.example.test");
    expect(parsed.pathname).toBe(`/admin/auth/link/${issued.selector}`);
    const verifier = /^#v1\.([A-Za-z0-9_-]{43})$/.exec(parsed.hash)![1]!;
    expect(
      issued.verifierDigest.equals(verifierDigest(issued.selector, verifier)),
    ).toBe(true);
    const sealed = openWithVerifier(issued.sealedCredential, verifier, {
      tenantId: TENANT,
      nameGeneration: 7,
      surface: "staff",
      kind: "invitation",
      selector: issued.selector,
    });
    expect(JSON.parse(sealed!)).toEqual({
      ...INVITATION,
      email: "invitee@example.test",
    });
    expect(sealed).not.toContain(HASH);
    for (const line of logs) {
      expect(line).not.toContain(verifier);
      expect(line).not.toContain(INVITATION.verifier);
      expect(line).not.toContain(HASH);
    }
  });

  it("sends a missionary's invitation to the missionary workspace, and an address whose login is confirmed to the login it has, naming no recipient", async () => {
    h.token.mockResolvedValue(null);
    expect(await deliver({ role: "missionary" })).toBe("sent");
    const issued = h.issue.mock.calls[0]![0];
    expect(issued).toMatchObject({
      surface: "missionary",
      recipientUserId: null,
    });
    const url = /open this link: (\S+)/.exec(
      h.send.mock.calls[0]![2].text,
    )![1]!;
    expect(new URL(url).pathname).toBe(
      `/missionary/auth/link/${issued.selector}`,
    );
  });

  it("lives as long as its invitation, at most seven days, and is not sent when less than a minute is left", async () => {
    await deliver({ invitation: { ...INVITATION, expiresAt: inDays(3) } });
    expect(h.issue.mock.calls[0]![0].lifetimeSeconds).toBeGreaterThan(
      3 * DAY - 60,
    );
    expect(h.issue.mock.calls[0]![0].lifetimeSeconds).toBeLessThanOrEqual(
      3 * DAY,
    );
    await deliver({ invitation: { ...INVITATION, expiresAt: inDays(30) } });
    expect(h.issue.mock.calls[1]![0].lifetimeSeconds).toBe(7 * DAY);
    h.token.mockClear();
    expect(
      await deliver({
        invitation: {
          ...INVITATION,
          expiresAt: new Date(Date.now() + 30_000).toISOString(),
        },
      }),
    ).toBe("not-sent");
    expect(h.token).not.toHaveBeenCalled();
  });

  it("calls the provider for nothing, issues nothing and mails nothing to a hard-suppressed address, to an address not admitted, or while another issuance holds the lease", async () => {
    const cases: Array<() => void> = [
      () => h.suppressed.mockResolvedValueOnce(true),
      () => h.admit.mockResolvedValueOnce(false),
      () => h.lease.mockResolvedValueOnce(null),
    ];
    for (const arrange of cases) {
      arrange();
      expect(await deliver()).toBe("not-sent");
    }
    expect(h.token).not.toHaveBeenCalled();
    expect(h.issue).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });

  it("answers unavailable when the provider or the send fails, and releases the lease whatever happens", async () => {
    h.token.mockResolvedValueOnce("unavailable");
    expect(await deliver()).toBe("unavailable");
    expect(h.issue).not.toHaveBeenCalled();
    h.send.mockResolvedValueOnce(false);
    expect(await deliver()).toBe("unavailable");
    h.issue.mockRejectedValueOnce(new Error("store down"));
    expect(await deliver()).toBe("unavailable");
    expect(h.release).toHaveBeenCalledTimes(3);
    for (const call of h.release.mock.calls)
      expect(call).toEqual(["invitee@example.test", LEASE]);
  });
});

describe("AL-2671 N4 2b fix round F5 (ruling Q1): ready to invite before any row is written", () => {
  const asked = (generation?: string) =>
    new Request("https://a.example.test/admin/api/admin/members/invitations", {
      method: "POST",
      headers: generation ? { "x-asym-name-generation": generation } : {},
    });

  beforeEach(() => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    h.sender.mockReset().mockResolvedValue(SENDER);
    h.home.mockReset().mockResolvedValue(7);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is ready with the organization's sender and the home name of the invited surface, read by the verified name's generation", async () => {
    expect(await readyToInvite(asked("9"), TENANT, "missionary")).toEqual({
      sender: SENDER,
      homeGeneration: 7,
    });
    expect(h.sender).toHaveBeenCalledWith(TENANT);
    expect(h.home).toHaveBeenCalledWith(9, "missionary");
    await readyToInvite(asked("9"), TENANT, "staff");
    expect(h.home).toHaveBeenLastCalledWith(9, "staff");
  });

  it("refuses a missionary invitation while the home is not active for missionaries, and a staff one while it is not ready for staff, each in its own words", async () => {
    h.home.mockResolvedValue(null);
    const missionary = await readyToInvite(asked("9"), TENANT, "missionary");
    expect(missionary).toMatchObject({
      refusal: { status: 409, body: { code: "INVITATION_HOME_NOT_READY" } },
    });
    const staff = await readyToInvite(asked("9"), TENANT, "staff");
    expect(staff).toMatchObject({
      refusal: { status: 409, body: { code: "INVITATION_HOME_NOT_READY" } },
    });
    const words = (answer: unknown) =>
      (answer as { refusal: { body: { error: string } } }).refusal.body.error;
    expect(words(missionary)).toMatch(/missionar/i);
    expect(words(staff)).toMatch(/staff/i);
    expect(words(missionary)).not.toBe(words(staff));
  });

  it("refuses with the sender's own answers when the organization cannot send, and as unavailable without a verified name or when the records fail", async () => {
    h.sender.mockResolvedValueOnce(null);
    expect(await readyToInvite(asked("9"), TENANT, "staff")).toMatchObject({
      refusal: { status: 503, body: { code: "INVITATION_MAIL_UNAVAILABLE" } },
    });
    h.sender.mockRejectedValueOnce(new Error("down"));
    expect(await readyToInvite(asked("9"), TENANT, "staff")).toMatchObject({
      refusal: { status: 503, body: { code: "INVITATION_UNAVAILABLE" } },
    });
    expect(await readyToInvite(asked(), TENANT, "staff")).toMatchObject({
      refusal: { status: 503, body: { code: "INVITATION_UNAVAILABLE" } },
    });
    h.home.mockRejectedValueOnce(new Error("down"));
    expect(await readyToInvite(asked("9"), TENANT, "staff")).toMatchObject({
      refusal: { status: 503, body: { code: "INVITATION_UNAVAILABLE" } },
    });
  });
});
