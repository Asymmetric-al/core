import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  after: [] as Array<() => Promise<void> | void>,
  person: null as { id: string; email: string } | null,
  check: vi.fn(),
  sender: vi.fn(),
  send: vi.fn(),
  take: vi.fn(),
  suppressed: vi.fn(),
  lease: vi.fn(),
  extend: vi.fn(),
  release: vi.fn(),
  issue: vi.fn(),
}));

vi.mock("next/server", async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  after: (task: () => Promise<void>) => {
    h.after.push(task);
  },
}));
vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () =>
        h.person
          ? { data: { user: h.person }, error: null }
          : {
              data: { user: null },
              error: { name: "AuthSessionMissingError", status: 400 },
            },
    },
  }),
}));
vi.mock("../../../packages/api/src/auth/password", async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  checkCurrentPassword: h.check,
}));
vi.mock("../../../packages/api/src/auth/auth-mail", async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  readAuthSender: h.sender,
  sendAuthMail: h.send,
}));
vi.mock("../../../packages/api/src/identity/protected-links", () => ({
  takeLinkIssuance: h.take,
  takeLinkIssuanceLease: h.lease,
  extendLinkIssuanceLease: h.extend,
  releaseLinkIssuanceLease: h.release,
  issueAddressChange: h.issue,
}));
vi.mock("../../../packages/api/src/identity/auth-mail-store", () => ({
  hasHardSuppression: h.suppressed,
}));

import {
  ADDRESS_CHANGE_CREDENTIAL,
  POST,
} from "../../../packages/api/src/auth/email-change-request";
import {
  openWithVerifier,
  verifierDigest,
} from "../../../packages/api/src/auth/link-seal";

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const USER = "6b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const LEASE = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const SENDER = {
  apiKey: "re_fixture",
  fromEmail: "care@a.example.test",
  fromName: "Give Hope",
  replyTo: null,
};
const CURRENT = "person@example.test";

function ask(
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return POST(
    new Request(
      "https://request-host.example.test/admin/api/auth/email-change",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-asym-name-tenant": TENANT,
          "x-asym-name-generation": "7",
          "x-asym-front-visitor": "198.51.100.23",
          ...headers,
        },
        body: JSON.stringify(body),
      },
    ),
  );
}

const change = (newEmail = "next@example.test") =>
  ask({ currentPassword: "the current phrase", newEmail });

async function runAfter() {
  for (const task of h.after.splice(0)) await task();
}

beforeEach(() => {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  h.after.length = 0;
  h.person = { id: USER, email: CURRENT };
  for (const fn of [
    h.check,
    h.sender,
    h.send,
    h.take,
    h.suppressed,
    h.lease,
    h.extend,
    h.release,
    h.issue,
  ])
    fn.mockReset();
  h.check.mockResolvedValue(null);
  h.sender.mockResolvedValue(SENDER);
  h.send.mockResolvedValue(true);
  h.take.mockResolvedValue(true);
  h.suppressed.mockResolvedValue(false);
  h.lease.mockResolvedValue(LEASE);
  h.extend.mockResolvedValue(true);
  h.release.mockResolvedValue(undefined);
  h.issue.mockResolvedValue({ host: "a.example.test", expiresAt: "x" });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("AL-2671 N4 2c (ruling D3): asking to change a login's sign-in e-mail", () => {
  it("answers 404 and does nothing with the switch off (guard)", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    const response = await change();
    expect(response.status).toBe(404);
    expect(h.check).not.toHaveBeenCalled();
    expect(h.after).toEqual([]);
  });

  it("refuses a body of the wrong shape (400) and a signed-out request (401) before any password is checked", async () => {
    for (const body of [
      {},
      { newEmail: "next@example.test" },
      { currentPassword: "x", newEmail: "not an address" },
      ["next@example.test"],
    ]) {
      const response = await ask(body);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    h.person = null;
    expect((await change()).status).toBe(401);
    expect(h.check).not.toHaveBeenCalled();
    expect(h.after).toEqual([]);
  });

  it("refuses the person's own address, in any case, before any password is checked", async () => {
    const response = await change(CURRENT.toUpperCase());
    expect(response.status).toBe(400);
    expect(((await response.json()) as { code: string }).code).toBe(
      "EMAIL_CHANGE_SAME",
    );
    expect(h.check).not.toHaveBeenCalled();
  });

  it("asks PR 1's current-password check and issues nothing when it refuses", async () => {
    h.check.mockResolvedValue({
      status: 403,
      code: "CURRENT_PASSWORD_REFUSED",
      error: "That isn’t your current password.",
    });
    const response = await change();
    expect(response.status).toBe(403);
    expect(((await response.json()) as { code: string }).code).toBe(
      "CURRENT_PASSWORD_REFUSED",
    );
    expect(h.check).toHaveBeenCalledWith(
      expect.any(Request),
      USER,
      CURRENT,
      "the current phrase",
    );
    expect(h.after).toEqual([]);
  });

  it("answers alike in body whether or not the new address already has a login, issuing nothing before the answer (rule 4)", async () => {
    const first = await change("free@example.test");
    const second = await change("someone-else@example.test");
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await first.text()).toBe(await second.text());
    expect(h.issue).not.toHaveBeenCalled();
    expect(h.take).not.toHaveBeenCalled();
    expect(h.after).toHaveLength(2);
  });

  it("issues two links of one request on the login's own surface name and mails each from the organization's sender: one to the current address, one to the new", async () => {
    expect((await change()).status).toBe(200);
    await runAfter();
    expect(h.take).toHaveBeenCalledWith(CURRENT, "198.51.100.23");
    expect(h.issue).toHaveBeenCalledOnce();
    const issued = h.issue.mock.calls[0]![0];
    expect(issued).toMatchObject({
      nameGeneration: 7,
      surface: "staff",
      userId: USER,
      currentEmail: CURRENT,
      newEmail: "next@example.test",
    });
    expect(h.send).toHaveBeenCalledTimes(2);
    const sends = h.send.mock.calls.map(([sender, to, mail, key]) => ({
      sender,
      to,
      mail,
      key,
    }));
    expect(sends.map((send) => send.to)).toEqual([
      CURRENT,
      "next@example.test",
    ]);
    for (const [index, side] of [
      [0, "current"],
      [1, "fresh"],
    ] as const) {
      const send = sends[index]!;
      const link = issued[side];
      expect(send.sender).toEqual(SENDER);
      expect(send.key).toBe(`auth-link:${link.selector}`);
      const url = new URL(/open this link: (\S+)/.exec(send.mail.text)![1]!);
      expect(url.origin).toBe("https://a.example.test");
      expect(url.pathname).toBe(`/admin/auth/link/${link.selector}`);
      const verifier = /^#v1\.([A-Za-z0-9_-]{43})$/.exec(url.hash)![1]!;
      expect(
        link.verifierDigest.equals(verifierDigest(link.selector, verifier)),
      ).toBe(true);
      expect(
        openWithVerifier(link.sealed, verifier, {
          tenantId: TENANT,
          nameGeneration: 7,
          surface: "staff",
          kind:
            side === "current"
              ? "address_change_current"
              : "address_change_new",
          selector: link.selector,
        }),
      ).toBe(ADDRESS_CHANGE_CREDENTIAL);
    }
    expect(issued.current.selector).not.toBe(issued.fresh.selector);
    expect(h.release).toHaveBeenCalledWith(CURRENT, LEASE);
  });

  it("issues and mails nothing past the limits per login and per visitor address, to a suppressed address of either side, or while another issuance holds the lease", async () => {
    for (const [setup, why] of [
      [() => h.take.mockResolvedValue(false), "limited"],
      [
        () =>
          h.suppressed.mockImplementation(
            async (_tenant: string, email: string) => email === CURRENT,
          ),
        "current address suppressed",
      ],
      [
        () =>
          h.suppressed.mockImplementation(
            async (_tenant: string, email: string) =>
              email === "next@example.test",
          ),
        "new address suppressed",
      ],
      [() => h.lease.mockResolvedValue(null), "leased"],
    ] as const) {
      h.take.mockResolvedValue(true);
      h.suppressed.mockResolvedValue(false);
      h.lease.mockResolvedValue(LEASE);
      setup();
      h.issue.mockClear();
      h.send.mockClear();
      expect((await change()).status, why).toBe(200);
      await runAfter();
      expect(h.issue, why).not.toHaveBeenCalled();
      expect(h.send, why).not.toHaveBeenCalled();
    }
  });

  it("never falls back to a platform sender: an organization without its own sender is told so and nothing is checked or issued", async () => {
    h.sender.mockResolvedValue(null);
    const response = await change();
    expect(response.status).toBe(503);
    expect(((await response.json()) as { code: string }).code).toBe(
      "EMAIL_CHANGE_MAIL_UNAVAILABLE",
    );
    expect(h.check).not.toHaveBeenCalled();
    expect(h.after).toEqual([]);
  });

  it("answers unavailable without a verified name or a visitor address", async () => {
    expect(
      (
        await ask(
          { currentPassword: "x", newEmail: "next@example.test" },
          { "x-asym-name-generation": "" },
        )
      ).status,
    ).toBe(503);
    expect(h.check).not.toHaveBeenCalled();
  });
});
