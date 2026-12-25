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
import { staffReportAnswer } from "../../packages/api/admin/staff-report-document";
import https from "node:https";
import { expectUnusedAdminClient } from "../../../fixtures/expect-unused-admin-client";
import { createAuthRequests } from "../../auth/next-auth-request";
import { runWithOperationResources } from "../../../../packages/api/src/shared/with-operation";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { getAdminClient } from "@asym/database/supabase/admin";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { GET as commentsGET } from "../../../../packages/api/src/admin/comments";
import {
  DELETE as commentDELETE,
  PATCH as commentPATCH,
} from "../../../../packages/api/src/admin/comments/comment";
import { GET as contributionsGET } from "../../../../packages/api/src/admin/contributions";
import {
  postedPolicyPUT,
  postedChangesPOST,
  postedChangesPATCH,
} from "../../../../packages/api/src/admin/contribution-operations/posted-change-routes";
import { approvePOST as stagedGiftApprove } from "../../../../packages/api/src/admin/contributions/posting-commands";
import { GET as crmGET } from "../../../../packages/api/src/admin/crm";
import { GET as crmReportsGET } from "../../../../packages/api/src/admin/crm/reports";
import {
  DELETE as locationsDELETE,
  POST as locationsPOST,
} from "../../../../packages/api/src/admin/locations";
import {
  GET as automationsGET,
  POST as automationsPOST,
} from "../../../../packages/api/src/admin/mission-control-automations/route";
import {
  GET as paymentAccountsGET,
  POST as paymentAccountsPOST,
} from "../../../../packages/api/src/admin/payment-accounts/route";
import {
  GET as supportTicketsGET,
  POST as supportTicketsPOST,
} from "../../../../packages/api/src/admin/support/tickets";
import { POST as inboundRetryPOST } from "../../../../packages/api/src/admin/support-hub/inbound-retry";
import {
  DELETE as inboundRouteDELETE,
  PATCH as inboundRoutePATCH,
} from "../../../../packages/api/src/admin/support-hub/inbound-route";
import {
  GET as inboundRoutesGET,
  POST as inboundRoutesPOST,
} from "../../../../packages/api/src/admin/support-hub/inbound-routes";
import {
  bulkMovePOST,
  POST as movePOST,
  retryPOST as moveRetryPOST,
} from "../../../../packages/api/src/admin/support-hub/move";
import { GET as usersGET } from "../../../../packages/api/src/admin/users";
import { POST_CREATE as workerPOST } from "../../../../packages/api/src/admin/workers/commands";
import {
  GET as notificationPolicyGET,
  PUT as notificationPolicyPUT,
} from "../../../../packages/api/src/admin/workflows/notification-policy";
import {
  activatePOST as domainActivatePOST,
  cancelPOST as domainCancelPOST,
  checkPOST as domainCheckPOST,
} from "../../../../packages/api/src/domains/admin-routes";
import { GET as donationsGET } from "../../../../packages/api/src/donations";
import {
  GET as donorPortalGET,
  PATCH as donorPortalPATCH,
} from "../../../../packages/api/src/donor-portal";
import { DELETE as emailConnectionDELETE } from "../../../../packages/api/src/email/connect";
import {
  DELETE_TEMPLATE as emailTemplateDELETE,
  GET as emailTemplatesGET,
  PATCH_TEMPLATE as emailTemplatePATCH,
  POST as emailTemplatesPOST,
  POST_DUPLICATE as emailTemplateDuplicatePOST,
  POST_EXPORT as emailTemplateExportPOST,
  POST_RESTORE as emailTemplateRestorePOST,
} from "../../../../packages/api/src/email/templates";
import { GET as eveGovernanceGET } from "../../../../packages/api/src/eve/governance/route";
import { GET as missionaryPortalGET } from "../../../../packages/api/src/missionary-portal";
import {
  DELETE_TEMPLATE as pdfTemplateDELETE,
  GET as pdfTemplatesGET,
  POST as pdfTemplatesPOST,
  PUT_TEMPLATE as pdfTemplatePUT,
} from "../../../../packages/api/src/pdf-templates";
import {
  POST_NATIVE_PREVIEW as pdfPreviewPOST,
  POST_NATIVE_RENDER as pdfRenderPOST,
} from "../../../../packages/api/src/pdf-templates/native";
import { POST as postsPOST } from "../../../../packages/api/src/posts";
import {
  DELETE as postDELETE,
  PATCH as postPATCH,
} from "../../../../packages/api/src/posts/post";
import {
  GET_RECEIPT_FILE_PDF as receiptPdfGET,
  GET_RECEIPT_FILE_STATE as receiptStateGET,
} from "../../../../packages/api/src/receipt-files/staff-route";
import { hasContextCapability } from "../../../../packages/auth/context";
import type * as AuthModule from "../../../../packages/auth/context";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unused-admin-client-fixture");
});

afterAll(expectUnusedAdminClient);

type HandlerFixture = {
  touched: string[];
  getAdminClient: ReturnType<typeof vi.fn<typeof getAdminClient>>;
  operator: string | null;
};

const h: HandlerFixture = {
  touched: [],
  getAdminClient: vi.fn(getAdminClient),
  operator: null,
};

const requests = createAuthRequests();
let session: AuthModule.AuthContext | undefined;
const unexpected: string[] = [];
const project = "http://127.0.0.1:54321";

function inSession(call: () => Promise<Response>) {
  const headers = {
    host: "admin.example.test",
    "x-forwarded-proto": "https",
    cookie: `__Host-sb-127-auth-token=${encodeURIComponent(
      JSON.stringify({
        access_token: "staff-session",
        refresh_token: "unused",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      }),
    )}`,
  };

  return runWithOperationResources(
    { createAuditLogger, getAdminClient: h.getAdminClient },
    () =>
      requests.inRequest(
        new Request("https://admin.example.test", { headers }),
        call,
      ),
  );
}

async function readSession(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const { origin, pathname, searchParams } = new URL(request.url);
  const assignment = session?.assignment;

  if (
    origin === project &&
    request.headers.get("apikey") === "admin-anon" &&
    request.headers.get("authorization") === "Bearer staff-session" &&
    session &&
    assignment
  ) {
    if (
      !request.headers.has("x-asym-tenant") &&
      !request.headers.has("x-asym-assignment")
    ) {
      if (
        request.method === "GET" &&
        !searchParams.size &&
        pathname === "/auth/v1/user"
      ) {
        return Response.json({ id: session.userId, email: session.email });
      }

      if (
        request.method === "GET" &&
        pathname === "/rest/v1/profiles" &&
        searchParams.size === 2 &&
        searchParams.get("user_id") === `eq.${session.userId}` &&
        searchParams.get("select") === "id"
      ) {
        return Response.json({ id: session.profileId });
      }

      if (
        request.method === "POST" &&
        pathname === "/rest/v1/rpc/check_staff_session" &&
        !searchParams.size
      ) {
        h.touched.push("staff session");

        return Response.json({
          state: "active",
          user_id: session.userId,
          session_id: "00000000-0000-4000-8000-0000000000f1",
        });
      }

      if (
        request.method === "POST" &&
        pathname === "/rest/v1/rpc/current_user_assignments" &&
        !searchParams.size &&
        (await request.text()) === "{}"
      ) {
        return Response.json([
          {
            id: assignment.assignmentId,
            user_id: assignment.userId,
            tenant_id: assignment.tenantId,
            role: assignment.membershipRole,
            staff_role: assignment.staffRole,
            is_tenant_admin: assignment.isTenantAdmin,
            updated_at: assignment.revision,
          },
        ]);
      }
    }

    if (
      request.headers.get("x-asym-tenant") === assignment.tenantId &&
      request.headers.get("x-asym-assignment") === assignment.assignmentId
    ) {
      const command = `${request.method} ${pathname}`;

      if (command === "POST /rest/v1/rpc/platform_operator_session") {
        h.touched.push("server.rpc", "query server.platform_operator_session");

        return h.operator
          ? Response.json({ operator_id: h.operator })
          : Response.json(
              { code: "42501", message: "not an operator" },
              { status: 403 },
            );
      }

      if (dataRequests.has(command)) {
        const name = pathname.split("/").at(-1);
        h.touched.push(
          pathname.startsWith("/rest/v1/rpc/") ? "server.rpc" : "server.from",
          `query server.${name}`,
        );

        if (name === "staff_giving_report_snapshot") {
          return staffReportAnswer({}, await request.json());
        }

        return Response.json(
          request.headers.get("accept") === "application/vnd.pgrst.object+json"
            ? null
            : [],
          { headers: { "content-range": "*/0" } },
        );
      }
    }
  }

  unexpected.push(`${request.method} ${pathname}`);
  throw new Error("Unexpected session read");
}

const dataRequests = new Set([
  "GET /rest/v1/donations",
  "GET /rest/v1/donors",
  "GET /rest/v1/email_templates",
  "GET /rest/v1/eve_audit_events",
  "GET /rest/v1/eve_run_summaries",
  "GET /rest/v1/field_policies",
  "GET /rest/v1/mission_control_automation_activity_logs",
  "GET /rest/v1/mission_control_automation_rules",
  "GET /rest/v1/pdf_templates",
  "GET /rest/v1/post_comments",
  "GET /rest/v1/profiles",
  "GET /rest/v1/support_inbound_routes",
  "GET /rest/v1/support_tickets",
  "GET /rest/v1/workflow_notification_policies",
  "POST /rest/v1/rpc/approve_and_post_staged_gift",
  "POST /rest/v1/rpc/decide_contribution_change_request",
  "POST /rest/v1/rpc/donor_own_donations",
  "POST /rest/v1/rpc/staff_giving_report_snapshot",
  "POST /rest/v1/rpc/read_eve_governance_snapshot_for_session",
  "POST /rest/v1/rpc/request_contribution_change",
  "POST /rest/v1/rpc/set_contribution_approval_policy",
  "POST /rest/v1/rpc/staff_contribution_list",
  "POST /rest/v1/rpc/tenant_member_directory",
]);

const TENANT = "00000000-0000-4000-8000-0000000000a1";

function staffContext(isTenantAdmin: boolean): AuthModule.AuthContext {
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

function sessionHeaders() {
  if (!session?.assignment) {
    throw new Error("Expected an assigned membership");
  }

  return {
    cookie: "__Host-sb-127-auth-token=session",
    "x-asym-role-class": session.assignment.membershipRole,
  };
}

const HANDLERS = [
  {
    name: "email templates",
    reached: () =>
      h.touched.filter((call) => call === "query server.email_templates"),
    call: () =>
      emailTemplatesGET(
        new NextRequest("https://admin.example.test/api/email/templates", {
          headers: sessionHeaders(),
        }),
      ),
  },
  {
    name: "PDF templates",
    reached: () =>
      h.touched.filter((call) => call === "query server.pdf_templates"),
    call: () =>
      pdfTemplatesGET(
        new NextRequest("https://admin.example.test/api/pdf-templates", {
          headers: sessionHeaders(),
        }),
      ),
  },
  {
    name: "Mission Control automations",
    reached: () =>
      h.touched.filter(
        (call) => call === "query server.mission_control_automation_rules",
      ),
    call: () =>
      automationsGET(
        new NextRequest(
          "https://admin.example.test/api/admin/mission-control-automations",
          { headers: sessionHeaders() },
        ),
      ),
  },
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  session = undefined;
  unexpected.length = 0;
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", project);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "admin-anon");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubGlobal("fetch", readSession);
  h.touched.length = 0;
  h.operator = null;
});

afterEach(async () => {
  try {
    await requests.settle();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.join(", ")}`);
  }
});

describe("AL-2675 WP2 acceptance: administrator handlers read the flag", () => {
  it.each(HANDLERS)(
    "$name refuses a staff member without the flag before its data layer (D-18: AL-2677 WP4b Wave 3: these handlers now run on the caller's session, so the fixture carries the selected assignment and the session cookie)",
    async ({ call, reached }) => {
      session = staffContext(false);
      const response = await inSession(call);
      expect(response.status).toBe(403);
      expect(reached()).toEqual([]);
    },
  );

  it.each(HANDLERS)(
    "$name admits the same staff row with the flag (D-18: AL-2677 WP4b Wave 3: these handlers now run on the caller's session, so the fixture carries the selected assignment and the session cookie)",
    async ({ call, reached }) => {
      session = staffContext(true);
      const response = await inSession(call);
      expect(response.status).toBe(200);
      expect(reached()).toHaveLength(1);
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

type Membership = AuthModule.AuthContext["memberships"][number];

function member(
  role: Membership["role"],
  staffRole: Membership["staffRole"] = null,
  isTenantAdmin = false,
): AuthModule.AuthContext {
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
    headers: sessionHeaders(),
  });

const post = (path: string, body: unknown) =>
  new NextRequest(`https://app.example.test${path}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: {
      "content-type": "application/json",
      ...sessionHeaders(),
    },
  });

type Family = [
  family: string,
  gate: string,
  call: () => Promise<Response>,
  without: AuthModule.AuthContext,
  holder: AuthModule.AuthContext,
  expectedStatus: number,
];

/** One representative handler per family the sweep moved. */
const POSTED_GIFTS: Family[] = [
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
];

const OTHER_FAMILIES: Family[] = [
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
  it.each([...POSTED_GIFTS, ...OTHER_FAMILIES])(
    "%s: refused with 403 naming the gate (%s), before any data access",
    async (_family, gate, call, without) => {
      session = without;
      const response = await inSession(call);
      expect(response.status).toBe(403);
      expect(JSON.stringify(await response.json())).toContain(gate);
      expect(h.touched).toEqual([]);
    },
  );

  it.each(POSTED_GIFTS)(
    "%s: admitted past the gate under a membership that holds it",
    async (family, _gate, call, _without, holder, expectedStatus) => {
      session = holder;
      const response = await inSession(call);
      expect(
        h.touched,
        `admitted ${family} must reach its data layer`,
      ).toContainEqual(expect.stringMatching(/^query /));

      expect(h.getAdminClient).not.toHaveBeenCalled();
      expect(h.touched).toContain("server.rpc");

      expect(response.status, `admitted ${family} response`).toBe(
        expectedStatus,
      );
    },
  );

  it.each(OTHER_FAMILIES)(
    "%s: admitted past the gate under a membership that holds it",
    async (family, _gate, call, _without, holder, expectedStatus) => {
      session = holder;
      const response = await inSession(call);
      expect(
        h.touched,
        `admitted ${family} must reach its data layer`,
      ).toContainEqual(expect.stringMatching(/^query /));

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
    session = member("staff", "finance");

    const response = await inSession(() =>
      eveGovernanceGET(url("/api/admin/eve/governance")),
    );

    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).toContain(
      "requires the tenant administrator",
    );
    expect(h.touched).toEqual([]);
  });

  it("refuses a tenant administrator the operator check refuses, with 403 naming the gate, before any data access", async () => {
    session = member("staff", "finance", true);

    const response = await inSession(() =>
      eveGovernanceGET(url("/api/admin/eve/governance")),
    );

    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).toContain(
      "requires a platform operator",
    );
    expect(h.touched).toEqual([...OPERATOR_CHECK_ONLY, "staff session"]);
  });

  it("admits a verified platform operator past the gate to its data layer", async () => {
    const auth = member("staff", "finance", true);
    session = auth;
    h.operator = auth.userId;

    const response = await inSession(() =>
      eveGovernanceGET(url("/api/admin/eve/governance")),
    );

    expect(h.touched.slice(0, 2)).toEqual(OPERATOR_CHECK_ONLY);
    expect(h.touched.slice(2)).toContainEqual(expect.stringMatching(/^query /));
    expect(response.status).toBe(200);
  });
});

const ID = "10000000-0000-4000-8000-000000000003";

function send(method: string, body?: unknown) {
  return new NextRequest("https://app.example.test/api/refusal", {
    method,
    headers: {
      ...sessionHeaders(),
      ...(body !== undefined && { "content-type": "application/json" }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

const params = <Params extends Record<string, string>>(values: Params) => ({
  params: Promise.resolve(values),
});

type Refusal = [
  action: string,
  right: string,
  call: () => Promise<Response>,
  without: AuthModule.AuthContext,
];

const REFUSALS: Refusal[] = [
  [
    "payment accounts read",
    "requires payments.manage_account",
    () => paymentAccountsGET(send("GET")),
    member("staff", "finance"),
  ],
  [
    "payment account onboarding",
    "requires payments.manage_account",
    () =>
      paymentAccountsPOST(
        send("POST", { legal_entity_id: ID, reason: "Open the account" }),
      ),
    member("staff", "finance"),
  ],
  [
    "domain check",
    "requires sites.manage",
    () => domainCheckPOST(send("POST", { attemptId: ID })),
    member("staff", "development"),
  ],
  [
    "domain cancel",
    "requires sites.manage",
    () => domainCancelPOST(send("POST", { attemptId: ID })),
    member("staff", "development"),
  ],
  [
    "domain activate",
    "requires sites.manage",
    () => domainActivatePOST(send("POST", { host: "give.example.test" })),
    member("staff", "development"),
  ],
  [
    "email template create",
    "requires the tenant administrator",
    () =>
      emailTemplatesPOST(send("POST", { name: "Welcome", subject: "Hello" })),
    member("staff", "development"),
  ],
  [
    "email template change",
    "requires the tenant administrator",
    () =>
      emailTemplatePATCH(
        send("PATCH", { name: "Welcome" }),
        params({ templateId: ID }),
      ),
    member("staff", "development"),
  ],
  [
    "email template delete",
    "requires the tenant administrator",
    () => emailTemplateDELETE(send("DELETE"), params({ templateId: ID })),
    member("staff", "development"),
  ],
  [
    "email template copy",
    "requires the tenant administrator",
    () => emailTemplateDuplicatePOST(send("POST"), params({ templateId: ID })),
    member("staff", "development"),
  ],
  [
    "email template restore",
    "requires the tenant administrator",
    () =>
      emailTemplateRestorePOST(
        send("POST"),
        params({ templateId: ID, version: "2" }),
      ),
    member("staff", "development"),
  ],
  [
    "email template export",
    "requires the tenant administrator",
    () => emailTemplateExportPOST(send("POST"), params({ templateId: ID })),
    member("staff", "development"),
  ],
  [
    "email connection disconnect",
    "requires the tenant administrator",
    () => emailConnectionDELETE(send("DELETE")),
    member("staff", "development"),
  ],
  [
    "PDF template create",
    "requires the tenant administrator",
    () => pdfTemplatesPOST(send("POST", { name: "Receipt", design: {} })),
    member("staff", "development"),
  ],
  [
    "PDF template change",
    "requires the tenant administrator",
    () =>
      pdfTemplatePUT(
        send("PUT", { name: "Receipt" }),
        params({ templateId: ID }),
      ),
    member("staff", "development"),
  ],
  [
    "PDF template archive",
    "requires the tenant administrator",
    () => pdfTemplateDELETE(send("DELETE"), params({ templateId: ID })),
    member("staff", "development"),
  ],
  [
    "PDF preview",
    "requires the tenant administrator",
    () => pdfPreviewPOST(send("POST", { template: {} })),
    member("staff", "development"),
  ],
  [
    "PDF render",
    "requires the tenant administrator",
    () => pdfRenderPOST(send("POST", { template: {}, renderId: "render-1" })),
    member("staff", "development"),
  ],
  [
    "automation create",
    "requires the tenant administrator",
    () => automationsPOST(send("POST", { rule: { name: "Thank donors" } })),
    member("staff", "development"),
  ],
  [
    "notification policy change",
    "requires the tenant administrator",
    () => notificationPolicyPUT(send("PUT", { muteFailed: ["giving"] })),
    member("staff", "development"),
  ],
  [
    "inbound route change",
    "requires the tenant administrator",
    () =>
      inboundRoutePATCH(
        send("PATCH", { isActive: false }),
        params({ routeId: ID }),
      ),
    member("staff", "development"),
  ],
  [
    "inbound route delete",
    "requires the tenant administrator",
    () => inboundRouteDELETE(send("DELETE"), params({ routeId: ID })),
    member("staff", "development"),
  ],
  [
    "worker create",
    "Only staff with the Restrict publication permission",
    () =>
      workerPOST(
        send("POST", {
          displayName: "A Worker",
          legalName: "A Worker",
          reason: "New worker",
        }),
      ),
    member("staff", "hr"),
  ],
  [
    "receipt file state",
    "requires admin.gifts.manage",
    () => receiptStateGET(send("GET"), params({ contributionId: ID })),
    member("missionary"),
  ],
  [
    "receipt file download",
    "requires admin.gifts.manage",
    () => receiptPdfGET(send("GET"), params({ contributionId: ID })),
    member("missionary"),
  ],
  [
    "location save",
    "requires admin.dashboard.access",
    () =>
      locationsPOST(
        send("POST", {
          title: "Base",
          lat: 1,
          lng: 2,
          type: "custom",
          status: "draft",
        }),
      ),
    member("missionary"),
  ],
  [
    "location delete",
    "requires admin.dashboard.access",
    () => locationsDELETE(send("DELETE", { id: ID })),
    member("missionary"),
  ],
  [
    "comment change",
    "requires admin.dashboard.access",
    () =>
      commentPATCH(
        send("PATCH", { content: "Edited" }),
        params({ commentId: ID }),
      ),
    member("missionary"),
  ],
  [
    "comment delete",
    "requires admin.dashboard.access",
    () => commentDELETE(send("DELETE"), params({ commentId: ID })),
    member("missionary"),
  ],
  [
    "support ticket create",
    "requires admin.dashboard.access",
    () =>
      supportTicketsPOST(
        send("POST", { subject: "Help", description: "Please help" }),
      ),
    member("missionary"),
  ],
  [
    "inbound route save",
    "requires admin.dashboard.access",
    () =>
      inboundRoutesPOST(
        send("POST", {
          inboundEmailRowId: ID,
          inboxId: ID,
          scope: "recipient",
          matchValue: "help@example.test",
        }),
      ),
    member("missionary"),
  ],
  [
    "inbound email retry",
    "requires admin.dashboard.access",
    () =>
      inboundRetryPOST(send("POST", { inboundEmailRowId: ID, kind: "body" })),
    member("missionary"),
  ],
  [
    "conversation move",
    "requires admin.dashboard.access",
    () =>
      movePOST(
        send("POST", {
          conversationId: ID,
          destinationInboxId: ID,
          reason: "Wrong inbox",
        }),
      ),
    member("missionary"),
  ],
  [
    "conversation bulk move",
    "requires admin.dashboard.access",
    () =>
      bulkMovePOST(
        send("POST", {
          conversationIds: [ID],
          destinationInboxId: ID,
          reason: "Wrong inbox",
        }),
      ),
    member("missionary"),
  ],
  [
    "conversation move retry",
    "requires admin.dashboard.access",
    () => moveRetryPOST(send("POST", { batchOperationId: ID })),
    member("missionary"),
  ],
  [
    "ministry update create",
    "requires a missionary membership",
    () => postsPOST(send("POST", { content: "News" })),
    member("staff", "development"),
  ],
  [
    "ministry update change",
    "requires a missionary membership",
    () => postPATCH(send("PATCH", { content: "News" }), params({ postId: ID })),
    member("staff", "development"),
  ],
  [
    "ministry update delete",
    "requires a missionary membership",
    () => postDELETE(send("DELETE"), params({ postId: ID })),
    member("staff", "development"),
  ],
  [
    "donor portal profile change",
    "requires a donor membership",
    () => donorPortalPATCH(send("PATCH", { firstName: "Ada" })),
    member("missionary"),
  ],
];

describe("AL-3537: an action guarded by one right refuses a signed-in caller who holds others", () => {
  it.each(REFUSALS)(
    "%s: refused with 403 naming the right (%s), before any data access",
    async (_action, right, call, without) => {
      const httpsRequest = vi.spyOn(https, "request");
      onTestFinished(() => httpsRequest.mockRestore());
      session = without;
      const response = await inSession(call);
      expect(response.status).toBe(403);
      expect(JSON.stringify(await response.json())).toContain(right);
      expect(h.touched).toEqual([]);
      expect(h.getAdminClient).not.toHaveBeenCalled();
      expect(httpsRequest).not.toHaveBeenCalled();
    },
  );
});
