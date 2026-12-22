import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTenantServerReader } from "../../../packages/auth/tenant-server";

let requestHeaders: Headers;

const { readDocumentScope, redirectInTenant, tenantHref } =
  createTenantServerReader({
    headers: async () => requestHeaders,
    readSessionSignal: async () => {
      throw new Error("No request cookie store");
    },
  });

const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const USER = "00000000-0000-4000-8000-0000000000a1";

function authFor(
  tenantId: string,
  staffRole: "finance" | "development" | "member_care",
) {
  const assignment = {
    assignmentId: "00000000-0000-4000-8000-000000000101",
    userId: USER,
    tenantId,
    revision: "r1",
    membershipRole: "staff" as const,
    staffRole,
    isTenantAdmin: false,
  };

  return {
    userId: USER,
    email: null,
    tenantId,
    role: "staff" as const,
    profileRole: null,
    memberships: [],
    assignment,
    assignmentDenial: null,
    profileId: "profile-1",
    isAuthenticated: true,
  };
}

function onName(prefix: string | null) {
  requestHeaders.set("x-asym-name-tenant", TA);
  requestHeaders.set("x-asym-name-generation", "7");

  if (prefix !== null) {
    requestHeaders.set("x-asym-address-prefix", prefix);
  }
}

beforeEach(() => {
  requestHeaders = new Headers();
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("on, on an organization's name: the document scope", () => {
  it("is the name's organization at the empty prefix (base: no scope without an ID prefix)", async () => {
    onName("");
    await expect(
      readDocumentScope(authFor(TA, "member_care")),
    ).resolves.toEqual({
      userId: USER,
      tenantId: TA,
      assignmentId: "00000000-0000-4000-8000-000000000101",
      addressPrefix: "",
      generation: 7,
    });
  });

  it("names a tenant administrator, whose page retires when that ends (AL-2671, FR-108)", async () => {
    onName("");
    const auth = authFor(TA, "finance");

    await expect(
      readDocumentScope({
        ...auth,
        assignment: { ...auth.assignment, isTenantAdmin: true },
      }),
    ).resolves.toMatchObject({ addressPrefix: "", isTenantAdmin: true });
  });

  it("is the row of the sub-role at /~<sub-role> (base: no scope)", async () => {
    onName("/~finance");
    await expect(readDocumentScope(authFor(TA, "finance"))).resolves.toEqual({
      userId: USER,
      tenantId: TA,
      assignmentId: "00000000-0000-4000-8000-000000000101",
      addressPrefix: "/~finance",
      generation: 7,
    });
  });

  it("refuses a row of another sub-role, or of another organization than the name's", async () => {
    onName("/~finance");
    await expect(readDocumentScope(authFor(TA, "development"))).rejects.toThrow(
      "The resolved assignment does not match the page address",
    );
    onName("");
    await expect(readDocumentScope(authFor(TB, "finance"))).rejects.toThrow(
      "The resolved assignment does not match the page address",
    );
  });

  it.each([
    ["no prefix at all", null],
    ["an ID prefix", `/${TA}`],
    ["an ID and sub-role prefix", `/${TA}~finance`],
    ["an unknown sub-role", "/~nobody"],
    ["another case", "/~Finance"],
    ["a path, not a prefix", "/~finance/gifts"],
  ])("gives no scope for %s", async (_label, prefix) => {
    onName(prefix);
    await expect(readDocumentScope(authFor(TA, "finance"))).resolves.toBeNull();
  });
});

function onCore(prefix: string | null) {
  requestHeaders.set("x-asym-name-tenant", "core");

  if (prefix !== null) {
    requestHeaders.set("x-asym-address-prefix", prefix);
  }
}

describe("on, on Core's name: the document scope comes from the organization's ID in the address", () => {
  it("is the organization and sub-role the ID prefix names", async () => {
    onCore(`/${TA}~finance`);
    await expect(readDocumentScope(authFor(TA, "finance"))).resolves.toEqual({
      userId: USER,
      tenantId: TA,
      assignmentId: "00000000-0000-4000-8000-000000000101",
      addressPrefix: `/${TA}~finance`,
    });
    requestHeaders.set("x-asym-address-prefix", `/${TA}`);
    await expect(
      readDocumentScope(authFor(TA, "member_care")),
    ).resolves.toMatchObject({ tenantId: TA, addressPrefix: `/${TA}` });
  });

  it("refuses a row of another organization or sub-role than the ID prefix names", async () => {
    onCore(`/${TA}~finance`);
    await expect(readDocumentScope(authFor(TB, "finance"))).rejects.toThrow(
      "The resolved assignment does not match the page address",
    );
    await expect(readDocumentScope(authFor(TA, "development"))).rejects.toThrow(
      "The resolved assignment does not match the page address",
    );
  });

  it.each([
    ["no prefix at all", null],
    ["the empty prefix of an organization's name", ""],
    ["a sub-role prefix without an ID", "/~finance"],
    ["a path, not a prefix", `/${TA}~finance/gifts`],
  ])("gives no scope for %s", async (_label, prefix) => {
    onCore(prefix);
    await expect(readDocumentScope(authFor(TA, "finance"))).resolves.toBeNull();
  });

  it("builds hrefs and redirects under the ID prefix", async () => {
    onCore(`/${TA}~finance`);
    await expect(tenantHref("/gifts")).resolves.toBe(`/${TA}~finance/gifts`);
    await expect(redirectInTenant("/gifts")).rejects.toMatchObject({
      message: "NEXT_REDIRECT",
      digest: `NEXT_REDIRECT;replace;/${TA}~finance/gifts;307;`,
    });
  });
});

describe("on: server addresses carry the sub-role, never an ID", () => {
  it("builds hrefs and redirects under /~<sub-role>, and bare under the empty prefix", async () => {
    onName("/~finance");
    await expect(tenantHref("/gifts")).resolves.toBe("/~finance/gifts");
    await expect(redirectInTenant("/gifts")).rejects.toMatchObject({
      message: "NEXT_REDIRECT",
      digest: "NEXT_REDIRECT;replace;/~finance/gifts;307;",
    });
    requestHeaders.set("x-asym-address-prefix", "");
    await expect(tenantHref("/gifts")).resolves.toBe("/gifts");
    await expect(redirectInTenant("/")).rejects.toMatchObject({
      message: "NEXT_REDIRECT",
      digest: "NEXT_REDIRECT;replace;/;307;",
    });
  });
});

describe("off: today's prefix (guard)", () => {
  it("reads only the ID prefix, and no empty one", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("CORE_APP_BASE_PATH", "");
    requestHeaders.set("x-asym-address-prefix", "");
    await expect(readDocumentScope(authFor(TA, "finance"))).resolves.toBeNull();
    requestHeaders.set("x-asym-address-prefix", "/~finance");
    await expect(readDocumentScope(authFor(TA, "finance"))).resolves.toBeNull();
    await expect(tenantHref("/gifts")).resolves.toBe("/gifts");
    requestHeaders.set("x-asym-address-prefix", `/${TA}~finance`);
    await expect(tenantHref("/gifts")).resolves.toBe(`/${TA}~finance/gifts`);
  });
});
