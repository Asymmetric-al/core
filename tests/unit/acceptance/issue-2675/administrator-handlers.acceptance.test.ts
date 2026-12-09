/**
 * AL-2675 (WP2a), plan WP2 acceptance: "A staff member without the
 * administrator flag is refused by the email, PDF-template, automation and
 * organization-settings handlers that ask for an administrator, and one with
 * the flag is admitted and holds the contribution settings capability."
 *
 * The real handlers run with the real gates; only the verified session and
 * each handler's data layer are stubbed, so "admitted" means the handler
 * reached its data layer.
 *
 * Extended by the WP2a sweep: one representative handler of every family the
 * sweep moved off role names, with the gate plan 5.4 names (or the flag where
 * the action is the tenant administrator's, or the membership classes an
 * endpoint serves). Each is refused, before any data access and naming the
 * gate, under a membership without it, and admitted under one with it.
 *
 * D-18 (AL-2671 N6 PR 1, invariant 2): the session cookie fixture is the
 * active project's name only, with __Host- over HTTPS, as a browser sends it.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  touched: [] as string[],
  auth: vi.fn(),
  listEmailTemplates: vi.fn(),
  listPdfTemplates: vi.fn(),
  loadAutomations: vi.fn(),
  getAdminClient: vi.fn(),
  operator: null as string | null,
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  getAuthContext: h.auth,
}));
vi.mock(
  "../../../../packages/api/src/email/template-store",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    listEmailTemplates: h.listEmailTemplates,
  }),
);
vi.mock(
  "../../../../packages/api/src/pdf-templates/store",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    listPdfTemplates: h.listPdfTemplates,
  }),
);
vi.mock(
  "../../../../packages/api/src/admin/mission-control-automations/store",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    loadMissionControlAutomationDashboard: h.loadAutomations,
  }),
);
function recordingClient(label: string) {
  function query(name: string) {
    h.touched.push(`query ${label}.${name}`);
    if (name === "platform_operator_session")
      return Promise.resolve(
        h.operator
          ? { data: { operator_id: h.operator }, error: null }
          : {
              data: null,
              error: { code: "42501", message: "not an operator" },
            },
      );
    const rows = Promise.resolve({ data: [], error: null, count: 0 });
    const emptyRow = () => Promise.resolve({ data: null, error: null });
    const chain: object = new Proxy(
      {},
      {
        get: (_target, prop) => {
          if (prop === "then") return rows.then.bind(rows);
          if (prop === "single" || prop === "maybeSingle") return emptyRow;
          return () => chain;
        },
      },
    );
    return chain;
  }
  return new Proxy(
    { from: query, rpc: query },
    {
      get(target, property) {
        if (property !== "then") h.touched.push(`${label}.${String(property)}`);
        return Reflect.get(target, property);
      },
    },
  );
}

vi.mock("@asym/database/supabase/server", () => ({
  createClient: vi.fn(async () => recordingClient("server")),
}));
vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: h.getAdminClient,
}));
vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: vi.fn(() => ({})),
}));

import { GET as commentsGET } from "../../../../packages/api/src/admin/comments";
import { GET as contributionsGET } from "../../../../packages/api/src/admin/contributions";
import {
  postedPolicyPUT,
  postedChangesPOST,
  postedChangesPATCH,
} from "../../../../packages/api/src/admin/contribution-operations/posted-change-routes";
import { approvePOST as stagedGiftApprove } from "../../../../packages/api/src/admin/contributions/posting-commands";
import { POST as replayPOST } from "../../../../packages/api/src/admin/contributions/replay";
import { GET as crmGET } from "../../../../packages/api/src/admin/crm";
import { GET as crmReportsGET } from "../../../../packages/api/src/admin/crm/reports";
import { GET as automationsGET } from "../../../../packages/api/src/admin/mission-control-automations/route";
import { GET as supportTicketsGET } from "../../../../packages/api/src/admin/support/tickets";
import { GET as inboundRoutesGET } from "../../../../packages/api/src/admin/support-hub/inbound-routes";
import { GET as usersGET } from "../../../../packages/api/src/admin/users";
import { GET as notificationPolicyGET } from "../../../../packages/api/src/admin/workflows/notification-policy";
import { GET as donationsGET } from "../../../../packages/api/src/donations";
import { GET as donorPortalGET } from "../../../../packages/api/src/donor-portal";
import { GET as emailTemplatesGET } from "../../../../packages/api/src/email/templates";
import { GET as eveGovernanceGET } from "../../../../packages/api/src/eve/governance/route";
import { GET as missionaryPortalGET } from "../../../../packages/api/src/missionary-portal";
import { GET as pdfTemplatesGET } from "../../../../packages/api/src/pdf-templates";
import { hasContextCapability } from "../../../../packages/auth/context";

import type * as AuthModule from "../../../../packages/auth/context";
import type { AuthContext } from "../../../../packages/auth/context";

const TENANT = "00000000-0000-4000-8000-0000000000a1";

function staffContext(isTenantAdmin: boolean): AuthContext {
  return {
    userId: "00000000-0000-4000-8000-0000000000b1",
    email: "staff@example.test",
    tenantId: TENANT,
    role: isTenantAdmin ? "admin" : "staff",
    assignment: {
      assignmentId: "00000000-0000-4000-8000-0000000000d1",
      userId: "00000000-0000-4000-8000-0000000000b1",
      tenantId: TENANT,
      membershipRole: "staff",
      staffRole: "development",
      isTenantAdmin,
      revision: "2026-11-19T00:00:00Z",
    },
    memberships: [
      {
        tenantId: TENANT,
        role: "staff",
        staffRole: "development",
        isActive: true,
        isTenantAdmin,
      },
    ],
    profileId: "00000000-0000-4000-8000-0000000000c1",
    isAuthenticated: true,
  };
}

const SESSION = { headers: { cookie: "__Host-sb-127-auth-token=session" } };

const HANDLERS = [
  {
    name: "email templates",
    reached: () => h.listEmailTemplates,
    call: () =>
      emailTemplatesGET(
        new NextRequest(
          "https://admin.example.test/api/email/templates",
          SESSION,
        ),
      ),
  },
  {
    name: "PDF templates",
    reached: () => h.listPdfTemplates,
    call: () =>
      pdfTemplatesGET(
        new NextRequest(
          "https://admin.example.test/api/pdf-templates",
          SESSION,
        ),
      ),
  },
  {
    name: "Mission Control automations",
    reached: () => h.loadAutomations,
    call: () =>
      automationsGET(
        new NextRequest(
          "https://admin.example.test/api/admin/mission-control-automations",
          SESSION,
        ),
      ),
  },
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  h.listEmailTemplates.mockResolvedValue([]);
  h.listPdfTemplates.mockResolvedValue([]);
  h.loadAutomations.mockResolvedValue({ rules: [] });
  h.touched.length = 0;
  h.operator = null;
  h.getAdminClient.mockImplementation(() => ({
    client: recordingClient("admin"),
    error: null,
  }));
});

describe("AL-2675 WP2 acceptance: administrator handlers read the flag", () => {
  it.each(HANDLERS)(
    "$name refuses a staff member without the flag before its data layer (D-18: AL-2677 WP4b Wave 3: these handlers now run on the caller's session, so the fixture carries the selected assignment and the session cookie)",
    async ({ call, reached }) => {
      h.auth.mockResolvedValue(staffContext(false));
      const response = await call();
      expect(response.status).toBe(403);
      expect(reached()).not.toHaveBeenCalled();
    },
  );

  it.each(HANDLERS)(
    "$name admits the same staff row with the flag (D-18: AL-2677 WP4b Wave 3: these handlers now run on the caller's session, so the fixture carries the selected assignment and the session cookie)",
    async ({ call, reached }) => {
      h.auth.mockResolvedValue(staffContext(true));
      const response = await call();
      expect(response.status).toBe(200);
      expect(reached()).toHaveBeenCalledOnce();
    },
  );

  it("the flagged row holds the contribution settings capability and the unflagged one does not", () => {
    expect(
      hasContextCapability(staffContext(true), "contributions.manage_settings"),
    ).toBe(true);
    expect(
      hasContextCapability(
        staffContext(false),
        "contributions.manage_settings",
      ),
    ).toBe(false);
  });
});

type Membership = AuthContext["memberships"][number];
function member(
  role: Membership["role"],
  staffRole: Membership["staffRole"] = null,
  isTenantAdmin = false,
): AuthContext {
  // D-18: the fixture now supplies the selected assignment carried by a resolved session.
  // Each case keeps its original membership class and administrator flag, so the route permission assertions are unchanged.
  const userId = "00000000-0000-4000-8000-0000000000b2";
  return {
    userId,
    email: "member@example.test",
    tenantId: TENANT,
    role: isTenantAdmin ? "admin" : role,
    assignment: {
      assignmentId: "00000000-0000-4000-8000-0000000000d2",
      userId,
      tenantId: TENANT,
      membershipRole: role,
      staffRole,
      isTenantAdmin,
      revision: "2026-11-19T00:00:00Z",
    },
    memberships: [
      { tenantId: TENANT, role, staffRole, isActive: true, isTenantAdmin },
    ],
    profileId: "00000000-0000-4000-8000-0000000000c2",
    isAuthenticated: true,
  };
}
const url = (path: string) =>
  new NextRequest(`https://app.example.test${path}`, {
    headers: { cookie: "__Host-sb-127-auth-token=session" },
  });
const post = (path: string, body: unknown) =>
  new NextRequest(`https://app.example.test${path}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: {
      "content-type": "application/json",
      cookie: "__Host-sb-127-auth-token=session",
    },
  });

type Family = [
  family: string,
  gate: string,
  call: () => Promise<Response>,
  without: AuthContext,
  holder: AuthContext,
  expectedStatus: number,
];

/** One representative handler per family the sweep moved. */
const FAMILIES: Family[] = [
  [
    "posted gift approval policy",
    "requires contributions.manage_settings",
    () =>
      postedPolicyPUT(
        post("/api/admin/contribution-operations/policy", {
          ownershipMode: "separation_of_duties",
          stronger: [],
          suppressed: [],
          reason: "Reviewed policy",
          confirmed: true,
        }),
      ),
    member("staff", "finance"),
    member("staff", "finance", true),
    200,
  ],
  [
    "posted gift change request",
    "requires admin.gifts.manage",
    () =>
      postedChangesPOST(
        post("/api/admin/contribution-operations/posted-changes", {
          giftId: "10000000-0000-4000-8000-000000000001",
          action: "amount_correction",
          proposal: { amountCents: 100 },
          revision: 0,
          key: "10000000-0000-4000-8000-000000000002",
          reason: "Review amount",
          confirmed: true,
        }),
      ),
    member("donor"),
    member("staff", "finance"),
    200,
  ],
  [
    "posted gift decision",
    "requires contributions.approve_corrections",
    () =>
      postedChangesPATCH(
        post("/api/admin/contribution-operations/posted-changes", {
          requestId: "10000000-0000-4000-8000-000000000001",
          decision: "approve",
          reason: "Reviewed request",
          confirmed: true,
        }),
      ),
    member("staff", "finance"),
    member("staff", "finance", true),
    200,
  ],
  [
    "workflow notification policy",
    "requires the tenant administrator",
    () =>
      notificationPolicyGET(url("/api/admin/workflows/notification-policy")),
    member("staff", "development"),
    member("staff", "development", true),
    200,
  ],
  [
    "support hub inbound routes",
    "requires the tenant administrator",
    () => inboundRoutesGET(url("/api/admin/support/inbound-routes")),
    member("staff", "hr"),
    member("staff", "hr", true),
    200,
  ],
  [
    "member list (plan 5.1, R3: read-only directory for all live staff)",
    "requires a staff membership",
    () => usersGET(url("/api/admin/users?limit=10")),
    member("missionary"),
    member("staff", "development"),
    200,
  ],
  [
    "CRM",
    "requires admin.crm.manage",
    () => crmGET(url("/api/admin/crm")),
    member("donor"),
    member("staff", "mobilizer"),
    200,
  ],
  [
    "CRM reports",
    "requires admin.reports.view",
    () => crmReportsGET(url("/api/admin/crm/reports")),
    member("missionary"),
    member("staff", "hr"),
    200,
  ],
  [
    "gifts",
    "requires admin.gifts.manage",
    () => contributionsGET(url("/api/admin/contributions")),
    member("donor"),
    member("staff", "member_care"),
    200,
  ],
  [
    "staged gift approval (plan 5.4: approving posts the gift)",
    "requires contributions.apply_corrections",
    () =>
      stagedGiftApprove(
        post("/api/admin/contributions/approve", {
          stagedGiftId: "00000000-0000-4000-8000-000000000001",
          expectedUpdatedAt: "2025-01-01T00:00:00Z",
          idempotencyKey: "00000000-0000-4000-8000-000000000002",
          reason: "Approved for posting",
        }),
      ),
    member("staff", "mobilizer"),
    member("staff", "finance"),
    200,
  ],
  [
    "provider replay (plan 5.4: parked provider work)",
    "requires contributions.use_provider_actions",
    () =>
      replayPOST(
        post("/api/admin/contributions/replay", {
          receiptSendId: "00000000-0000-4000-8000-000000000003",
        }),
      ),
    member("staff", "finance"),
    member("staff", "development", true),
    404,
  ],
  [
    "support tickets",
    "requires admin.dashboard.access",
    () => supportTicketsGET(url("/api/admin/support/tickets")),
    member("donor"),
    member("staff", "hr"),
    200,
  ],
  [
    "comment moderation",
    "requires admin.dashboard.access",
    () => commentsGET(url("/api/admin/comments")),
    member("missionary"),
    member("staff", "development"),
    200,
  ],
  [
    "donations (donor) (AL-2676: donor class only)",
    "requires a donor membership",
    () => donationsGET(url("/api/donations")),
    member("missionary"),
    member("donor"),
    200,
  ],
  [
    "missionary workspace",
    "requires a missionary membership",
    () => missionaryPortalGET(url("/api/missionary/portal")),
    member("donor"),
    member("missionary"),
    404,
  ],
  [
    "donor portal",
    "requires a donor membership",
    () => donorPortalGET(url("/api/donor/portal")),
    member("missionary"),
    member("donor"),
    404,
  ],
];

describe("AL-2675 WP2a sweep: every moved handler family asks for its gate", () => {
  it.each(FAMILIES)(
    "%s: refused with 403 naming the gate (%s), before any data access",
    async (_family, gate, call, without) => {
      h.auth.mockResolvedValue(without);
      const response = await call();
      expect(response.status).toBe(403);
      expect(JSON.stringify(await response.json())).toContain(gate);
      expect(h.touched).toEqual([]);
    },
  );

  it.each(FAMILIES)(
    "%s: admitted past the gate under a membership that holds it",
    async (family, _gate, call, _without, holder, expectedStatus) => {
      h.auth.mockResolvedValue(holder);
      const response = await call();
      expect(
        h.touched,
        `admitted ${family} must reach its data layer`,
      ).toContainEqual(expect.stringMatching(/^query /));
      if (family.startsWith("posted gift")) {
        expect(h.getAdminClient).not.toHaveBeenCalled();
        expect(h.touched).toContain("server.rpc");
      }
      expect(response.status, `admitted ${family} response`).toBe(
        expectedStatus,
      );
    },
  );
});

describe("ADR-0241: the assistant (Eve) governance read is a verified platform operator's", () => {
  const OPERATOR_CHECK_ONLY = [
    "server.rpc",
    "query server.platform_operator_session",
  ];

  it("refuses a staff member without the administrator flag, with 403 naming the gate, before any data access", async () => {
    h.auth.mockResolvedValue(member("staff", "finance"));
    const response = await eveGovernanceGET(url("/api/admin/eve/governance"));
    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).toContain(
      "requires the tenant administrator",
    );
    expect(h.touched).toEqual([]);
  });

  it("refuses a tenant administrator the operator check refuses, with 403 naming the gate, before any data access", async () => {
    h.auth.mockResolvedValue(member("staff", "finance", true));
    const response = await eveGovernanceGET(url("/api/admin/eve/governance"));
    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).toContain(
      "requires a platform operator",
    );
    expect(h.touched).toEqual(OPERATOR_CHECK_ONLY);
  });

  it("admits a verified platform operator past the gate to its data layer", async () => {
    const auth = member("staff", "finance", true);
    h.auth.mockResolvedValue(auth);
    h.operator = auth.userId;
    const response = await eveGovernanceGET(url("/api/admin/eve/governance"));
    expect(h.touched.slice(0, 2)).toEqual(OPERATOR_CHECK_ONLY);
    expect(h.touched.slice(2)).toContainEqual(expect.stringMatching(/^query /));
    expect(response.status).toBe(200);
  });
});
