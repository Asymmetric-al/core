import { describe, expect, it } from "vitest";

import { ASYM_CLIENT } from "../../../../../packages/api/src/agent-access/known-client";
import {
  answerAddress,
  isUsableRedirect,
  redirectMatches,
} from "../../../../../packages/api/src/agent-access/redirects";

describe("redirect addresses", () => {
  it.each([
    "https://claude.ai/api/mcp/auth_callback",
    "https://vscode.dev/redirect?from=a",
    "http://127.0.0.1/callback",
    "http://127.0.0.1:33418/",
    "http://[::1]:5000/callback",
    "http://localhost:8787/callback",
  ])("can be used: %s", (address) => {
    expect(isUsableRedirect(address)).toBe(true);
  });

  it.each([
    ["http to a website", "http://claude.ai/callback"],
    ["an app's own scheme", "cursor://anysphere.cursor-mcp/oauth/callback"],
    ["a blob", "blob:https://claude.ai/callback"],
    ["data", "data:text/html,hello"],
    ["a loopback address with a user", "http://127.0.0.1:80@evil.example/"],
    ["a name that begins like loopback", "http://127.0.0.1.evil.example/"],
    ["a name that begins like localhost", "http://localhost.evil.example/"],
    ["another loopback address", "http://127.0.0.2/callback"],
    ["a short form of loopback", "http://127.1/callback"],
    ["every address of the machine", "http://0.0.0.0/callback"],
    ["https with a user", "https://user@claude.ai/callback"],
    ["https with an empty user", "https://@claude.ai/callback"],
    ["https with a backslash", String.raw`https://claude.ai\@evil.example/`],
    ["https without a host", "https:///callback"],
    ["https with one slash", "https:/claude.ai/callback"],
    ["a fragment", "https://claude.ai/callback#part"],
    ["an empty fragment", "https://claude.ai/callback#"],
    ["a loopback fragment", "http://127.0.0.1/callback#part"],
    ["a line end", "https://claude.ai/callback\r\nSet-Cookie: a=b"],
    ["a space", "https://claude.ai/call back"],
    ["a letter outside ASCII", "https://clаude.ai/callback"],
    ["port 0", "http://127.0.0.1:0/callback"],
    ["a port above 65535", "http://127.0.0.1:65536/callback"],
    ["an answer already in it", "https://claude.ai/callback?code=mine"],
    ["a state already in it", "http://127.0.0.1/callback?state=mine"],
    ["an issuer already in it", "https://claude.ai/callback?iss=mine"],
    ["an error already in it", "https://claude.ai/callback?error=mine"],
    ["an error's text in it", "https://claude.ai/a?error_description=mine"],
    ["a backslash in the path", String.raw`https://claude.ai/a\b`],
    ["an encoded answer in it", "https://claude.ai/callback?%63ode=mine"],
    ["more than 2,048 characters", `https://claude.ai/${"a".repeat(2048)}`],
    ["nothing", ""],
  ])("cannot be used: %s", (_name, address) => {
    expect(isUsableRedirect(address)).toBe(false);
    expect(redirectMatches([address], address)).toBe(false);
  });

  it("can have 2,048 characters", () => {
    const address = "https://claude.ai/".padEnd(2048, "a");

    expect(isUsableRedirect(address)).toBe(true);
    expect(isUsableRedirect(`${address}a`)).toBe(false);
  });

  it("match exactly outside this computer", () => {
    const listed = ["https://claude.ai/api/mcp/auth_callback"];

    expect(redirectMatches(listed, listed[0] ?? "")).toBe(true);

    for (const other of [
      "https://claude.ai/api/mcp/auth_callback/",
      "https://claude.ai/api/mcp/auth_callback?a=b",
      "https://claude.ai/api/mcp",
      "https://claude.ai/api/mcp/../mcp/auth_callback",
      "https://claude.ai:443/api/mcp/auth_callback",
      "https://claude.ai:8443/api/mcp/auth_callback",
      "https://CLAUDE.ai/api/mcp/auth_callback",
      "https://www.claude.ai/api/mcp/auth_callback",
      "http://claude.ai/api/mcp/auth_callback",
    ]) {
      expect(redirectMatches(listed, other), other).toBe(false);
    }
  });

  it("on this computer only the port may differ", () => {
    const listed = ["http://127.0.0.1:33418/callback?a=b"];

    expect(redirectMatches(listed, "http://127.0.0.1:33418/callback?a=b")).toBe(
      true,
    );
    expect(redirectMatches(listed, "http://127.0.0.1:9/callback?a=b")).toBe(
      true,
    );
    expect(redirectMatches(listed, "http://127.0.0.1/callback?a=b")).toBe(true);

    for (const other of [
      "http://127.0.0.1:9/callback",
      "http://127.0.0.1:9/callback?a=c",
      "http://127.0.0.1:9/other?a=b",
      "http://localhost:9/callback?a=b",
      "http://[::1]:9/callback?a=b",
      "https://127.0.0.1:9/callback?a=b",
    ]) {
      expect(redirectMatches(listed, other), other).toBe(false);
    }
  });

  it("take localhost only when the program lists it", () => {
    const asked = "http://localhost:4000/callback";

    expect(redirectMatches(["http://localhost/callback"], asked)).toBe(true);
    expect(redirectMatches(["http://127.0.0.1/callback"], asked)).toBe(false);
  });

  it("let asym answer on any port of this computer, and nowhere else", () => {
    const { redirectUris } = ASYM_CLIENT;

    expect(ASYM_CLIENT.clientId).toBe("asym");
    expect(
      redirectMatches(redirectUris, "http://127.0.0.1:51234/callback"),
    ).toBe(true);
    expect(redirectMatches(redirectUris, "http://[::1]:51234/callback")).toBe(
      true,
    );
    expect(
      redirectMatches(redirectUris, "http://localhost:51234/callback"),
    ).toBe(false);
    expect(redirectMatches(redirectUris, "https://asym.example/callback")).toBe(
      false,
    );
  });

  it("carry the answer, the state and the issuer", () => {
    expect(
      answerAddress("http://127.0.0.1:9/callback?a=b%20c", {
        code: "asymc_x",
        state: "1&code=2",
        iss: "https://admin.example",
      }),
    ).toBe(
      "http://127.0.0.1:9/callback?a=b%20c&code=asymc_x&state=1%26code%3D2&iss=https%3A%2F%2Fadmin.example",
    );
    expect(
      answerAddress("https://claude.ai/callback", {
        error: "access_denied",
        state: null,
        iss: "https://admin.example",
      }),
    ).toBe(
      "https://claude.ai/callback?error=access_denied&iss=https%3A%2F%2Fadmin.example",
    );
  });
});
