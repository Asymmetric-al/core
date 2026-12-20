import { generateKeyPairSync } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveEveGithubInstallationToken } from "../../packages/eve-runtime/src/github/credentials";

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { format: "pem", type: "pkcs8" },
  publicKeyEncoding: { format: "pem", type: "spki" },
});

describe("Eve GitHub installation credentials", () => {
  beforeEach(() => {
    vi.stubEnv("GITHUB_APP_ID", "12345");
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", privateKey);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("mints an installation token once and reuses it until it nears expiry", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json(
        {
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          token: "installation-token",
        },
        { status: 201 },
      ),
    );

    vi.stubGlobal("fetch", fetchMock);

    await expect(resolveEveGithubInstallationToken(501)).resolves.toBe(
      "installation-token",
    );
    await expect(resolveEveGithubInstallationToken(501)).resolves.toBe(
      "installation-token",
    );
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://api.github.com/app/installations/501/access_tokens",
    );
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("POST");
  });

  it.each([{}, { token: 7 }, null])(
    "refuses an installation response without a string token: %j",
    async (body) => {
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async () => Response.json(body, { status: 201 })),
      );

      await expect(resolveEveGithubInstallationToken(502)).rejects.toThrow(
        "GitHub installation authentication returned no token.",
      );
    },
  );

  it("fails closed without App credentials", async () => {
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", "");
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

    await expect(resolveEveGithubInstallationToken(503)).rejects.toThrow(
      "Eve GitHub App credentials are unavailable.",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
