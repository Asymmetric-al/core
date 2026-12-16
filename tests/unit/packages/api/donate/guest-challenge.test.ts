import { assert, describe, expect, it, vi } from "vitest";

import {
  CHALLENGE_VERIFY_URL,
  normalizeRequestHost,
  verifyGuestChallenge,
} from "../../../../../packages/api/src/donate/guest/challenge";

const SECRET = "1x0000000000000000000000000000000AA";
const HOST = "give.example.test";

type ChallengeFetch = NonNullable<
  Parameters<typeof verifyGuestChallenge>[0]["fetchImpl"]
>;

function answering(status: number, body: unknown) {
  return vi.fn<ChallengeFetch>(async () => Response.json(body, { status }));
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
    expect(fetchImpl).toHaveBeenCalledOnce();

    const [firstCall] = fetchImpl.mock.calls;
    assert.isDefined(firstCall, "the provider was asked");
    const [url, init] = firstCall;

    expect(url).toBe(CHALLENGE_VERIFY_URL);
    expect(url).toBe(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
    );
    expect(init.method).toBe("POST");
    assert.instanceOf(init.body, URLSearchParams);
    const form = new URLSearchParams(init.body.toString());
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

    await expect(
      verifyGuestChallenge({
        token: "token-1",
        remoteIp: "198.51.100.4",
        expectedHost: HOST,
        secret: SECRET,
        fetchImpl: internal,
      }),
    ).resolves.toEqual({ ok: false, reason: "unavailable" });

    const rejected = answering(200, {
      success: false,
      "error-codes": ["invalid-input-response"],
    });

    await expect(
      verifyGuestChallenge({
        token: "token-1",
        remoteIp: "198.51.100.4",
        expectedHost: HOST,
        secret: SECRET,
        fetchImpl: rejected,
      }),
    ).resolves.toEqual({ ok: false, reason: "invalid" });
  });

  it("a missing or blank token is refused without asking anyone", async () => {
    const fetchImpl = answering(200, { success: true });

    for (const token of [null, undefined, "", "   "]) {
      await expect(
        verifyGuestChallenge({
          token,
          remoteIp: "198.51.100.4",
          expectedHost: HOST,
          secret: SECRET,
          fetchImpl,
        }),
      ).resolves.toEqual({ ok: false, reason: "missing" });
    }

    await expect(
      verifyGuestChallenge({
        token: "t".repeat(2049),
        remoteIp: "198.51.100.4",
        expectedHost: HOST,
        secret: SECRET,
        fetchImpl,
      }),
    ).resolves.toEqual({ ok: false, reason: "invalid" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("without a secret the challenge is unavailable and nothing is asked", async () => {
    const fetchImpl = answering(200, { success: true });

    for (const secret of [undefined, "", "  "]) {
      await expect(
        verifyGuestChallenge({
          token: "token-1",
          remoteIp: "198.51.100.4",
          expectedHost: HOST,
          secret,
          fetchImpl,
        }),
      ).resolves.toEqual({ ok: false, reason: "unavailable" });
    }

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("a failed verdict is invalid; an error, a non-200 answer, a malformed body or a timeout is unavailable", async () => {
    await expect(
      verifyGuestChallenge({
        token: "token-1",
        remoteIp: "198.51.100.4",
        expectedHost: HOST,
        secret: SECRET,
        fetchImpl: answering(200, {
          success: false,
          "error-codes": ["invalid-input-response"],
        }),
      }),
    ).resolves.toEqual({ ok: false, reason: "invalid" });
    await expect(
      verifyGuestChallenge({
        token: "token-1",
        remoteIp: "198.51.100.4",
        expectedHost: HOST,
        secret: SECRET,
        fetchImpl: answering(200, { success: "true" }),
      }),
    ).resolves.toEqual({ ok: false, reason: "invalid" });

    for (const fetchImpl of [
      answering(500, { success: true }),
      vi.fn(async () => new Response("not json", { status: 200 })),
      vi.fn(async () => {
        throw new Error("network down");
      }),
    ]) {
      await expect(
        verifyGuestChallenge({
          token: "token-1",
          remoteIp: "198.51.100.4",
          expectedHost: HOST,
          secret: SECRET,
          fetchImpl,
        }),
      ).resolves.toEqual({ ok: false, reason: "unavailable" });
    }

    const hanging = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new Error("aborted")),
          );
        }),
    );

    await expect(
      verifyGuestChallenge({
        token: "token-1",
        remoteIp: "198.51.100.4",
        expectedHost: HOST,
        secret: SECRET,
        fetchImpl: hanging,
        timeoutMs: 20,
      }),
    ).resolves.toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("AL-2681 WP8c pull request 1, issue 2857 item 22 part 2: the challenge's hostname must be the request's own host (rule 13)", () => {
  const verdict = (hostname?: string) =>
    hostname === undefined
      ? answering(200, { success: true, "error-codes": [] })
      : answering(200, { success: true, "error-codes": [], hostname });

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
    ]) {
      expect(normalizeRequestHost(bad)).toBeNull();
    }
  });

  it("a passing verdict for the request's host passes, however the Host header is written", async () => {
    for (const host of [
      "give.example.test",
      "Give.Example.Test",
      "give.example.test:443",
      "give.example.test.",
      "give.example.test.:443",
    ]) {
      await expect(ask(host, verdict("give.example.test"))).resolves.toEqual({
        ok: true,
      });
    }

    await expect(
      ask("give.example.test", verdict("GIVE.example.test")),
    ).resolves.toEqual({ ok: true });
  });

  it("a passing verdict for another hostname, or with no hostname, is a failed challenge", async () => {
    await expect(
      ask("give.example.test", verdict("evil.example")),
    ).resolves.toEqual({
      ok: false,
      reason: "invalid",
    });
    await expect(
      ask("give.example.test", verdict("give.example.test.evil.example")),
    ).resolves.toEqual({ ok: false, reason: "invalid" });
    await expect(ask("give.example.test", verdict())).resolves.toEqual({
      ok: false,
      reason: "invalid",
    });
    await expect(ask("give.example.test", verdict(""))).resolves.toEqual({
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

    await expect(ask("give.example.test", testing(), true)).resolves.toEqual({
      ok: true,
    });
    await expect(
      verifyGuestChallenge({
        token: "token-1",
        remoteIp: "198.51.100.4",
        secret: "0x4AAAAAAAreal-looking-secret",
        expectedHost: "give.example.test",
        allowTestingSecret: true,
        fetchImpl: testing(),
      }),
    ).resolves.toEqual({ ok: false, reason: "invalid" });
    await expect(
      ask("give.example.test", verdict("example.com")),
    ).resolves.toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("a request with no usable host fails the challenge without asking the provider", async () => {
    for (const host of ["", "  ", "give example.test"]) {
      const fetchImpl = verdict("give.example.test");
      await expect(ask(host, fetchImpl)).resolves.toEqual({
        ok: false,
        reason: "invalid",
      });
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  });

  it("server-side failures stay unavailable whatever the host: no secret, the provider's own secret codes, a non-200 answer", async () => {
    const fetchImpl = verdict("give.example.test");
    await expect(
      verifyGuestChallenge({
        token: "token-1",
        remoteIp: "198.51.100.4",
        secret: undefined,
        expectedHost: "evil.example",
        fetchImpl,
      }),
    ).resolves.toEqual({ ok: false, reason: "unavailable" });
    expect(fetchImpl).not.toHaveBeenCalled();

    for (const code of [
      "internal-error",
      "invalid-input-secret",
      "missing-input-secret",
    ]) {
      await expect(
        ask(
          "give.example.test",
          answering(200, {
            success: false,
            "error-codes": [code],
            hostname: "evil.example",
          }),
        ),
      ).resolves.toEqual({ ok: false, reason: "unavailable" });
    }

    await expect(
      ask("give.example.test", answering(503, { success: true })),
    ).resolves.toEqual({ ok: false, reason: "unavailable" });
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
      const input = {
        token: "token-1",
        remoteIp: "198.51.100.4",
        secret: SECRET,
        expectedHost: HOST,
        fetchImpl: testing(),
      };

      await expect(
        verifyGuestChallenge(
          allowTestingSecret === undefined
            ? input
            : { ...input, allowTestingSecret },
        ),
      ).resolves.toEqual({ ok: false, reason: "invalid" });
    }
  });

  it("a call with no host fails closed and asks nobody", async () => {
    for (const expectedHost of [undefined, null]) {
      const fetchImpl = answering(200, {
        success: true,
        "error-codes": [],
        hostname: HOST,
      });

      await expect(
        verifyGuestChallenge({
          token: "token-1",
          remoteIp: "198.51.100.4",
          secret: SECRET,
          // @ts-expect-error The host may be null, but an explicit undefined must also fail closed.
          expectedHost,
          fetchImpl,
        }),
      ).resolves.toEqual({ ok: false, reason: "invalid" });
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  });
});
