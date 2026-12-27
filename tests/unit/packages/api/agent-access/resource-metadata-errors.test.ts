import { describe, expect, it } from "vitest";

import {
  oauthErrorResponse,
  pauseResponse,
  refusalResponse,
} from "../../../../../packages/api/src/agent-access/errors";
import { serverMetadata } from "../../../../../packages/api/src/agent-access/metadata";
import { resourceHost } from "../../../../../packages/api/src/agent-access/resource";

describe("the resource names an organization's address", () => {
  it.each([
    "https://www.hope.org",
    "https://www.hope.org/",
    "https://www.hope.org/api/mcp",
    "https://www.hope.org/api/v1",
    "HTTPS://WWW.Hope.ORG/api/mcp",
  ])("reads %s", (resource) => {
    expect(resourceHost(resource)).toBe("www.hope.org");
  });

  it.each([
    ["nothing", ""],
    ["http", "http://www.hope.org"],
    ["no scheme", "www.hope.org"],
    ["a port", "https://www.hope.org:8443"],
    ["the usual port", "https://www.hope.org:443/api/mcp"],
    ["an empty port", "https://www.hope.org:/api/mcp"],
    ["a query", "https://www.hope.org/api/mcp?a=b"],
    ["an empty query", "https://www.hope.org?"],
    ["a fragment", "https://www.hope.org/#a"],
    ["a user", "https://a@www.hope.org/"],
    ["another path", "https://www.hope.org/api"],
    ["a path in capitals", "https://www.hope.org/API/mcp"],
    ["a path with a slash after it", "https://www.hope.org/api/mcp/"],
    ["dots in the path", "https://www.hope.org/x/../api/mcp"],
    ["a dot after the name", "https://www.hope.org./"],
    ["a backslash", String.raw`https://www.hope.org\api\mcp`],
    ["one label", "https://hope"],
    ["an IPv4 address", "https://127.0.0.1/"],
    ["an IPv6 address", "https://[::1]/"],
    ["a space in front", " https://www.hope.org"],
    ["a line end", "https://www.hope.org\n"],
    ["a letter outside ASCII", "https://www.hopé.org"],
    ["a letter that becomes ASCII in lower case", "https://www.\u212Aope.org"],
  ])("refuses %s", (_name, resource) => {
    expect(resourceHost(resource)).toBeNull();
  });
});

describe("the server's metadata", () => {
  it("says what Core does and nothing else", () => {
    expect(
      serverMetadata("https://admin.example", ["accounting.view"]),
    ).toEqual({
      issuer: "https://admin.example",
      authorization_endpoint: "https://admin.example/oauth/authorize",
      token_endpoint: "https://admin.example/oauth/token",
      revocation_endpoint: "https://admin.example/oauth/revoke",
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
      scopes_supported: ["accounting.view"],
    });
  });
});

async function seen(response: Response) {
  const body: unknown = await response.json();

  return {
    status: response.status,
    retry: response.headers.get("retry-after"),
    body,
  };
}

describe("error answers", () => {
  it.each([
    ["invalid_request", 400],
    ["invalid_client", 401],
    ["invalid_grant", 400],
    ["invalid_scope", 400],
    ["invalid_target", 400],
    ["unsupported_grant_type", 400],
    ["unsupported_response_type", 400],
  ] as const)("%s has status %i and is never stored", async (code, status) => {
    const response = oauthErrorResponse(code);

    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(response.headers.has("www-authenticate")).toBe(status === 401);
    await expect(seen(response)).resolves.toMatchObject({
      status,
      retry: null,
      body: { error: code },
    });
  });

  it("says invalid_grant only when the connection is over", async () => {
    await expect(seen(refusalResponse("credential"))).resolves.toEqual({
      status: 400,
      retry: null,
      body: {
        error: "invalid_grant",
        error_description: "This connection is no longer valid. Connect again.",
      },
    });
    await expect(seen(refusalResponse("right"))).resolves.toEqual({
      status: 400,
      retry: null,
      body: {
        error: "invalid_scope",
        error_description: "This agent can't use any of its rights now.",
      },
    });
    await expect(seen(pauseResponse("later", 1800))).resolves.toMatchObject({
      status: 429,
      retry: "1800",
      body: {
        error: "temporarily_unavailable",
      },
    });
    await expect(seen(pauseResponse("off", 3600))).resolves.toMatchObject({
      status: 503,
      retry: "3600",
      body: {
        error: "temporarily_unavailable",
      },
    });
  });
});
