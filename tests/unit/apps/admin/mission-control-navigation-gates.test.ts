import { createAuthRequests } from "../../auth/next-auth-request";
import { getNavItemsByRole } from "@asym/config/navigation";
import { isTileAllowed, tiles } from "@asym/config/tiles";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { GET as accounting } from "../../../../apps/admin/app/api/admin/accounting/route";
import { GET as approvalPolicy } from "../../../../apps/admin/app/api/admin/contribution-operations/policy/route";
import { GET as contributions } from "../../../../apps/admin/app/api/admin/contributions/route";
import { GET as crmDuplicates } from "../../../../apps/admin/app/api/admin/crm/duplicates/route";
import { GET as crmImports } from "../../../../apps/admin/app/api/admin/crm/imports/route";
import { GET as crmNotes } from "../../../../apps/admin/app/api/admin/crm/notes/route";
import { GET as crmParties } from "../../../../apps/admin/app/api/admin/crm/parties/route";
import { GET as crmRelationships } from "../../../../apps/admin/app/api/admin/crm/relationships/route";
import { GET as crmReports } from "../../../../apps/admin/app/api/admin/crm/reports/route";
import { GET as crmTasks } from "../../../../apps/admin/app/api/admin/crm/tasks/route";
import { GET as fieldAccounts } from "../../../../apps/admin/app/api/admin/field-accounts/route";
import { GET as locations } from "../../../../apps/admin/app/api/admin/locations/route";
import { GET as careDashboard } from "../../../../apps/admin/app/api/admin/member-care/dashboard/route";
import { GET as careDirectory } from "../../../../apps/admin/app/api/admin/member-care/directory/route";
import { GET as memberInvitations } from "../../../../apps/admin/app/api/admin/members/invitations/route";
import { GET as automations } from "../../../../apps/admin/app/api/admin/mission-control/automations/route";
import { GET as needsAttention } from "../../../../apps/admin/app/api/admin/mission-control/needs-attention/route";
import { GET as organizationFunds } from "../../../../apps/admin/app/api/admin/organization-funds/route";
import { GET as paymentAccounts } from "../../../../apps/admin/app/api/admin/payment-accounts/route";
import { GET as posts } from "../../../../apps/admin/app/api/admin/posts/route";
import { GET as sites } from "../../../../apps/admin/app/api/admin/sites/route";
import { GET as resourceLibrary } from "../../../../apps/admin/app/api/admin/resource-library/route";
import { GET as startingGuide } from "../../../../apps/admin/app/api/admin/starting-guide/route";
import { GET as supportConversations } from "../../../../apps/admin/app/api/admin/support/conversations/route";
import { GET as supportInboxSettings } from "../../../../apps/admin/app/api/admin/support/inbox-settings/route";
import { GET as supportReports } from "../../../../apps/admin/app/api/admin/support/reports/route";
import { GET as supportTickets } from "../../../../apps/admin/app/api/admin/support/tickets/route";
import { GET as workers } from "../../../../apps/admin/app/api/admin/workers/route";
import { GET as workflowSummaries } from "../../../../apps/admin/app/api/admin/workflows/summaries/route";
import { GET as emailConnection } from "../../../../apps/admin/app/api/email/connect/route";
import { GET as emailTemplates } from "../../../../apps/admin/app/api/email/templates/route";
import { GET as pdfTemplates } from "../../../../apps/admin/app/api/pdf-templates/route";
import {
  canEditWebStudio,
  canPublishWebStudio,
} from "../../../../apps/admin/src/cms/access/tenant-context";
import { STAFF_PERSONAS } from "../../../fixtures/staff-personas";
import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";

import type { StaffPersona } from "../../../fixtures/staff-personas";

const USER = "22222222-2222-4222-8222-222222222222";
const SUPABASE = "https://example.supabase.co";

type RouteRead = (request: NextRequest) => Promise<Response>;

const PAGE_READS = {
  "/crm": crmParties,
  "/crm/people": crmParties,
  "/crm/churches": crmParties,
  "/crm/organizations": crmParties,
  "/crm/households": crmParties,
  "/crm/tasks": crmTasks,
  "/crm/notes": crmNotes,
  "/crm/relationships": crmRelationships,
  "/crm/duplicates": crmDuplicates,
  "/crm/imports": crmImports,
  "/workers": workers,
  "/contributions": contributions,
  "/accounting": accounting,
  "/field-accounts": fieldAccounts,
  "/reports": crmReports,
  "/feed": posts,
  "/care": careDashboard,
  "/care/directory": careDirectory,
  "/care/settings": careDashboard,
  "/mobilize/locations": locations,
  "/email": emailTemplates,
  "/pdf": pdfTemplates,
  "/tasks": needsAttention,
  "/support": supportConversations,
  "/support/tickets": supportTickets,
  "/support/reports": supportReports,
  "/support/settings": supportInboxSettings,
  "/automations": automations,
  "/workflows": workflowSummaries,
  "/settings/teams": memberInvitations,
  "/settings/integrations/resend": emailConnection,
  "/settings/payments": paymentAccounts,
  "/settings/funds": organizationFunds,
  "/settings/approval-policy": approvalPolicy,
  "/settings/sites": sites,
  "/settings/resource-library": resourceLibrary,
  "/settings/starting-guide": startingGuide,
} satisfies Record<string, RouteRead>;

const PAGES_WITHOUT_A_READ = ["/", "/feed/org-updates", "/mobilize", "/events"];

const requests = createAuthRequests();
let persona: StaffPersona = STAFF_PERSONAS.finance;

async function transport(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const { origin, pathname } = new URL(request.url);

  if (origin !== SUPABASE) {
    throw new Error(`Unexpected request to ${origin}`);
  }

  if (pathname === "/auth/v1/user") {
    return Response.json({ id: USER, email: "staff@example.test" });
  }

  if (pathname === "/rest/v1/profiles") {
    return Response.json({ id: USER });
  }

  if (pathname === "/rest/v1/rpc/current_user_assignments") {
    return Response.json([
      {
        id: persona.assignmentId,
        user_id: USER,
        tenant_id: persona.tenantId,
        role: "staff",
        staff_role: persona.staffRole,
        is_tenant_admin: persona.isTenantAdmin,
        updated_at: "1",
      },
    ]);
  }

  return Response.json(
    { code: "22000", message: "Past the gate" },
    { status: 400 },
  );
}

async function pageAdmits(href: string, read: RouteRead) {
  const request = new NextRequest(`https://admin.example.test${href}`, {
    headers: {
      authorization: "Bearer staff-session",
      "x-asym-role-class": "staff",
    },
  });

  const response = await requests.inRequest(request, () => read(request));

  expect(response.status, `${href} must see a signed-in session`).not.toBe(401);

  return response.status !== 403;
}

async function openHrefs() {
  const admitted = await Promise.all(
    Object.entries(PAGE_READS).map(async ([href, read]) =>
      (await pageAdmits(href, read)) ? [href] : [],
    ),
  );

  const actor = { ...persona, userId: USER };
  const webStudio = canEditWebStudio(actor) || canPublishWebStudio(actor);
  const open = [...PAGES_WITHOUT_A_READ, ...admitted.flat()];

  if (webStudio) {
    open.push("/web-studio");
  }

  const administrationListsAPage = open.some((href) =>
    href.startsWith("/settings/"),
  );

  if (administrationListsAPage) {
    open.push("/settings");
  }

  return open.sort();
}

let restoreEnv: () => void;

beforeAll(() => {
  restoreEnv = stubSupabasePublicEnv(SUPABASE);
  vi.stubGlobal("fetch", transport);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  await requests.settle();
});

afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  restoreEnv();
});

describe.each(Object.entries(STAFF_PERSONAS))(
  "Mission Control offers %s what its pages admit",
  (_name, session) => {
    it("links exactly the pages whose server checks admit the session", async () => {
      persona = session;

      const offered = getNavItemsByRole(
        session.role,
        session.capabilities,
      ).flatMap((item) => [
        item.href,
        ...(item.items ?? []).map((sub) => sub.href),
      ]);

      expect([...new Set(offered)].sort()).toEqual(await openHrefs());
    });

    it("lists exactly the modules whose page and shortcuts all admit the session", async () => {
      persona = session;
      const open = new Set(await openHrefs());

      for (const tile of tiles.filter((entry) => !entry.unavailableReason)) {
        const allowed = isTileAllowed(tile, session.role, session.capabilities);

        expect(allowed, tile.id).toBe(open.has(tile.route));

        for (const action of allowed ? tile.quickActions : []) {
          expect(open.has(action.href), action.href).toBe(true);
        }
      }
    });
  },
);
