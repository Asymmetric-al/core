import { NextRequest } from "next/server";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { withWebStudioEntry } from "../../../packages/auth/web-studio";
import { webStudioEntryRedirect } from "../../../packages/auth/web-studio-proxy";

import type { WebStudioDecision } from "../../../packages/auth/web-studio";

const ORIGIN = "https://one.asymmetric.al";
const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const ROW_A = "00000000-0000-4000-8000-0000000000a1";
const ROW_B = "00000000-0000-4000-8000-0000000000b1";

const rememberedB = {
  kind: "allow",
  assignment: {
    assignmentId: ROW_B,
    userId: "00000000-0000-4000-8000-0000000000c1",
    tenantId: TB,
    revision: "r",
    membershipRole: "staff",
    staffRole: "development",
    isTenantAdmin: false,
  },
} satisfies WebStudioDecision;

function entered(href: string, decision: WebStudioDecision) {
  const request = new NextRequest(`${ORIGIN}/admin${href}`, {
    nextConfig: { basePath: "/admin" },
  });

  return webStudioEntryRedirect(request, request.nextUrl.pathname, decision);
}

beforeEach(() => {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("with paths on, a Web Studio link from an organization's page on Core's name opens that organization, not the one the cookie remembers (issue 2671 carry item 8b)", () => {
  it.each([`/${TA}`, `/${TA}~development`])(
    "a link from a page under %s names organization A and its row",
    (addressPrefix) => {
      const href = withWebStudioEntry("/web-studio/collections/pages", {
        tenantId: TA,
        assignmentId: ROW_A,
        addressPrefix,
      });

      const query = new URL(href, ORIGIN).searchParams;
      expect(query.get("organization")).toBe(TA);
      expect(query.get("assignment")).toBe(ROW_A);
    },
  );

  it("following that link while the cookie remembers organization B sends the person to the chooser with A offered, never into B", () => {
    const href = withWebStudioEntry("/web-studio/collections/pages", {
      tenantId: TA,
      assignmentId: ROW_A,
      addressPrefix: `/${TA}`,
    });

    const target = entered(href, rememberedB);
    assert.isNotNull(target);
    expect(target.pathname).not.toBe("/admin/web-studio/collections/pages");
    expect(target.searchParams.get("from")).toBe(TA);
  });

  it("a link from a sub-role page on an organization's own name still carries the sub-role only (guard)", () => {
    const href = withWebStudioEntry("/web-studio", {
      tenantId: TA,
      assignmentId: ROW_A,
      addressPrefix: "/~development",
    });

    const query = new URL(href, ORIGIN).searchParams;
    expect(query.get("role")).toBe("development");
    expect(query.get("organization")).toBeNull();
  });
});
