import { generateKeyPairSync } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EveGithubRequestError } from "../../packages/eve-runtime/src/github/client";
import { createEveMonitorGithubReader } from "../../packages/eve-runtime/src/monitors/github";

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { format: "pem", type: "pkcs8" },
  publicKeyEncoding: { format: "pem", type: "spki" },
});

function githubFetch(response: Response) {
  return vi.fn<typeof fetch>(async (input) =>
    input === "https://api.github.com/app/installations/611/access_tokens" ||
    input === "https://api.github.com/app/installations/612/access_tokens"
      ? Response.json({ token: "installation-token" }, { status: 201 })
      : response,
  );
}

describe("Eve engineering monitor GitHub reader", () => {
  beforeEach(() => {
    vi.stubEnv("GITHUB_APP_ID", "12345");
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", privateKey);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("returns the JSON body of an authenticated installation GET", async () => {
    const body = {
      resources: { core: { limit: 5000, remaining: null, reset: 1 } },
      workflow_runs: [{ conclusion: "failure", id: 42 }],
    };

    const fetchMock = githubFetch(Response.json(body));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createEveMonitorGithubReader(611)("/rate_limit"),
    ).resolves.toEqual(body);

    const read = fetchMock.mock.calls.at(-1);
    expect(read?.[0]).toBe("https://api.github.com/rate_limit");
    expect(read?.[1]?.method).toBe("GET");
    expect(new Headers(read?.[1]?.headers).get("Authorization")).toBe(
      "Bearer installation-token",
    );
  });

  it("raises a typed request error for a failed GitHub read", async () => {
    vi.stubGlobal(
      "fetch",
      githubFetch(Response.json({ message: "Not Found" }, { status: 404 })),
    );

    const failure = createEveMonitorGithubReader(612)(
      "/repos/Asymmetric-al/core/pulls?state=open",
    );

    await expect(failure).rejects.toBeInstanceOf(EveGithubRequestError);
    await expect(failure).rejects.toMatchObject({
      message:
        "GitHub GET /repos/Asymmetric-al/core/pulls?state=open failed (404).",
      name: "EveGithubRequestError",
      status: 404,
    });
  });
});
