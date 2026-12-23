import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Server side of the tenant address (plan 5.2; AL-2675): the signed-in
 * layouts read the document scope once from what the proxy decided, and
 * server redirects keep the prefix.
 */

const requestHeaders = vi.hoisted(() => new Map<string, string>());

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The exported tenant helpers read the proxy's prefix and session cookies from Next's request store. Supply even malformed prefixes verbatim to test refusal and redirect destinations.
vi.mock("next/headers", () => ({
  headers: async () => ({
    get: (name: string) => requestHeaders.get(name) ?? null,
  }),
  cookies: async () => ({ getAll: () => [] }),
}));

const { permanentRedirectInTenant, readDocumentScope, redirectInTenant } =
  await import("../../../packages/auth/tenant-server");

const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";

const assignment = {
  assignmentId: "00000000-0000-4000-8000-000000000101",
  userId: "00000000-0000-4000-8000-0000000000a1",
  tenantId: TA,
  revision: "r1",
  membershipRole: "staff" as const,
  staffRole: "finance" as const,
  isTenantAdmin: false,
};

const auth = {
  userId: assignment.userId,
  email: null,
  tenantId: TA,
  role: "staff" as const,
  profileRole: null,
  memberships: [],
  assignment,
  assignmentDenial: null,
  profileId: "profile-1",
  isAuthenticated: true,
};

beforeEach(() => {
  requestHeaders.clear();
});

describe("readDocumentScope", () => {
  it("builds the scope from the proxy's prefix and the resolved assignment, with the server's signal for the request's session, none here (D-18, fix round 1, R3)", async () => {
    requestHeaders.set("x-asym-address-prefix", `/${TA}~finance`);

    await expect(readDocumentScope(auth)).resolves.toEqual({
      userId: assignment.userId,
      tenantId: TA,
      assignmentId: assignment.assignmentId,
      addressPrefix: `/${TA}~finance`,
      sessionSignal: null,
    });
  });

  it("names a tenant administrator, whose page retires when that ends (AL-2671, FR-108)", async () => {
    requestHeaders.set("x-asym-address-prefix", `/${TA}`);

    await expect(
      readDocumentScope({
        ...auth,
        assignment: { ...assignment, isTenantAdmin: true },
      }),
    ).resolves.toStrictEqual({
      userId: assignment.userId,
      tenantId: TA,
      assignmentId: assignment.assignmentId,
      addressPrefix: `/${TA}`,
      isTenantAdmin: true,
      sessionSignal: null,
    });
  });

  it("has no scope on a request without a tenant address", async () => {
    await expect(readDocumentScope(auth)).resolves.toBeNull();
  });

  it("fails loudly when the resolution and the address disagree", async () => {
    requestHeaders.set("x-asym-address-prefix", `/${TB}`);
    await expect(readDocumentScope(auth)).rejects.toThrow(/does not match/);

    requestHeaders.set("x-asym-address-prefix", `/${TA}`);
    await expect(
      readDocumentScope({ ...auth, assignment: null }),
    ).rejects.toThrow(/does not match/);
  });
});

describe("the prefix and suffix a request carries (council round 1, A3)", () => {
  it.each([
    ["trailing text after the prefix", `/${TA}/contributions`],
    ["trailing text after the suffix", `/${TA}~finance/x`],
    ["characters glued to the prefix", `/${TA}evil`],
  ])("refuses a prefix header with %s", async (_label, forged) => {
    requestHeaders.set("x-asym-address-prefix", forged);
    await expect(readDocumentScope(auth)).resolves.toBeNull();
  });

  it("refuses a sub-role suffix the resolved row does not carry", async () => {
    requestHeaders.set("x-asym-address-prefix", `/${TA}~finance`);
    await expect(
      readDocumentScope({
        ...auth,
        assignment: { ...assignment, staffRole: "member_care" as const },
      }),
    ).rejects.toThrow(/does not match/);
  });
});

describe("redirectInTenant", () => {
  it("keeps the document's prefix on a server redirect", async () => {
    requestHeaders.set("x-asym-address-prefix", `/${TA}`);

    await expect(
      redirectInTenant("/contributions?gift=1"),
    ).rejects.toMatchObject({
      message: "NEXT_REDIRECT",
      digest: `NEXT_REDIRECT;replace;/${TA}/contributions?gift=1;307;`,
    });
    await expect(redirectInTenant("/login")).rejects.toMatchObject({
      message: "NEXT_REDIRECT",
      digest: "NEXT_REDIRECT;replace;/login;307;",
    });
  });

  it("keeps the prefix on a permanent redirect too", async () => {
    requestHeaders.set("x-asym-address-prefix", `/${TA}`);

    await expect(permanentRedirectInTenant("/feed")).rejects.toMatchObject({
      message: "NEXT_REDIRECT",
      digest: `NEXT_REDIRECT;replace;/${TA}/feed;308;`,
    });
  });

  it("redirects unchanged on a request without a tenant address", async () => {
    await expect(redirectInTenant("/contributions")).rejects.toMatchObject({
      message: "NEXT_REDIRECT",
      digest: "NEXT_REDIRECT;replace;/contributions;307;",
    });
  });
});
