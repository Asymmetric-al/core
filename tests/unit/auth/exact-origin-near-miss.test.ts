import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { admitApiMutation } from "../../../packages/auth/mutation-admission";
import { trustedMutationSource } from "../../../packages/auth/request-headers";

const HOST = "app.asymmetric.al";
const PAGE = `https://${HOST}`;
const SIGNED_ROUTE = "/api/webhooks/stripe-payment-events";

function write(path: string, headers: Record<string, string>) {
  return new NextRequest(`${PAGE}${path}`, {
    method: "POST",
    headers: { host: HOST, "content-type": "application/json", ...headers },
    body: "{}",
  });
}

async function expectRefused(path: string, headers: Record<string, string>) {
  const refusal = await admitApiMutation(write(path, headers), path);
  expect(refusal?.status).toBe(403);
  await expect(refusal?.json()).resolves.toEqual({
    error: "Mutation origin not accepted.",
  });
}

async function expectAdmitted(path: string, headers: Record<string, string>) {
  await expect(
    admitApiMutation(write(path, headers), path),
  ).resolves.toBeNull();
}

describe("AL-2671 A-G8: a write with no Origin is refused when Fetch Metadata says same-site", () => {
  it.each([
    [
      "a session cookie and a Referer on this very page",
      "/api/profile",
      { cookie: "asym-session=fixture", referer: `${PAGE}/settings` },
    ],
    [
      "a bearer and no cookie",
      "/api/profile",
      { authorization: "Bearer caller" },
    ],
    ["a signed webhook route and no cookie", SIGNED_ROUTE, {}],
    [
      "a session cookie alone",
      "/api/profile",
      { cookie: "asym-session=fixture" },
    ],
  ] as const)("refuses it with %s", async (_label, path, headers) => {
    const source = { "sec-fetch-site": "same-site", ...headers };

    expect(
      trustedMutationSource(write(path, source), path === SIGNED_ROUTE),
    ).toBe(false);
    await expectRefused(path, source);
  });

  it("admits the same write when Fetch Metadata says same-origin", async () => {
    const source = {
      "sec-fetch-site": "same-origin",
      cookie: "asym-session=fixture",
    };

    expect(trustedMutationSource(write("/api/profile", source), false)).toBe(
      true,
    );
    await expectAdmitted("/api/profile", source);
  });
});

describe("AL-2671 A-G8: a write's Origin must be the page's exact address, scheme, host and port", () => {
  it.each([
    ["the same host over http:", `http://${HOST}`],
    ["the same host on another port", `https://${HOST}:8443`],
    ["a host under this one", `https://evil.${HOST}`],
    ["a host whose name ends with this one", `https://not${HOST}`],
    [
      "a foreign host beginning with this one and a dot",
      `https://${HOST}.example`,
    ],
  ])("refuses an Origin of %s", async (_label, origin) => {
    const source = {
      origin,
      cookie: "asym-session=fixture",
    };

    expect(trustedMutationSource(write("/api/profile", source), false)).toBe(
      false,
    );
    await expectRefused("/api/profile", source);
  });

  it("admits an Origin equal to the page's own", async () => {
    const source = {
      origin: PAGE,
      cookie: "asym-session=fixture",
    };

    expect(trustedMutationSource(write("/api/profile", source), false)).toBe(
      true,
    );
    await expectAdmitted("/api/profile", source);
  });
});
