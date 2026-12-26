import type { SignedInAssignments } from "@asym/auth/context";
import type { VerifiedNameLookup } from "@asym/auth/verified-name";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CONNECT_PAGE,
  GET as authorize,
  REQUEST_FIELD,
  answerAuthorizeRequest,
} from "../../../../../packages/api/src/oauth/authorize";
import { GET as metadata } from "../../../../../packages/api/src/oauth/metadata";
import {
  CHALLENGE,
  CLIENT,
  CORE,
  REDIRECT,
  RESOURCE,
} from "./program-requests";

const HOME = "11111111-1111-4111-8111-111111111111";
const ELSEWHERE = "22222222-2222-4222-8222-222222222222";

const QUERY = {
  response_type: "code",
  client_id: CLIENT,
  redirect_uri: REDIRECT,
  code_challenge: CHALLENGE,
  code_challenge_method: "S256",
  resource: RESOURCE,
  scope: "accounting.view offline_access",
  state: "a b+c",
};

const asked = (query: Record<string, string> = QUERY, origin = CORE) =>
  new Request(`${origin}/oauth/authorize?${new URLSearchParams(query)}`);

const admitted = (tenantId: string): VerifiedNameLookup => ({
  kind: "admitted",
  tenantId,
  generation: 1,
});

const works = (
  tenantId: string,
  membershipRole: "staff" | "missionary" | "donor" = "staff",
): SignedInAssignments => ({
  kind: "signed_in",
  userId: "33333333-3333-4333-8333-333333333333",
  organizationNames: new Map(),
  assignments: [
    {
      assignmentId: "44444444-4444-4444-8444-444444444444",
      userId: "33333333-3333-4333-8333-333333333333",
      tenantId,
      revision: "1",
      membershipRole,
      staffRole: null,
      isTenantAdmin: false,
    },
  ],
});

const REFUSED = "This address can&#39;t be connected with your account";

describe("AL-2898: how a program finds Core and sends a person there", () => {
  const lookUpName = vi.fn(async (): Promise<VerifiedNameLookup> =>
    admitted(HOME),
  );

  const readPerson = vi.fn(async (): Promise<SignedInAssignments> =>
    works(HOME),
  );

  const ports = { lookUpName, readPerson };

  beforeEach(() => {
    lookUpName.mockReset().mockResolvedValue(admitted(HOME));
    readPerson.mockReset().mockResolvedValue(works(HOME));
    vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "true");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", CORE);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("names its paths, its proof and the rights an agent can have", async () => {
    const answer = metadata(
      new Request(`${CORE}/.well-known/oauth-authorization-server`),
    );

    expect(answer.status).toBe(200);
    await expect(answer.json()).resolves.toEqual({
      issuer: CORE,
      authorization_endpoint: `${CORE}/oauth/authorize`,
      token_endpoint: `${CORE}/oauth/token`,
      revocation_endpoint: `${CORE}/oauth/revoke`,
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

  it("shows neither while the setting is off, or on an organization's name", async () => {
    const path = "/.well-known/oauth-authorization-server";
    const other = "https://give.example";
    expect(metadata(new Request(`${other}${path}`)).status).toBe(404);
    expect((await authorize(asked(QUERY, other))).status).toBe(404);
    vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "false");
    expect(metadata(new Request(`${CORE}${path}`)).status).toBe(404);
    const closed = await answerAuthorizeRequest(asked(), ports);
    expect(closed.status).toBe(404);
    await expect(closed.text()).resolves.toContain("is switched off");
    expect(lookUpName).not.toHaveBeenCalled();
    expect(readPerson).not.toHaveBeenCalled();
  });

  it("sends staff to their organization's page with the whole question and a new id", async () => {
    const answers = await Promise.all([
      answerAuthorizeRequest(asked(), ports),
      answerAuthorizeRequest(
        asked({ ...QUERY, [REQUEST_FIELD]: "chosen by the program" }),
        ports,
      ),
    ]);

    const ids = answers.map((answer) => {
      expect(answer.status).toBe(303);
      expect(answer.headers.get("cache-control")).toBe("private, no-store");
      const place = new URL(answer.headers.get("location") ?? "", CORE);
      expect(place.origin).toBe(CORE);
      expect(place.pathname).toBe(`/${HOME}${CONNECT_PAGE}`);

      const { [REQUEST_FIELD]: id, ...rest } = Object.fromEntries(
        place.searchParams,
      );

      expect(rest).toEqual(QUERY);
      expect(place.searchParams.getAll(REQUEST_FIELD)).toHaveLength(1);

      return id;
    });

    expect(new Set(ids).size).toBe(2);
    expect(ids[1]).toMatch(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/);
    expect(lookUpName).toHaveBeenCalledWith("give.example", "website");
  });

  it.each<[string, () => void]>([
    [
      "an address nobody has",
      () => {
        lookUpName.mockResolvedValue({ kind: "refused", reason: "unknown" });
      },
    ],
    [
      "an address that isn't ready",
      () => {
        lookUpName.mockResolvedValue({ kind: "refused", reason: "not_ready" });
      },
    ],
    [
      "another organization's address",
      () => {
        lookUpName.mockResolvedValue(admitted(ELSEWHERE));
      },
    ],
    [
      "a missionary's own organization",
      () => {
        readPerson.mockResolvedValue(works(HOME, "missionary"));
      },
    ],
    [
      "nobody signed in",
      () => {
        readPerson.mockResolvedValue({ kind: "signed_out" });
      },
    ],
  ])("says one and the same for %s, and sends nobody away", async (_w, set) => {
    set();
    const answer = await answerAuthorizeRequest(asked(), ports);
    expect(answer.status).toBe(403);
    expect(answer.headers.get("location")).toBeNull();
    const page = await answer.text();
    expect(page).toContain(REFUSED);
    expect(page).not.toContain("example");
  });

  it.each<[string, Record<string, string>]>([
    ["another response type", { ...QUERY, response_type: "token" }],
    ["a plain challenge", { ...QUERY, code_challenge_method: "plain" }],
    ["a right nobody knows", { ...QUERY, scope: "accounting.everything" }],
    ["no address", { ...QUERY, resource: "" }],
    ["a redirect to a file", { ...QUERY, redirect_uri: "file:///etc/hosts" }],
  ])("stays on Core for %s", async (_what, query) => {
    const answer = await answerAuthorizeRequest(asked(query), ports);
    expect(answer.status).toBe(400);
    expect(answer.headers.get("location")).toBeNull();
    await expect(answer.text()).resolves.toContain("start again there");
    expect(readPerson).not.toHaveBeenCalled();
  });

  it("refuses a question that grows too long for the page to send back", async () => {
    const long = `${CLIENT}?path=${"/".repeat(1900)}`;
    const back = `${REDIRECT}?path=${"/".repeat(1900)}`;

    const query = new URLSearchParams({ ...QUERY, state: "s" });
    query.delete("client_id");
    query.delete("redirect_uri");

    const answer = await answerAuthorizeRequest(
      new Request(
        `${CORE}/oauth/authorize?client_id=${long}&redirect_uri=${back}&${query}`,
      ),
      ports,
    );

    expect(answer.status).toBe(400);
    expect(readPerson).not.toHaveBeenCalled();
  });

  it("asks for patience when a check can't be made", async () => {
    vi.spyOn(console, "error").mockReturnValue(undefined);

    const failures: (() => void)[] = [
      () => {
        lookUpName.mockResolvedValue({ kind: "unavailable" });
      },
      () => {
        readPerson.mockResolvedValue({ kind: "unavailable" });
      },
      () => {
        readPerson.mockRejectedValue(new Error("lost"));
      },
    ];

    for (const fail of failures) {
      fail();
      const answer = await answerAuthorizeRequest(asked(), ports);
      expect(answer.status).toBe(503);
      lookUpName.mockResolvedValue(admitted(HOME));
      readPerson.mockResolvedValue(works(HOME));
    }
  });
});
