import { describe, expect, it, vi } from "vitest";

import {
  CHALLENGE_VERIFY_URL,
  normalizeRequestHost,
  verifyGuestChallenge,
} from "../../../../../packages/api/src/donate/guest/challenge";

const SECRET = "1x0000000000000000000000000000000AA";
const HOST = "give.example.test";

function answering(status: number, body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

describe("AL-2681 PR 2a: the server-verified challenge (plan :1149)", () => {
  it("asks the provider once with the secret, the token and the client's address, and passes only on success", async () => {
    const fetchImpl = answering(200, {
      success: true,
      "error-codes": [],
      hostname: HOST,
    });
    const verdict = await verifyGuestChallenge({
      token: "token-1",
      remoteIp: "198.51.100.4",
      expectedHost: HOST,
      secret: SECRET,
      fetchImpl,
    });
    expect(verdict).toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(CHALLENGE_VERIFY_URL);
    expect(url).toBe(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
    );
    expect(init.method).toBe("POST");
    const form = new URLSearchParams(String(init.body));
    expect(Object.fromEntries(form)).toEqual({
      secret: SECRET,
      response: "token-1",
      remoteip: "198.51.100.4",
    });
  });

  it("F6 (e): Turnstile's own internal error is unavailable (retryable), while a rejected token stays a failed challenge", async () => {
    const internal = answering(200, {
      success: false,
      "error-codes": ["internal-error"],
    });
    expect(
      await verifyGuestChallenge({
        token: "token-1",
        remoteIp: "198.51.100.4",
        expectedHost: HOST,
        expectedHost: HOST,
        secret: SECRET,
        fetchImpl: internal,
      }),
    ).toEqual({ ok: false, reason: "unavailable" });
    const rejected = answering(200, {
      success: false,
      "error-codes": ["invalid-input-response"],
    });
    expect(
      await verifyGuestChallenge({
        token: "token-1",
        remoteIp: "198.51.100.4",
        expectedHost: HOST,
        expectedHost: HOST,
        secret: SECRET,
        fetchImpl: rejected,
      }),
    ).toEqual({ ok: false, reason: "invalid" });
  });

  it("a missing or blank token is refused without asking anyone", async () => {
    const fetchImpl = answering(200, { success: true });
    for (const token of [null, undefined, "", "   "]) {
      expect(
        await verifyGuestChallenge({
          token,
          remoteIp: "198.51.100.4",
          expectedHost: HOST,
          expectedHost: HOST,
          expectedHost: HOST,
          secret: SECRET,
          fetchImpl,
        }),
      ).toEqual({ ok: false, reason: "missing" });
    }
    expect(
      await verifyGuestChallenge({
        token: "t".repeat(2049),
        remoteIp: "198.51.100.4",
        expectedHost: HOST,
        expectedHost: HOST,
        secret: SECRET,
        fetchImpl,
      }),
    ).toEqual({ ok: false, reason: "invalid" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("without a secret the challenge is unavailable and nothing is asked", async () => {
    const fetchImpl = answering(200, { success: true });
    for (const secret of [undefined, "", "  "]) {
      expect(
        await verifyGuestChallenge({
          token: "token-1",
          remoteIp: "198.51.100.4",
          expectedHost: HOST,
          expectedHost: HOST,
          expectedHost: HOST,
          secret,
          fetchImpl,
        }),
      ).toEqual({ ok: false, reason: "unavailable" });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("a failed verdict is invalid; an error, a non-200 answer, a malformed body or a timeout is unavailable", async () => {
    expect(
      await verifyGuestChallenge({
        token: "token-1",
        remoteIp: "198.51.100.4",
        expectedHost: HOST,
        expectedHost: HOST,
        secret: SECRET,
        fetchImpl: answering(200, {
          success: false,
          "error-codes": ["invalid-input-response"],
        }),
      }),
    ).toEqual({ ok: false, reason: "invalid" });
    expect(
      await verifyGuestChallenge({
        token: "token-1",
        remoteIp: "198.51.100.4",
        expectedHost: HOST,
        expectedHost: HOST,
        secret: SECRET,
        fetchImpl: answering(200, { success: "true" }),
      }),
    ).toEqual({ ok: false, reason: "invalid" });
    for (const fetchImpl of [
      answering(500, { success: true }),
      vi.fn(async () => new Response("not json", { status: 200 })),
      vi.fn(async () => {
        throw new Error("network down");
      }),
    ]) {
      expect(
        await verifyGuestChallenge({
          token: "token-1",
          remoteIp: "198.51.100.4",
          expectedHost: HOST,
          expectedHost: HOST,
          expectedHost: HOST,
          secret: SECRET,
          fetchImpl,
        }),
      ).toEqual({ ok: false, reason: "unavailable" });
    }
    const hanging = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new Error("aborted")),
          );
        }),
    );
    expect(
      await verifyGuestChallenge({
        token: "token-1",
        remoteIp: "198.51.100.4",
        expectedHost: HOST,
        expectedHost: HOST,
        secret: SECRET,
        fetchImpl: hanging,
        timeoutMs: 20,
      }),
    ).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("AL-2681 WP8c pull request 1, issue 2857 item 22 part 2: the challenge's hostname must be the request's own host (rule 13)", () => {
  const verdict = (hostname?: string) =>
    answering(200, {
      success: true,
      "error-codes": [],
      ...(hostname === undefined ? {} : { hostname }),
    });
  const ask = (
    expectedHost: string,
    fetchImpl: ReturnType<typeof answering>,
    allowTestingSecret = false,
  ) =>
    verifyGuestChallenge({
      token: "token-1",
      remoteIp: "198.51.100.4",
      secret: SECRET,
      expectedHost,
      allowTestingSecret,
      fetchImpl,
    });

  it("normalizes a Host: ASCII-trimmed, the port and one trailing dot dropped, lowercased; empty or inner space is no host", () => {
    expect(normalizeRequestHost(" Give.Example.Test.:8443 ")).toBe(
      "give.example.test",
    );
    expect(normalizeRequestHost("\tGIVE.example.test\n")).toBe(
      "give.example.test",
    );
    expect(normalizeRequestHost("give.example.test..")).toBe(
      "give.example.test.",
    );
    expect(normalizeRequestHost("[::1]:3000")).toBe("[::1]");
    for (const bad of [
      null,
      undefined,
      "",
      "   ",
      ":443",
      ".",
      "give example.test",
      "give.example.test:port",
      " give.example.test",
    ])
      expect(normalizeRequestHost(bad)).toBeNull();
  });

  it("a passing verdict for the request's host passes, however the Host header is written", async () => {
    for (const host of [
      "give.example.test",
      "Give.Example.Test",
      "give.example.test:443",
      "give.example.test.",
      "give.example.test.:443",
    ])
      expect(await ask(host, verdict("give.example.test"))).toEqual({
        ok: true,
      });
    expect(
      await ask("give.example.test", verdict("GIVE.example.test")),
    ).toEqual({ ok: true });
  });

  it("a passing verdict for another hostname, or with no hostname, is a failed challenge", async () => {
    expect(await ask("give.example.test", verdict("evil.example"))).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(
      await ask("give.example.test", verdict("give.example.test.evil.example")),
    ).toEqual({ ok: false, reason: "invalid" });
    expect(await ask("give.example.test", verdict())).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(await ask("give.example.test", verdict(""))).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("(fix round R1: only where tests may run) Cloudflare's always-pass testing secret names example.com for every site, so its marked testing verdict is not held to the host; a real secret is, even if the verdict says testing", async () => {
    const testing = () =>
      answering(200, {
        success: true,
        "error-codes": [],
        hostname: "example.com",
        metadata: { result_with_testing_key: true },
      });
    expect(await ask("give.example.test", testing(), true)).toEqual({
      ok: true,
    });
    expect(
      await verifyGuestChallenge({
        token: "token-1",
        remoteIp: "198.51.100.4",
        secret: "0x4AAAAAAAreal-looking-secret",
        expectedHost: "give.example.test",
        allowTestingSecret: true,
        fetchImpl: testing(),
      }),
    ).toEqual({ ok: false, reason: "invalid" });
    expect(await ask("give.example.test", verdict("example.com"))).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("a request with no usable host fails the challenge without asking the provider", async () => {
    for (const host of ["", "  ", "give example.test"]) {
      const fetchImpl = verdict("give.example.test");
      expect(await ask(host, fetchImpl)).toEqual({
        ok: false,
        reason: "invalid",
      });
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  });

  it("server-side failures stay unavailable whatever the host: no secret, the provider's own secret codes, a non-200 answer", async () => {
    const fetchImpl = verdict("give.example.test");
    expect(
      await verifyGuestChallenge({
        token: "token-1",
        remoteIp: "198.51.100.4",
        secret: undefined,
        expectedHost: "evil.example",
        fetchImpl,
      }),
    ).toEqual({ ok: false, reason: "unavailable" });
    expect(fetchImpl).not.toHaveBeenCalled();
    for (const code of [
      "internal-error",
      "invalid-input-secret",
      "missing-input-secret",
    ])
      expect(
        await ask(
          "give.example.test",
          answering(200, {
            success: false,
            "error-codes": [code],
            hostname: "evil.example",
          }),
        ),
      ).toEqual({ ok: false, reason: "unavailable" });
    expect(
      await ask("give.example.test", answering(503, { success: true })),
    ).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("AL-2681 WP8c fix round R1 and R9: the testing secret's exemption needs the caller's word that tests may run here, and the host is required", () => {
  const testing = () =>
    answering(200, {
      success: true,
      "error-codes": [],
      hostname: "example.com",
      metadata: { result_with_testing_key: true },
    });

  it("without that word (a protected deployment) the testing secret's verdict is held to the host like any other", async () => {
    for (const allowTestingSecret of [false, undefined]) {
      expect(
        await verifyGuestChallenge({
          token: "token-1",
          remoteIp: "198.51.100.4",
          secret: SECRET,
          expectedHost: HOST,
          ...(allowTestingSecret === undefined ? {} : { allowTestingSecret }),
          fetchImpl: testing(),
        }),
      ).toEqual({ ok: false, reason: "invalid" });
    }
  });

  it("a call with no host fails closed and asks nobody", async () => {
    for (const expectedHost of [undefined, null]) {
      const fetchImpl = answering(200, {
        success: true,
        "error-codes": [],
        hostname: HOST,
      });
      expect(
        await verifyGuestChallenge({
          token: "token-1",
          remoteIp: "198.51.100.4",
          secret: SECRET,
          expectedHost,
          fetchImpl,
        } as never),
      ).toEqual({ ok: false, reason: "invalid" });
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  });
});
