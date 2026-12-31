import { offlineRequests } from "../staff-requests";
import {
  aroundEach,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { membershipsForRole } from "../../../../../fixtures/auth-memberships";
import { SUPPORT_HUB_DEMO_TENANT_ID } from "../../../../../../packages/api/src/admin/support-hub/adapter/fixtures";
import {
  __resetInMemorySupportHubStore,
  inMemorySupportHubAdapter,
} from "../../../../../../packages/api/src/admin/support-hub/adapter";
import {
  GET as getPreferences,
  PATCH as patchPreferences,
} from "../../../../../../apps/admin/app/api/admin/support/notification-preferences/route";
import {
  DELETE as deleteView,
  PATCH as patchView,
} from "../../../../../../apps/admin/app/api/admin/support/saved-views/[id]/route";
import {
  GET as getViews,
  POST as postView,
} from "../../../../../../apps/admin/app/api/admin/support/saved-views/route";

import type { getAuthContext } from "@asym/auth/context";
import { supportSavedViewsAnswer } from "../../../../../../packages/api/src/admin/support-hub/answers";
import { runWithSupportRouteServices } from "../../../../../../packages/api/src/admin/support-hub/route-services";

const getAuthContextMock = vi.fn<typeof getAuthContext>();

aroundEach(async (run) => {
  await runWithSupportRouteServices(
    { readAuth: getAuthContextMock, adapter: inMemorySupportHubAdapter },
    run,
  );
});
// Fixture agents: Emily (admin@givehope.org) and David (care@givehope.org).

const EMILY = "agent-emily-thompson";
const DAVID = "agent-david-rodriguez";

function signIn(email: string, role: "staff" | "admin") {
  getAuthContextMock.mockResolvedValue({
    userId: `auth-${email}`,
    email,
    tenantId: SUPPORT_HUB_DEMO_TENANT_ID,
    role,
    assignment: {
      assignmentId: `assignment-${email}`,
      tenantId: SUPPORT_HUB_DEMO_TENANT_ID,
      userId: `auth-${email}`,
      membershipRole: "staff",
      staffRole: "development",
      isTenantAdmin: role === "admin",
      revision: "1",
    },
    // AL-2675: authority is the membership the request acts under.
    memberships: membershipsForRole(role, SUPPORT_HUB_DEMO_TENANT_ID),
    profileId: `profile-${email}`,
    isAuthenticated: true,
  });
}

const SESSION_COOKIE = "__Host-sb-127-auth-token=session";

function json(method: string, body: unknown): Request {
  return new Request("https://example.org/api/admin/support", {
    method,
    headers: {
      "content-type": "application/json",
      authorization: "Bearer fixture",
      cookie: SESSION_COOKIE,
    },
    body: JSON.stringify(body),
  });
}

const prefs = (agentId: string) => ({
  agentId,
  emailMentions: true,
  emailAssignments: false,
  emailDailyDigest: false,
  inAppMentions: true,
  inAppAssignments: false,
  inAppSlaWarnings: false,
});

const view = (name: string, scope: "personal" | "workspace") => ({
  name,
  slug: name.toLowerCase().replaceAll(/\s+/g, "-"),
  ownerAgentId: null,
  scope,
  filter: {
    view: "mine",
    layout: "table",
    status: "open",
    q: "",
    labelSlugs: [],
    assignee: "me",
  },
});

const params = (id: string) => ({ params: Promise.resolve({ id }) });

offlineRequests(async () => {
  throw new Error("Unexpected Support Hub request");
});

beforeEach(() => {
  __resetInMemorySupportHubStore();
});

afterEach(() => {
  __resetInMemorySupportHubStore();
  getAuthContextMock.mockReset();
});

describe("notification preferences routes", () => {
  it("lists only the staff member's own preferences and says what they can change", async () => {
    signIn("care@givehope.org", "staff");

    const response = await getPreferences(
      new Request("https://example.org/api/admin/support", {
        headers: { authorization: "Bearer fixture", cookie: SESSION_COOKIE },
      }),
    );

    const body: unknown = await response.json();
    expect(body).toMatchObject({ preferences: [{ agentId: DAVID }] });
    expect(body).toHaveProperty("access", {
      agentId: DAVID,
      canManageAll: false,
    });
  });

  it("answers 403 with a plain reason when staff change someone else's preferences", async () => {
    signIn("care@givehope.org", "staff");
    const response = await patchPreferences(json("PATCH", prefs(EMILY)));
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "You can only change your own notification preferences.",
    });

    const emily =
      await inMemorySupportHubAdapter.notificationPreferences.get(EMILY);

    expect(emily?.inAppAssignments).not.toBe(false);
  });

  it("lets an admin change another agent's preferences", async () => {
    signIn("admin@givehope.org", "admin");
    const response = await patchPreferences(json("PATCH", prefs(DAVID)));
    expect(response.status).toBe(200);
  });
});

describe("saved view routes", () => {
  it("refuses staff sharing a view with the whole workspace", async () => {
    signIn("care@givehope.org", "staff");
    const response = await postView(json("POST", view("Team", "workspace")));
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toHaveProperty(
      "error",
      "Only support admins can share a view with the whole workspace.",
    );
  });

  it("makes a staff member's new personal view theirs", async () => {
    signIn("care@givehope.org", "staff");
    const response = await postView(json("POST", view("Mine", "personal")));
    expect(response.status).toBe(201);

    await expect(response.json()).resolves.toHaveProperty(
      "savedView.ownerAgentId",
      DAVID,
    );
  });

  it("keeps the inbox a view is narrowed to, and a view without one as it was", async () => {
    signIn("care@givehope.org", "staff");
    const plain = view("Mine", "personal");

    const narrowed = {
      ...plain,
      name: "Gifts",
      filter: { ...plain.filter, view: "unassigned", inboxId: "inbox-gifts" },
    };

    for (const wanted of [plain, narrowed]) {
      const response = await postView(json("POST", wanted));
      await expect(response.json()).resolves.toMatchObject({
        savedView: { name: wanted.name, filter: wanted.filter },
      });
    }

    const response = await getViews(
      new Request("https://example.org/api/admin/support", {
        headers: { authorization: "Bearer fixture", cookie: SESSION_COOKIE },
      }),
    );

    const { savedViews } = supportSavedViewsAnswer.parse(await response.json());

    expect(
      savedViews
        .filter(({ ownerAgentId }) => ownerAgentId === DAVID)
        .map(({ filter }) => filter),
    ).toEqual([plain.filter, narrowed.filter]);
  });

  it("refuses staff renaming or deleting another agent's view", async () => {
    signIn("admin@givehope.org", "admin");

    const created = z
      .object({
        savedView: z.object({
          id: z.string(),
          ownerAgentId: z.string().nullable(),
        }),
      })
      .parse(
        await (
          await postView(json("POST", view("Emily only", "personal")))
        ).json(),
      );

    expect(created.savedView.ownerAgentId).toBe(EMILY);
    const id = created.savedView.id;

    signIn("care@givehope.org", "staff");

    const listed = z
      .object({ savedViews: z.array(z.object({ id: z.string() })) })
      .parse(
        await (
          await getViews(
            new Request("https://example.org/api/admin/support", {
              headers: {
                authorization: "Bearer fixture",
                cookie: SESSION_COOKIE,
              },
            }),
          )
        ).json(),
      );

    expect(listed.savedViews.map((row) => row.id)).not.toContain(id);

    const rename = await patchView(
      json("PATCH", view("Taken", "personal")),
      params(id),
    );

    expect(rename.status).toBe(403);

    const remove = await deleteView(
      new Request("https://example.org/api/admin/support", {
        method: "DELETE",
        headers: { authorization: "Bearer fixture", cookie: SESSION_COOKIE },
      }),
      params(id),
    );

    expect(remove.status).toBe(403);
    expect(
      (await inMemorySupportHubAdapter.savedViews.list()).some(
        (row) => row.id === id,
      ),
    ).toBe(true);
  });
});
