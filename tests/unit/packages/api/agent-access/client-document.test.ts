import { describe, expect, it } from "vitest";

import { parseClientAddress } from "../../../../../packages/api/src/agent-access/client-address";
import { parseClientDocument } from "../../../../../packages/api/src/agent-access/client-document";

const CLIENT = "https://claude.ai/oauth/claude-code-client-metadata";

const document = {
  client_id: CLIENT,
  client_name: "Claude Code",
  redirect_uris: ["http://localhost/callback", "http://127.0.0.1/callback"],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};

type JsonValue =
  | string
  | number
  | null
  | undefined
  | readonly JsonValue[]
  | { readonly [name: string]: JsonValue };

function bytesOf(value: JsonValue) {
  return Buffer.from(JSON.stringify(value));
}

function parse(change: { readonly [name: string]: JsonValue }) {
  return parseClientDocument(CLIENT, bytesOf({ ...document, ...change }));
}

describe("the address that names a program", () => {
  it.each([
    CLIENT,
    "https://chatgpt.com/oauth/client.json",
    "https://vscode.dev/oauth/client-metadata.json",
    "https://cursor.com/oauth/mcp-client.json",
    "https://a.example.org/x?y=z",
  ])("can be %s", (clientId) => {
    expect(parseClientAddress(clientId)?.host).toBe(new URL(clientId).host);
  });

  it.each([
    ["http", "http://claude.ai/client"],
    ["file", "file:///etc/passwd"],
    ["no path", "https://claude.ai"],
    ["only a slash", "https://claude.ai/"],
    ["a port", "https://claude.ai:8443/client"],
    ["the usual port", "https://claude.ai:443/client"],
    ["a user", "https://a@claude.ai/client"],
    ["a user and password", "https://a:b@claude.ai/client"],
    ["an empty user", "https://@claude.ai/client"],
    ["a fragment", "https://claude.ai/client#a"],
    ["an empty fragment", "https://claude.ai/client#"],
    ["dots in the path", "https://claude.ai/a/../client"],
    ["encoded dots in the path", "https://claude.ai/a/%2e%2e/client"],
    ["capitals in the name", "https://Claude.ai/client"],
    ["a dot after the name", "https://claude.ai./client"],
    ["one label", "https://metadata/client"],
    ["a backslash", String.raw`https://claude.ai\client`],
    ["a tab", "https://claude.ai/cli\tent"],
    ["a space in front", " https://claude.ai/client"],
    ["a letter outside ASCII", "https://clаude.ai/client"],
    ["an IPv4 address", "https://127.0.0.1/client"],
    ["the metadata address", "https://169.254.169.254/latest"],
    ["a short IPv4 address", "https://127.1/client"],
    ["a decimal IPv4 address", "https://2130706433/client"],
    ["a hexadecimal IPv4 address", "https://0x7f.0.0.1/client"],
    ["an octal IPv4 address", "https://0177.0.0.1/client"],
    ["an IPv6 address", "https://[::1]/client"],
    ["a mapped IPv6 address", "https://[::ffff:127.0.0.1]/client"],
    ["a public IPv6 address", "https://[2606:4700::6810:85e5]/client"],
    ["more than 2,048 characters", `https://claude.ai/${"a".repeat(2048)}`],
    ["nothing", ""],
  ])("cannot have %s", (_name, clientId) => {
    expect(parseClientAddress(clientId)).toBeNull();
  });
});

describe("a program's document", () => {
  it("gives host, name and redirects", () => {
    expect(parse({})).toEqual({
      clientId: CLIENT,
      host: "claude.ai",
      name: "Claude Code",
      redirectUris: ["http://localhost/callback", "http://127.0.0.1/callback"],
    });
  });

  it("leaves out redirects that Core never uses", () => {
    expect(
      parse({ redirect_uris: ["cursor://a/b", "https://claude.ai/back"] })
        ?.redirectUris,
    ).toEqual(["https://claude.ai/back"]);
  });

  it.each([
    ["another address", { client_id: `${CLIENT}/` }],
    ["no address", { client_id: undefined }],
    ["no name", { client_name: undefined }],
    ["an empty name", { client_name: "" }],
    ["a name of spaces", { client_name: "   " }],
    ["a name nobody sees", { client_name: "\u200B" }],
    ["an unseen Hangul letter as name", { client_name: "\u3164" }],
    ["an unseen first consonant as name", { client_name: "\u115F" }],
    ["an unseen vowel as name", { client_name: "\u1160" }],
    ["an unseen narrow letter as name", { client_name: "\uFFA0" }],
    ["a name of 121 characters", { client_name: "a".repeat(121) }],
    ["a line end in the name", { client_name: "Claude\nCode" }],
    ["a direction sign in the name", { client_name: "Claude\u202Eedoc" }],
    ["half a character in the name", { client_name: "Claude\uD800" }],
    ["a name that isn't text", { client_name: 5 }],
    ["no redirects", { redirect_uris: undefined }],
    ["an empty list of redirects", { redirect_uris: [] }],
    ["only an app's scheme", { redirect_uris: ["cursor://a/b"] }],
    ["a redirect that isn't text", { redirect_uris: [5] }],
    ["one redirect without a list", { redirect_uris: "https://claude.ai/a" }],
    ["a secret", { client_secret: "abc" }],
    ["a date for a secret", { client_secret_expires_at: 0 }],
    ["only a signed proof", { token_endpoint_auth_method: "private_key_jwt" }],
    [
      "a secret as method",
      { token_endpoint_auth_method: "client_secret_post" },
    ],
    [
      "a secret as method beside a list with none",
      {
        token_endpoint_auth_method: "client_secret_post",
        token_endpoint_auth_methods_supported: ["none"],
      },
    ],
    [
      "a list without none",
      { token_endpoint_auth_methods_supported: ["private_key_jwt"] },
    ],
    [
      "a list with a secret",
      {
        token_endpoint_auth_methods_supported: ["none", "client_secret_basic"],
      },
    ],
    ["other grant types only", { grant_types: ["client_credentials"] }],
    ["other response types only", { response_types: ["token"] }],
  ])("is refused with %s", (_name, change) => {
    expect(parse(change)).toBeNull();
  });

  it.each([[null], ["text"], [5], [[document]]])(
    "is refused when it is %j",
    (value) => {
      expect(parseClientDocument(CLIENT, bytesOf(value))).toBeNull();
    },
  );

  it("takes ChatGPT's, which prefers a signed proof but can do without", () => {
    expect(
      parse({
        token_endpoint_auth_method: "private_key_jwt",
        token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
      }),
    ).not.toBeNull();
  });

  it("takes none for granted when no method is named", () => {
    expect(
      parse({
        token_endpoint_auth_method: undefined,
        grant_types: undefined,
        response_types: undefined,
      }),
    ).not.toBeNull();
  });

  it("is refused when a byte in the name isn't text", () => {
    const [before, after] = JSON.stringify(document).split("Claude Code");

    function named(middle: Buffer) {
      return parseClientDocument(
        CLIENT,
        Buffer.concat([
          Buffer.from(`${before}Claude`),
          middle,
          Buffer.from(`${after}`),
        ]),
      );
    }

    expect(named(Buffer.from([0x21]))?.name).toBe("Claude!");
    expect(named(Buffer.from([0xff]))).toBeNull();
  });

  it.each([
    ["Persian", "\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645"],
    ["Hindi", "\u0915\u094D\u200D\u0937"],
    ["an emoji", "Agent \u2764\uFE0F"],
  ])("keeps the joining signs of a name: %s", (_name, name) => {
    expect(parse({ client_name: name })?.name).toBe(name);
  });

  it("counts characters, not halves", () => {
    expect(parse({ client_name: "😀a".repeat(60) })).not.toBeNull();
  });
});
