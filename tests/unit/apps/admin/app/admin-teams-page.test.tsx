// @vitest-environment jsdom
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";
import { withAppBasePath } from "@asym/database/app-base-path";
import { Toaster } from "@asym/ui/components/shadcn/sonner";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import TeamsPage from "../../../../../apps/admin/app/(app)/settings/teams/page-client";
import { READ_FAILED_TOO } from "../../../../../apps/admin/features/mission-control/unconfirmed-write-alert";
import { forgetUnconfirmedWrites } from "../../../../../apps/admin/features/mission-control/use-reread-after-unknown";
import type { Worker } from "../../../../../apps/admin/features/mission-control/workers/workers-api";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { toast } from "../../../../../packages/ui/node_modules/sonner/dist/index.js";

const workspace = {
  role: "admin",
  canManageMembers: true,
  currentMembershipId: "m-self",
  userId: "u-self",
  pathname: "/00000000-0000-4000-8000-000000000001/settings/teams",
};

type MemberReply = {
  ok: boolean;
  status?: number;
  json?: () => Promise<object>;
};

const fetchMock =
  vi.fn<(url: string, init?: RequestInit) => Promise<MemberReply>>();

let client: QueryClient;

const MARIA = "00000000-0000-4000-8000-00000000c001";
const PETER = "00000000-0000-4000-8000-00000000c002";

const workerRoutes = { served: false };

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";

    if (method === "GET" && url === withAppBasePath("/api/auth/session")) {
      return Response.json({
        user: { id: workspace.userId, email: "ada@example.org" },
      });
    }

    const reads = [
      "/api/admin/worker-clearance",
      "/api/admin/users?limit=100&offset=0&directory=teams",
      "/api/admin/users?limit=100&offset=100&directory=teams",
      "/api/admin/members/invitations",
    ];

    const writes = [
      "/api/admin/members/invitations",
      "/api/admin/members/role",
      "/api/admin/members/revoke",
      "/api/admin/members/invitations/inv-pending-1/revoke",
    ];

    if (workerRoutes.served) {
      reads.push("/api/admin/workers");
      writes.push(
        `/api/admin/workers/${MARIA}/invite`,
        `/api/admin/workers/${PETER}/invite`,
      );
    }

    if (
      (method === "GET" && reads.map(withAppBasePath).includes(url)) ||
      (method === "PUT" &&
        url === withAppBasePath("/api/admin/worker-clearance/roles")) ||
      (method === "POST" && writes.map(withAppBasePath).includes(url))
    ) {
      return await fetchMock(url, init);
    }

    unexpected = new Error(`Unexpected request: ${method} ${url}`);

    throw unexpected;
  });
  fetchMock.mockReset().mockImplementation(async (url: string) => {
    if (url.startsWith("/api/admin/members/invitations")) {
      return { ok: true, json: async () => ({ invitations: [] }) };
    }

    return { ok: true, json: async () => ({ users: [] }) };
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});

let unexpected: Error | undefined;

afterEach(() => {
  cleanup();
  client.clear();
  forgetUnconfirmedWrites();
  window.localStorage.clear();
  window.sessionStorage.clear();
  workspace.role = "admin";
  workspace.canManageMembers = true;
  workspace.currentMembershipId = "m-self";
  workspace.userId = "u-self";
  workspace.pathname = "/00000000-0000-4000-8000-000000000001/settings/teams";
  workerRoutes.served = false;
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();

  vi.unstubAllEnvs();
  const failure = unexpected;
  unexpected = undefined;

  if (failure) {
    throw failure;
  }
});

function show() {
  return render(
    <QueryClientProvider client={client}>
      <PathnameContext.Provider value={workspace.pathname}>
        <MCProvider
          initialState={createMCBootstrapState({
            ...workspace,
            tenantId: "t-1",
            email: "ada@example.org",
          })}
        >
          <TeamsPage />
        </MCProvider>
      </PathnameContext.Provider>
    </QueryClientProvider>,
  );
}

function unavailable(element: HTMLElement) {
  return (
    ("disabled" in element && element.disabled === true) ||
    element.getAttribute("aria-disabled") === "true"
  );
}

function worker(
  assignmentId: string,
  displayName: string,
  overrides: Partial<Worker> = {},
): Worker {
  return {
    assignmentId,
    partyId: assignmentId.replace("c0", "d0"),
    displayName,
    publicAlias: null,
    securityLevel: "standard",
    securityLevelSource: "manual",
    doNotPublish: false,
    hasLegalIdentity: null,
    hasLogin: false,
    createdAt: "2026-11-26T00:00:00+00:00",
    ...overrides,
  };
}

async function chooseClass(
  view: ReturnType<typeof show>,
  name: "Staff" | "Missionary",
) {
  fireEvent.click(view.getByRole("combobox", { name: "Membership class" }));
  const option = await view.findByRole("option", { name });
  fireEvent.pointerDown(option, { pointerType: "mouse" });
  fireEvent.click(option);
}

async function openWorkerPicker(view: ReturnType<typeof show>) {
  const picker = await view.findByRole("combobox", { name: "Worker record" });
  await waitFor(() => expect(unavailable(picker)).toBe(false));
  fireEvent.click(picker);
  await view.findAllByRole("option");

  return picker;
}

async function chooseWorker(view: ReturnType<typeof show>, name: RegExp) {
  const picker = await openWorkerPicker(view);
  fireEvent.click(await view.findByRole("option", { name }));
  await waitFor(() => expect(picker.textContent).toMatch(name));
}

describe("Members screen", () => {
  it("finds a member without typing the accents (FR-76)", async () => {
    const member = (key: string, name: string) => ({
      id: `u-${key}`,
      membership_id: `m-${key}`,
      user_id: `u-${key}`,
      tenant_id: "t-1",
      display_name: name,
      email: `${key}@example.org`,
      role: "staff",
      staff_role: "finance",
      is_tenant_admin: false,
      updated_at: "2026-11-23T09:00:00.000Z",
    });

    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      json: async () =>
        url.startsWith("/api/admin/members/invitations")
          ? { invitations: [] }
          : { users: [member("a", "Ana Quiñones"), member("b", "Sam Other")] },
    }));

    const view = show();
    await view.findByText("Sam Other");
    fireEvent.change(view.getByLabelText("Search members"), {
      target: { value: "quinones" },
    });
    expect(view.getByText("Ana Quiñones")).toBeTruthy();
    expect(view.queryByText("Sam Other")).toBeNull();
  });

  it("renders the Members heading, lists staff and missionaries keyed by membership_id, and never collapses multi-row people", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/admin/members/invitations")) {
        return { ok: true, json: async () => ({ invitations: [] }) };
      }

      return {
        ok: true,
        json: async () => ({
          users: [
            {
              id: "u-dual",
              membership_id: "m-dual-fin",
              user_id: "u-dual",
              tenant_id: "t-1",
              display_name: "Alex Dual",
              email: "alex@example.org",
              role: "staff",
              staff_role: "finance",
              is_tenant_admin: false,
              updated_at: "2026-11-23T09:00:00.000Z",
            },
            {
              id: "u-dual",
              membership_id: "m-dual-miss",
              user_id: "u-dual",
              tenant_id: "t-1",
              display_name: "Alex Dual",
              email: "alex@example.org",
              role: "missionary",
              staff_role: null,
              is_tenant_admin: false,
              updated_at: "2026-11-23T09:00:01.000Z",
            },
            {
              id: "u-self",
              membership_id: "m-self",
              user_id: "u-self",
              tenant_id: "t-1",
              display_name: "Ada Admin",
              email: "ada@example.org",
              role: "admin",
              staff_role: "development",
              is_tenant_admin: true,
              updated_at: "2026-11-23T09:00:02.000Z",
            },
          ],
        }),
      };
    });

    const view = show();
    expect(
      view.getByRole("heading", { level: 1, name: "Members" }),
    ).toBeTruthy();
    expect(
      view.getByRole("heading", { level: 2, name: "Active memberships" }),
    ).toBeTruthy();
    expect(view.getByLabelText("Search members")).toBeTruthy();

    const dualCells = await view.findAllByText("Alex Dual");
    expect(dualCells).toHaveLength(2);
    expect(
      view.getByText(/once per active staff or missionary membership/i),
    ).toBeTruthy();
    expect(view.getByText("Finance")).toBeTruthy();
    expect(view.getByText("Missionary")).toBeTruthy();
    expect(view.getByText("Administrator")).toBeTruthy();
    expect(view.getByText("Fundraising")).toBeTruthy();
    expect(view.getByRole("button", { name: /invite member/i })).toBeTruthy();
    expect(view.getByRole("button", { name: /give up admin/i })).toBeTruthy();
  });

  it.each([
    [
      "an administrator",
      { role: "admin", canManageMembers: true, currentMembershipId: "m-self" },
      ["Change role", "Revoke"],
    ],
    [
      "a finance member",
      {
        role: "finance",
        canManageMembers: false,
        currentMembershipId: "m-fin",
      },
      [],
    ],
  ])(
    "on a phone, offers %s only the member controls they may use",
    async (_who, viewer, controls) => {
      vi.stubGlobal("innerWidth", 390);
      Object.assign(workspace, viewer);
      fetchMock.mockImplementation(async (url: string) => {
        if (url.startsWith("/api/admin/members/invitations")) {
          return { ok: true, json: async () => ({ invitations: [] }) };
        }

        return {
          ok: true,
          json: async () => ({
            users: [
              {
                id: "u-1",
                membership_id: "m-1",
                user_id: "u-1",
                tenant_id: "t-1",
                display_name: "Zoe Staff",
                email: "zoe@example.org",
                role: "staff",
                staff_role: "development",
                is_tenant_admin: false,
                updated_at: "2026-11-23T09:00:00.000Z",
              },
            ],
          }),
        };
      });

      const view = show();
      await expect(view.findByText("Zoe Staff")).resolves.toBeTruthy();
      expect(view.getByRole("combobox", { name: "Sort members" })).toBeTruthy();
      expect(
        view
          .queryAllByRole("button", { name: /change role|revoke/i })
          .map((button) => button.textContent),
      ).toEqual(controls);
    },
  );

  it("R3: lets a non-administrator staff member view the Members list read-only with zero management controls and zero invitation fetches", async () => {
    workspace.role = "finance";
    workspace.canManageMembers = false;
    workspace.currentMembershipId = "m-fin";

    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        users: [
          {
            id: "u-1",
            membership_id: "m-1",
            user_id: "u-1",
            tenant_id: "t-1",
            display_name: "Zoe Staff",
            email: "zoe@example.org",
            role: "staff",
            staff_role: "development",
            is_tenant_admin: false,
            updated_at: "2026-11-23T09:00:00.000Z",
          },
        ],
      }),
    });

    const view = show();
    await expect(view.findByText("Zoe Staff")).resolves.toBeTruthy();
    expect(
      view.getByText(/once per active staff or missionary membership/i),
    ).toBeTruthy();
    expect(view.queryByRole("button", { name: /invite member/i })).toBeNull();
    expect(view.queryByRole("button", { name: /change role/i })).toBeNull();
    expect(view.queryByRole("button", { name: /revoke/i })).toBeNull();
    expect(
      view.queryByRole("heading", { name: "Pending invitations" }),
    ).toBeNull();
    expect(
      fetchMock.mock.calls.some(([url]) =>
        url.includes("/api/admin/members/invitations"),
      ),
    ).toBe(false);
    expect(view.getByRole("note").textContent).toContain("Read-only directory");
  });

  it("reports no pending invitations only after a successful read and keeps Retry available on failure", async () => {
    const first = Promise.withResolvers<MemberReply>();
    let reads = 0;
    fetchMock.mockImplementation(async (url) => {
      if (url === "/api/admin/members/invitations") {
        reads += 1;

        return reads === 1
          ? await first.promise
          : { ok: true, json: async () => ({ invitations: [] }) };
      }

      return { ok: true, json: async () => ({ users: [] }) };
    });

    const view = show();

    const section = within(
      view.getByRole("region", { name: "Pending invitations" }),
    );

    expect(section.queryByText("No pending invitations.")).toBeNull();
    expect(section.getByRole("status").textContent).toBe(
      "Checking invitations…",
    );
    first.resolve({ ok: false, status: 503 });
    await expect(
      section.findByText("Could not load invitations"),
    ).resolves.toBeTruthy();
    expect(section.queryByText("No pending invitations.")).toBeNull();
    fireEvent.click(section.getByRole("button", { name: "Retry" }));
    await expect(
      section.findByText("No pending invitations."),
    ).resolves.toBeTruthy();
    expect(section.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(reads).toBe(2);
  });

  it("warns before giving up administrator access and keeps the current staff sub-role", async () => {
    const updatedAt = "2026-11-23T09:12:34.567890+00:00";
    const membershipId = "00000000-0000-4000-8000-00000000a0a3";
    workspace.currentMembershipId = membershipId;
    const refusal = "Make someone else an administrator first.";
    fetchMock.mockImplementation(async (url, init) => {
      if (url === "/api/admin/members/role" && init?.method === "POST") {
        return {
          ok: false,
          status: 403,
          json: async () => ({ error: refusal }),
        };
      }

      if (url === "/api/admin/members/invitations") {
        return { ok: true, json: async () => ({ invitations: [] }) };
      }

      return {
        ok: true,
        json: async () => ({
          users: [
            {
              id: "p-self",
              membership_id: membershipId,
              user_id: workspace.userId,
              tenant_id: "t-1",
              display_name: "Ada Admin",
              email: "ada@example.org",
              role: "staff",
              staff_role: "finance",
              is_tenant_admin: true,
              updated_at: updatedAt,
            },
          ],
        }),
      };
    });

    const view = show();
    fireEvent.click(await view.findByRole("button", { name: "Give up admin" }));

    const dialog = await view.findByRole("dialog", {
      name: "Give up administrator role",
    });

    const form = within(dialog);
    const reason = form.getByRole("textbox", { name: "Reason" });

    const confirm = form.getByRole("button", {
      name: "Give up administrator role",
    });

    expect(confirm.dataset.variant).toBe("destructive");
    expect(reason.getAttribute("placeholder")).toBe("Why give up this role?");
    expect(reason.hasAttribute("required")).toBe(true);
    expect(dialog.textContent).toContain(
      "Another administrator must remain active.",
    );
    expect(dialog.textContent).toContain(
      "If you have no other administrator role here",
    );
    expect(dialog.textContent).toContain(
      "pending member invitations you issued will be revoked",
    );
    expect(form.queryByRole("combobox")).toBeNull();
    expect(form.queryByRole("checkbox")).toBeNull();
    expect(
      fetchMock.mock.calls.some(([, init]) => init?.method === "POST"),
    ).toBe(false);
    fireEvent.change(reason, {
      target: { value: "Handing over administration" },
    });
    fireEvent.click(confirm);
    await expect(form.findByText(refusal)).resolves.toBeTruthy();

    const post = fetchMock.mock.calls.find(
      ([, init]) => init?.method === "POST",
    );

    expect(post?.[0]).toBe("/api/admin/members/role");
    expect(JSON.parse(z.string().parse(post?.[1]?.body))).toEqual({
      membershipId,
      role: "staff",
      staffRole: "finance",
      isTenantAdmin: false,
      reason: "Handing over administration",
      expectedUpdatedAt: updatedAt,
    });
  });

  it("ignores an invitation response that resolves after Cancel during Creating and never shows its outcome on reopen", async () => {
    const { promise: pendingInvite, resolve: resolveInvite } =
      Promise.withResolvers<MemberReply>();

    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/admin/members/invitations" && init?.method === "POST") {
        return await pendingInvite;
      }

      if (url.startsWith("/api/admin/members/invitations")) {
        return { ok: true, json: async () => ({ invitations: [] }) };
      }

      return { ok: true, json: async () => ({ users: [] }) };
    });

    const view = show();
    await view.findByText("No members found");
    fireEvent.click(view.getByRole("button", { name: /invite member/i }));

    fireEvent.change(view.getByLabelText("Email address"), {
      target: { value: "late-response@example.org" },
    });
    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Dismissed before response" },
    });
    fireEvent.click(view.getByRole("button", { name: /create invitation/i }));

    await view.findByRole("button", { name: /creating/i });
    fireEvent.click(view.getByRole("button", { name: /^cancel$/i }));

    resolveInvite({
      ok: true,
      json: async () => ({
        invitation: {
          invitation_id: "inv-late-1",
          tenant_id: "tenant-1",
          expires_at: "2026-11-30T00:00:00.000Z",
          role: "staff",
          staff_role: "development",
          is_tenant_admin: false,
        },
        delivery: "mailed",
      }),
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });

    fireEvent.click(view.getByRole("button", { name: /invite member/i }));

    const emailInput = await view.findByLabelText("Email address");
    assert.instanceOf(emailInput, HTMLInputElement);

    expect(emailInput.value).toBe("");
    expect(view.queryByText("Invitation sent")).toBeNull();
    expect(view.queryByLabelText("Invitation link")).toBeNull();
    expect(
      view.queryByLabelText("Missionary workspace invitation path"),
    ).toBeNull();
    expect(
      view.queryByText(
        "No email was sent. Copy this link now; it cannot be shown again.",
      ),
    ).toBeNull();
    expect(
      view.queryByRole("button", { name: /copy link|copy path/i }),
    ).toBeNull();
    expect(document.body.textContent ?? "").not.toContain("late-selector");
    expect(document.body.textContent ?? "").not.toContain("late-verifier");
  });

  it.each([
    ["on", "1", "/admin"],
    ["off", "", ""],
  ])(
    "with the switch %s, says the invitation was emailed and shows no link, and says so plainly when the email did not go (AL-2671 N4 2b; base: the dialog showed a link to copy)",
    async (_mode, value, base) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
      vi.stubEnv("CORE_APP_BASE_PATH", base);
      workerRoutes.served = true;
      let delivery: "mailed" | "not-mailed" = "mailed";
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        if (
          url === `${base}/api/admin/workers/${MARIA}/invite` &&
          init?.method === "POST"
        ) {
          const { email } = z
            .object({ email: z.string() })
            .parse(JSON.parse(z.string().parse(init.body)));

          return {
            ok: true,
            status: 201,
            json: async () => ({
              invitation: {
                invitationId: "00000000-0000-4000-8000-00000000f001",
                email,
                expiresAt: "2026-11-30T00:00:00.000Z",
              },
              delivery,
            }),
          };
        }

        if (url === `${base}/api/admin/workers`) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ workers: [worker(MARIA, "Maria Santos")] }),
          };
        }

        if (url.startsWith(`${base}/api/admin/members/invitations`)) {
          return { ok: true, json: async () => ({ invitations: [] }) };
        }

        return { ok: true, json: async () => ({ users: [] }) };
      });

      const view = show();
      await view.findByText("No members found");

      const invite = async (email: string) => {
        fireEvent.click(view.getByRole("button", { name: /invite member/i }));
        fireEvent.change(view.getByLabelText("Email address"), {
          target: { value: email },
        });
        await chooseClass(view, "Missionary");
        await chooseWorker(view, /Maria Santos/);
        fireEvent.change(view.getByLabelText("Reason"), {
          target: { value: "Missionary onboarding under paths" },
        });
        fireEvent.click(
          view.getByRole("button", { name: /create invitation/i }),
        );
      };

      await invite("missionary-on@example.org");
      await expect(view.findByText("Invitation sent")).resolves.toBeTruthy();
      expect(
        view.getByText(
          "We’ve emailed missionary-on@example.org a link to accept the invitation. It works once, until the invitation expires.",
        ),
      ).toBeTruthy();
      expect(
        view.queryByRole("textbox", { name: /invitation link/i }),
      ).toBeNull();
      expect(view.queryByRole("button", { name: /copy/i })).toBeNull();
      expect(document.body.textContent).not.toContain("/invite/");
      fireEvent.click(view.getByRole("button", { name: "Done" }));

      delivery = "not-mailed";
      await invite("missionary-late@example.org");
      await expect(view.findByText("Invitation created")).resolves.toBeTruthy();
      expect((await view.findByRole("alert")).textContent).toBe(
        "The invitation was created, but we couldn’t confirm its email was sent. Revoke it and invite again in a few minutes.",
      );
      expect(view.queryByRole("button", { name: /copy/i })).toBeNull();
    },
  );

  it.each([
    ["on", "1", "/admin"],
    ["off", "", ""],
  ])(
    "with the switch %s, says the invitation was emailed only when it was, gives the failure guidance when it was not, and announces a sent invitation in a status region mounted empty before the submit (items 34, 35)",
    async (_mode, value, base) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
      vi.stubEnv("CORE_APP_BASE_PATH", base);
      let delivery: "mailed" | "not-mailed" = "mailed";
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        if (
          url === `${base}/api/admin/members/invitations` &&
          init?.method === "POST"
        ) {
          return {
            ok: true,
            json: async () => ({
              invitation: {
                invitation_id: "inv-announce-1",
                tenant_id: "tenant-1",
                expires_at: "2026-12-30T00:00:00.000Z",
                role: "staff",
                staff_role: "development",
                is_tenant_admin: false,
              },
              delivery,
            }),
          };
        }

        if (url.startsWith(`${base}/api/admin/members/invitations`)) {
          return { ok: true, json: async () => ({ invitations: [] }) };
        }

        return { ok: true, json: async () => ({ users: [] }) };
      });

      const view = show();
      await view.findByText("No members found");

      const open = async () => {
        fireEvent.click(view.getByRole("button", { name: /invite member/i }));

        return await view.findByRole("dialog");
      };

      const submit = (email: string) => {
        fireEvent.change(view.getByLabelText("Email address"), {
          target: { value: email },
        });
        fireEvent.change(view.getByLabelText("Reason"), {
          target: { value: "Announced under paths" },
        });
        fireEvent.click(
          view.getByRole("button", { name: /create invitation/i }),
        );
      };

      const dialog = await open();
      const region = dialog.querySelector('[role="status"]');
      assert.isNotNull(region, "mounted before the submit");
      expect(region.textContent).toBe("");
      submit("announced@example.org");
      await waitFor(() =>
        expect(region.textContent).toBe(
          "We’ve emailed announced@example.org a link to accept the invitation. It works once, until the invitation expires.",
        ),
      );
      expect(region.isConnected).toBe(true);
      fireEvent.click(view.getByRole("button", { name: "Done" }));

      delivery = "not-mailed";
      await open();
      submit("unsent@example.org");
      await expect(view.findByText("Invitation created")).resolves.toBeTruthy();
      const failed = await view.findByRole("dialog");
      expect(failed.textContent).not.toContain("accepts from the email");
      expect(failed.textContent).toContain(
        "We couldn’t confirm its email was sent.",
      );
      expect(failed.textContent).not.toMatch(/not sent|No email was sent/);
      const status = failed.querySelector('[role="status"]');
      assert.isNotNull(status);
      expect(status.textContent).toBe("");
    },
  );

  it.each([
    [
      "suppressed",
      "Invitation not sent",
      "No email was sent.",
      "The invitation was created, but no email was sent: mail to this address bounced, was reported as spam, or was blocked by your organization. Revoke it, and invite again once the address can receive mail.",
    ],
    [
      "do_not_contact",
      "Invitation not sent",
      "No email was sent.",
      "The invitation was created, but no email was sent: a donor with this address asked your organization not to contact them. Revoke it, and invite again once that request is lifted.",
    ],
    [
      "unavailable",
      "Invitation created",
      "We couldn’t confirm its email was sent.",
      "The invitation was created, but we couldn’t confirm its email was sent. Revoke it and invite again in a few minutes.",
    ],
  ] as const)(
    "announces why the invitation was not mailed (%s) in the alert where not mailed is announced, in words about the organization's own records (AL-2681 P3b-2a)",
    async (reason, title, line, sentence) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
      vi.stubEnv("CORE_APP_BASE_PATH", "");
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        if (
          url === "/api/admin/members/invitations" &&
          init?.method === "POST"
        ) {
          return {
            ok: true,
            json: async () => ({
              invitation: {
                invitation_id: "inv-reason-1",
                tenant_id: "tenant-1",
                expires_at: "2026-12-30T00:00:00.000Z",
                role: "staff",
                staff_role: "development",
                is_tenant_admin: false,
              },
              delivery: "not-mailed",
              reason,
            }),
          };
        }

        if (url.startsWith("/api/admin/members/invitations")) {
          return { ok: true, json: async () => ({ invitations: [] }) };
        }

        return { ok: true, json: async () => ({ users: [] }) };
      });

      const view = show();
      await view.findByText("No members found");
      fireEvent.click(view.getByRole("button", { name: /invite member/i }));
      fireEvent.change(view.getByLabelText("Email address"), {
        target: { value: "flagged@example.org" },
      });
      fireEvent.change(view.getByLabelText("Reason"), {
        target: { value: "Reason announced" },
      });
      fireEvent.click(view.getByRole("button", { name: /create invitation/i }));
      await expect(view.findByText(title)).resolves.toBeTruthy();
      expect((await view.findByRole("alert")).textContent).toBe(sentence);
      const dialog = view.getByRole("dialog");
      expect(dialog.textContent).toContain(line);
      expect(dialog.textContent.includes("No email was sent.")).toBe(
        reason !== "unavailable",
      );
      const status = dialog.querySelector('[role="status"]');
      assert.isNotNull(status);
      expect(status.textContent).toBe("");
    },
  );

  describe("reads the route's answer with the route's own schema (review of pull request 2993)", () => {
    function answering(post: { ok: boolean; status?: number; body: object }) {
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        if (
          url === "/api/admin/members/invitations" &&
          init?.method === "POST"
        ) {
          return {
            ok: post.ok,
            status: post.status,
            json: async () => post.body,
          };
        }

        if (url.startsWith("/api/admin/members/invitations")) {
          return { ok: true, json: async () => ({ invitations: [] }) };
        }

        return { ok: true, json: async () => ({ users: [] }) };
      });
    }

    async function invite() {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
      vi.stubEnv("CORE_APP_BASE_PATH", "");
      const view = show();
      await view.findByText("No members found");
      fireEvent.click(view.getByRole("button", { name: /invite member/i }));
      fireEvent.change(view.getByLabelText("Email address"), {
        target: { value: "skewed@example.org" },
      });
      fireEvent.change(view.getByLabelText("Reason"), {
        target: { value: "Reason read" },
      });
      fireEvent.click(view.getByRole("button", { name: /create invitation/i }));

      return view;
    }

    const created = {
      invitation_id: "inv-skew-1",
      tenant_id: "tenant-1",
      expires_at: "2026-12-30T00:00:00.000Z",
      role: "staff",
      staff_role: "development",
      is_tenant_admin: false,
    };

    it("shows only the issuer's returned handoff, clears it on dismissal and keeps it out of cached reads", async () => {
      const handoffUrl = `https://staff.asymmetric.al/invite/${"a".repeat(
        32,
      )}#${"b".repeat(43)}`;

      answering({
        ok: true,
        body: { invitation: created, delivery: "handoff", handoffUrl },
      });
      const view = await invite();

      const field = await view.findByLabelText("Private invitation link");
      assert.instanceOf(field, HTMLInputElement);

      expect(
        view.getByRole("dialog", {
          name: /existing account/i,
          description:
            /sign in with the invited email address.*share.*privately/i,
        }).textContent,
      ).toMatch(
        /revoke this invitation and invite them again once .*sender is ready/i,
      );
      expect(field.value === handoffUrl && field.readOnly).toBe(true);
      expect(Boolean(field.closest("[data-sentry-block]"))).toBe(true);
      expect(
        JSON.stringify(
          client
            .getQueryCache()
            .getAll()
            .map((q) => q.state.data),
        ),
      ).not.toContain(handoffUrl);
      fireEvent.click(view.getByRole("button", { name: "Done" }));
      fireEvent.click(view.getByRole("button", { name: /invite member/i }));
      expect(view.queryByLabelText("Private invitation link")).toBeNull();
    });

    it.each(["queued", "already_issued"])(
      "offers no copy link on a %s receipt",
      async (delivery) => {
        answering({ ok: true, body: { invitation: created, delivery } });
        const view = await invite();
        await view.findByRole("button", { name: "Done" });
        expect(view.queryByLabelText("Private invitation link")).toBeNull();
        expect(
          view.queryByRole("button", { name: "Copy invitation link" }),
        ).toBeNull();
      },
    );

    it("gives a reason this page does not know a truthful general sentence, never an empty alert", async () => {
      answering({
        ok: true,
        body: {
          invitation: created,
          delivery: "not-mailed",
          reason: "bounced_elsewhere",
        },
      });
      const view = await invite();
      await expect(view.findByText("Invitation created")).resolves.toBeTruthy();
      expect((await view.findByRole("alert")).textContent).toBe(
        "The invitation was created, but its email wasn’t confirmed sent. Revoke it before you invite this person again.",
      );
      expect(view.getByRole("dialog").textContent).toContain(
        "We couldn’t confirm its email was sent.",
      );
    });

    it("never says the invitation was not created when the route created it but its answer cannot be read", async () => {
      answering({ ok: true, body: { invitation: created, delivery: "maybe" } });
      const view = await invite();
      await expect(
        view.findByText(
          "The invitation may have been created, but its answer couldn’t be read. Pending invitations are being read again: check them before you invite again.",
        ),
      ).resolves.toBeTruthy();
      expect(view.queryByText("Could not create invitation.")).toBeNull();
    });

    it("shows the route's own refusal only when it is text, and its fixed words otherwise", async () => {
      answering({ ok: false, body: { error: { message: "not text" } } });
      const view = await invite();
      await expect(
        view.findByText("Could not create invitation."),
      ).resolves.toBeTruthy();
    });

    it.each([409, 403])(
      "explains the private link restriction only for invitation conflicts (HTTP %i)",
      async (status) => {
        const error = "Could not create the invitation.";
        answering({ ok: false, status, body: { error } });
        const view = await invite();
        const alert = await view.findByRole("alert");
        expect(alert.textContent).toContain(error);
        expect(alert.textContent).toMatch(
          status === 409
            ? /private link.*unavailable.*pending or unconfirmed.*even after revocation.*email sender is ready/i
            : /^Could not create the invitation\.$/,
        );
        expect(view.queryByLabelText("Private invitation link")).toBeNull();
      },
    );

    it("treats a pending-invitations answer that is not the route's list as a failed load", async () => {
      fetchMock.mockImplementation(async (url: string) => {
        if (url.startsWith("/api/admin/members/invitations")) {
          return {
            ok: true,
            json: async () => ({ invitations: [{ id: "inv-bad", email: 7 }] }),
          };
        }

        return { ok: true, json: async () => ({ users: [] }) };
      });
      const view = show();
      await expect(
        view.findByText("Could not load invitations"),
      ).resolves.toBeTruthy();
    });
  });

  it.each([
    ["on", "1"],
    ["off", ""],
  ])(
    "with the switch %s, the invite dialog never says the person must already have a Core account and offers the invitation (fix round F9; AL-2671)",
    async (_mode, value) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
      vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
      const view = show();
      await view.findByText("No members found");
      fireEvent.click(view.getByRole("button", { name: /invite member/i }));
      const dialog = await view.findByRole("dialog");
      expect(dialog.textContent).not.toContain("already has a Core account");
      expect(dialog.textContent).toContain(
        "Invite a staff member or missionary",
      );
    },
  );

  function showPendingInvitation(
    deliveryMode: string,
    mailDelivery: string | null,
  ) {
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      json: async () =>
        url.includes("/invitations")
          ? {
              invitations: [
                {
                  id: "inv-status",
                  tenant_id: "t-1",
                  email: "pending@example.org",
                  role: "missionary",
                  staff_role: null,
                  is_tenant_admin: false,
                  purpose: "member_invite",
                  delivery_mode: deliveryMode,
                  status: "issued",
                  created_at: "2026-12-01",
                  expires_at: "2099-01-01",
                  mail_delivery: mailDelivery,
                },
              ],
            }
          : { users: [] },
    }));

    return show();
  }

  it.each([
    ["waiting", "Waiting to send"],
    ["sent", "Email sent"],
    ["sender_unready", "Check the organization’s email settings."],
    ["not_sent", "Email not sent."],
    ["suppressed", "bounced or was blocked"],
    ["bounced", "This address bounced."],
    ["spam", "reported mail as spam"],
    ["do_not_contact", "asked not to be contacted"],
    ["uncertain", "Delivery could not be confirmed"],
  ])(
    "shows %s from the pending invitation and how to reissue when needed",
    async (delivery, copy) => {
      const view = showPendingInvitation("email", delivery);
      await view.findByText("pending@example.org");
      const description = await view.findByText(new RegExp(copy, "i"));
      expect(description.textContent).toContain(copy);
      expect(
        description.textContent?.includes("when your email sender is ready"),
      ).toBe(["not_sent", "uncertain"].includes(delivery));

      expect(
        view.queryByText(/revoke this invitation and invite again/i) !== null,
      ).toBe(!["sent", "waiting"].includes(delivery));
    },
  );

  it("keeps the new-account instructions on a pending handoff without showing the private link again", async () => {
    const view = showPendingInvitation("member_handoff", null);
    await view.findByText("pending@example.org");
    expect(
      view.getByText(/private link.*existing account/i).textContent,
    ).toMatch(
      /revoke this invitation and invite them again once .*sender is ready/i,
    );
    expect(view.queryByLabelText("Private invitation link")).toBeNull();
  });

  it("lists pending invitations for admins, revokes one with a reason, and sends expectedUpdatedAt on role changes", async () => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body;
      calls.push({
        url,
        method,
        body:
          body === undefined || body === null || body === ""
            ? null
            : JSON.parse(z.string().parse(body)),
      });

      if (url === "/api/admin/members/invitations" && method === "GET") {
        return {
          ok: true,
          json: async () => ({
            invitations: [
              {
                id: "inv-pending-1",
                tenant_id: "t-1",
                email: "pending@example.org",
                role: "missionary",
                staff_role: null,
                is_tenant_admin: false,
                purpose: "member_invite",
                delivery_mode: "email",
                status: "issued",
                expires_at: "2099-01-01T00:00:00.000Z",
                created_at: "2026-11-23T09:00:00.000Z",
              },
            ],
          }),
        };
      }

      if (
        url === "/api/admin/members/invitations/inv-pending-1/revoke" &&
        method === "POST"
      ) {
        return {
          ok: true,
          json: async () => ({
            result: {
              invitation_id: "inv-pending-1",
              tenant_id: "t-1",
              status: "revoked",
              revoked_at: "2026-11-23T10:00:00.000Z",
            },
          }),
        };
      }

      if (url === "/api/admin/members/role" && method === "POST") {
        return {
          ok: true,
          json: async () => ({
            result: {
              changed: true,
              tenant_id: "t-1",
              user_id: "u-other",
              membership_id: "00000000-0000-4000-8000-00000000a0a4",
              previous_membership_id: "00000000-0000-4000-8000-00000000a0a3",
              role: "staff",
              staff_role: "finance",
              is_tenant_admin: false,
              updated_at: "2026-11-23T10:00:00.000Z",
            },
          }),
        };
      }

      return {
        ok: true,
        json: async () => ({
          users: [
            {
              id: "u-other",
              membership_id: "00000000-0000-4000-8000-00000000a0a3",
              user_id: "u-other",
              tenant_id: "t-1",
              display_name: "Sam Staff",
              email: "sam@example.org",
              role: "staff",
              staff_role: "finance",
              is_tenant_admin: false,
              updated_at: "2026-11-23T09:12:34.567890+00:00",
            },
          ],
        }),
      };
    });

    const view = show();
    await expect(view.findByText("pending@example.org")).resolves.toBeTruthy();

    fireEvent.click(
      view.getByRole("button", {
        name: "Revoke invitation for pending@example.org",
      }),
    );
    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Mistyped address" },
    });
    fireEvent.click(view.getByRole("button", { name: /^revoke invitation$/i }));
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.url === "/api/admin/members/invitations/inv-pending-1/revoke" &&
            c.method === "POST",
        ),
      ).toBe(true);
    });
    await waitFor(() => {
      expect(view.queryByRole("dialog")).toBeNull();
    });

    fireEvent.click(
      view.getByRole("button", { name: "Change role for Sam Staff" }),
    );
    expect(
      view.getByRole("button", { name: "Save role" }).dataset.variant,
    ).toBe("default");
    expect(view.getByLabelText("Reason").getAttribute("placeholder")).toBe(
      "Why change this role?",
    );
    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Promote Sam" },
    });
    fireEvent.click(view.getByRole("button", { name: /save role/i }));

    await waitFor(() => {
      const roleCall = calls.find(
        (c) => c.url === "/api/admin/members/role" && c.method === "POST",
      );

      expect(roleCall?.body).toMatchObject({
        membershipId: "00000000-0000-4000-8000-00000000a0a3",
        expectedUpdatedAt: "2026-11-23T09:12:34.567890+00:00",
        reason: "Promote Sam",
      });
    });
  });

  function showOwnMemberships() {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/admin/members/invitations")) {
        return { ok: true, json: async () => ({ invitations: [] }) };
      }

      return {
        ok: true,
        json: async () => ({
          users: [
            {
              id: "p-self",
              user_id: "u-self",
              membership_id: "m-self",
              tenant_id: "t-1",
              display_name: "Ada Admin",
              email: "ada@example.org",
              role: "admin",
              staff_role: "development",
              is_tenant_admin: true,
              updated_at: "2026-11-24T09:00:00.000Z",
            },
            {
              id: "p-self",
              user_id: "u-self",
              membership_id: "m-self-care",
              tenant_id: "t-1",
              display_name: "Ada Admin",
              email: "ada@example.org",
              role: "staff",
              staff_role: "member_care",
              is_tenant_admin: false,
              updated_at: "2026-11-24T09:00:01.000Z",
            },
            {
              id: "p-self",
              user_id: "u-self",
              membership_id: "m-self-miss",
              tenant_id: "t-1",
              display_name: "Ada Admin",
              email: "ada@example.org",
              role: "missionary",
              staff_role: null,
              is_tenant_admin: false,
              updated_at: "2026-11-24T09:00:02.000Z",
            },
            {
              id: "p-other",
              user_id: "u-other",
              membership_id: "m-other",
              tenant_id: "t-1",
              display_name: "Sam Staff",
              email: "ada@example.org",
              role: "staff",
              staff_role: "finance",
              is_tenant_admin: false,
              updated_at: "2026-11-24T09:00:03.000Z",
            },
          ],
        }),
      };
    });

    return show();
  }

  it("offers no Change role or Revoke on any row of the signed-in person, and Give up admin only on the current administrator row", async () => {
    const view = showOwnMemberships();
    await expect(view.findAllByText("Ada Admin")).resolves.toHaveLength(3);
    expect(
      view.getByRole("button", { name: "Change role for Sam Staff" }),
    ).toBeTruthy();
    expect(view.getByRole("button", { name: "Revoke Sam Staff" })).toBeTruthy();
    expect(
      view.queryAllByRole("button", { name: "Change role for Ada Admin" }),
    ).toHaveLength(0);
    expect(
      view.queryAllByRole("button", { name: "Revoke Ada Admin" }),
    ).toHaveLength(0);
    expect(
      view.getAllByRole("button", { name: /give up admin/i }),
    ).toHaveLength(1);
  });

  it.each([
    { width: 1280, role: "row" },
    { width: 390, role: "listitem" },
  ])(
    "identifies your memberships and explains unavailable actions at $width px",
    async ({ width, role }) => {
      vi.stubGlobal("innerWidth", width);
      const view = showOwnMemberships();
      await view.findByText("Missionary");
      const rows = view.getAllByRole(role);

      const membership = (label: string) => {
        const row = rows.find((item) => within(item).queryByText(label));
        assert.isDefined(row);

        return within(row);
      };

      const missionary = membership("Missionary");
      expect(missionary.queryByRole("button")).toBeNull();
      expect(
        missionary.getByText("You can’t revoke your own membership."),
      ).toBeTruthy();
      expect(missionary.getByText("You")).toBeTruthy();

      const care = membership("Member care");
      expect(
        care.getAllByRole("button").map((button) => button.textContent),
      ).toEqual(["Give up Member Care"]);
      expect(care.getByText("You")).toBeTruthy();

      const current = membership("Give up admin");
      expect(current.getByText("You")).toBeTruthy();
      expect(current.getByText(/Fundraising/)).toBeTruthy();
      expect(current.queryByText(/revoke your own membership/)).toBeNull();

      const other = membership("Sam Staff");
      expect(other.queryByText("You")).toBeNull();
      expect(other.getByRole("button", { name: /Revoke/ })).toBeTruthy();
    },
  );

  it("distinguishes a failed load from no members and retries", async () => {
    fetchMock.mockResolvedValue({ ok: false });
    const view = show();
    await expect(
      view.findByText("Could not load members"),
    ).resolves.toBeTruthy();
    expect(view.queryByText("No members found")).toBeNull();
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ users: [] }),
    });
    const entry = view.getAllByRole("button", { name: "Retry" })[0];
    assert.isDefined(entry);
    fireEvent.click(entry);
    await view.findByText("No members found");
  });

  it.each([
    ["a role", { role: "owner", staff_role: null }],
    ["a staff subrole", { role: "staff", staff_role: "treasurer" }],
  ])(
    "says members couldn't be read when a person carries %s this screen does not know, never hiding that person or guessing their subrole",
    async (_, values) => {
      fetchMock.mockImplementation(async (url: string) => {
        if (url.startsWith("/api/admin/members/invitations")) {
          return { ok: true, json: async () => ({ invitations: [] }) };
        }

        return {
          ok: true,
          json: async () => ({
            users: [
              {
                id: "p-other",
                user_id: "u-other",
                membership_id: "m-other",
                tenant_id: "t-1",
                display_name: "Sam Staff",
                email: "sam@example.org",
                is_tenant_admin: false,
                updated_at: "2026-11-24T09:00:03.000Z",
                ...values,
              },
            ],
          }),
        };
      });

      const view = show();
      await expect(
        view.findByText("Could not load members"),
      ).resolves.toBeTruthy();
      expect(view.queryByText("Sam Staff")).toBeNull();
      expect(view.queryByText("No members found")).toBeNull();
    },
  );

  it("reads beyond the first 100-member page", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/admin/members/invitations")) {
        return { ok: true, json: async () => ({ invitations: [] }) };
      }

      return {
        ok: true,
        json: async () => ({
          users: url.includes("offset=0")
            ? Array.from({ length: 100 }, (_, i) => ({
                id: `s${i}`,
                membership_id: `m${i}`,
                user_id: `s${i}`,
                tenant_id: "t-1",
                display_name: `Staff ${i}`,
                email: `staff${i}@example.org`,
                role: "staff",
                staff_role: "development",
                is_tenant_admin: false,
                updated_at: "2026-11-23T09:00:00.000Z",
              }))
            : [
                {
                  id: "last",
                  membership_id: "m-last",
                  user_id: "last",
                  tenant_id: "t-1",
                  display_name: "Last staff",
                  email: "last@example.org",
                  role: "staff",
                  staff_role: "finance",
                  is_tenant_admin: false,
                  updated_at: "2026-11-23T09:00:00.000Z",
                },
              ],
        }),
      };
    });
    show();
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => url.includes("offset=100")),
      ).toBe(true),
    );
  });

  describe("a refused role change is read through the members routes' refusal envelope (CodeRabbit on pull request 3015, discussion r4812343470)", () => {
    function refusingRoleChange(answer: { status: number; body: object }) {
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        if (url === "/api/admin/members/role" && init?.method === "POST") {
          return {
            ok: false,
            status: answer.status,
            json: async () => answer.body,
          };
        }

        if (url.startsWith("/api/admin/members/invitations")) {
          return { ok: true, json: async () => ({ invitations: [] }) };
        }

        return {
          ok: true,
          json: async () => ({
            users: [
              {
                id: "u-other",
                membership_id: "00000000-0000-4000-8000-00000000a0a3",
                user_id: "u-other",
                tenant_id: "t-1",
                display_name: "Sam Staff",
                email: "sam@example.org",
                role: "staff",
                staff_role: "finance",
                is_tenant_admin: false,
                updated_at: "2026-11-23T09:12:34.567890+00:00",
              },
            ],
          }),
        };
      });
    }

    async function changeRole() {
      const view = show();
      fireEvent.click(
        await view.findByRole("button", { name: "Change role for Sam Staff" }),
      );
      fireEvent.change(view.getByLabelText("Reason"), {
        target: { value: "Promote Sam" },
      });
      fireEvent.click(view.getByRole("button", { name: /save role/i }));

      return view;
    }

    it("offers Reload members for a 409 whose code is CONCURRENT_MODIFICATION, in the route's words", async () => {
      refusingRoleChange({
        status: 409,
        body: {
          error: "This membership changed since you opened it.",
          code: "CONCURRENT_MODIFICATION",
        },
      });
      const view = await changeRole();
      await expect(
        view.findByText("This membership changed since you opened it."),
      ).resolves.toBeTruthy();
      expect(view.getByRole("button", { name: "Reload members" })).toBeTruthy();
    });

    it("still offers Reload members when the conflict's error is not text, with the dialog's own words", async () => {
      refusingRoleChange({
        status: 409,
        body: {
          error: { message: "not text" },
          code: "CONCURRENT_MODIFICATION",
        },
      });
      const view = await changeRole();
      await expect(
        view.findByText("Could not update member role."),
      ).resolves.toBeTruthy();
      expect(view.getByRole("button", { name: "Reload members" })).toBeTruthy();
    });

    it.each([
      [
        "a code that is not text",
        409,
        {
          error: "Role not changed.",
          code: { value: "CONCURRENT_MODIFICATION" },
        },
      ],
      [
        "the conflict code on another status",
        400,
        { error: "Role not changed.", code: "CONCURRENT_MODIFICATION" },
      ],
    ])("offers no Reload members for %s", async (_case, status, body) => {
      refusingRoleChange({ status, body });
      const view = await changeRole();
      await expect(view.findByText("Role not changed.")).resolves.toBeTruthy();
      expect(view.queryByRole("button", { name: "Reload members" })).toBeNull();
    });
  });
});

describe("a members write whose outcome is unknown is never offered again until the list has been read (rule A)", () => {
  const UNKNOWN_CHANGE =
    "The change may have been made, but its answer couldn’t be read. What is stored is being read again: check it before you try again.";

  const UNKNOWN_INVITATION =
    "The invitation may have been created, but its answer couldn’t be read. Pending invitations are being read again: check them before you invite again.";

  const sam = (staffRole: string) => ({
    id: "u-other",
    membership_id: "00000000-0000-4000-8000-00000000a0a3",
    user_id: "u-other",
    tenant_id: "t-1",
    display_name: "Sam Staff",
    email: "sam@example.org",
    role: "staff",
    staff_role: staffRole,
    is_tenant_admin: false,
    updated_at: "2026-11-23T09:12:34.567890+00:00",
  });

  const pending = {
    id: "inv-pending-1",
    tenant_id: "t-1",
    email: "pending@example.org",
    role: "missionary",
    staff_role: null,
    is_tenant_admin: false,
    purpose: "member_invite",
    delivery_mode: "email",
    status: "issued",
    expires_at: "2099-01-01T00:00:00.000Z",
    created_at: "2026-11-23T09:00:00.000Z",
  };

  function serving(write: {
    url: string;
    answer: () => Promise<MemberReply>;
    initialInvitations?: (typeof pending)[];
    secondUsers?: Promise<MemberReply>;
    secondInvitations?: Promise<MemberReply>;
  }) {
    const reads = { users: 0, invitations: 0 };
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";

      if (url === write.url && method === "POST") {
        return await write.answer();
      }

      if (url === withAppBasePath("/api/admin/worker-clearance")) {
        return Response.json({ error: "Unavailable" }, { status: 503 });
      }

      if (url.startsWith("/api/admin/members/invitations")) {
        reads.invitations += 1;

        if (reads.invitations > 1 && write.secondInvitations) {
          return await write.secondInvitations;
        }

        return {
          ok: true,
          json: async () => ({
            invitations: write.initialInvitations ?? [pending],
          }),
        };
      }

      reads.users += 1;

      if (reads.users > 1 && write.secondUsers) {
        return await write.secondUsers;
      }

      return { ok: true, json: async () => ({ users: [sam("finance")] }) };
    });

    return reads;
  }

  function cutOff() {
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected end of JSON input");
      },
    });
  }

  function thrown(): Promise<never> {
    return Promise.reject(new TypeError("Failed to fetch"));
  }

  function unanswered(): Promise<never> {
    return new Promise(() => {});
  }

  function rolePosts() {
    return fetchMock.mock.calls
      .filter(
        ([url, init]) =>
          url === "/api/admin/members/role" && init?.method === "POST",
      )
      .map(([, init]) => {
        const body = init?.body;
        const post: unknown = JSON.parse(z.string().parse(body));

        return z.record(z.string(), z.unknown()).parse(post);
      });
  }

  async function changeRole() {
    const view = show();
    fireEvent.click(
      await view.findByRole("button", { name: "Change role for Sam Staff" }),
    );
    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Promote Sam" },
    });
    fireEvent.click(view.getByRole("button", { name: /save role/i }));

    return view;
  }

  it("keeps the role change open and unavailable after a cut-off answer, reads the list again at once, then offers it once the read succeeds, and the next save sends the same change against the version the read showed", async () => {
    let answerUsers: (value: MemberReply) => void = () => {};

    const reads = serving({
      url: "/api/admin/members/role",
      answer: cutOff,
      secondUsers: new Promise((resolve) => {
        answerUsers = resolve;
      }),
    });

    const view = await changeRole();

    await waitFor(() => expect(reads.users).toBe(2));
    expect(unavailable(view.getByRole("button", { name: /save role/i }))).toBe(
      true,
    );
    await expect(view.findByText(UNKNOWN_CHANGE)).resolves.toBeTruthy();

    answerUsers({ ok: true, json: async () => ({ users: [sam("finance")] }) });

    await waitFor(() =>
      expect(
        unavailable(view.getByRole("button", { name: /save role/i })),
      ).toBe(false),
    );
    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Promote Sam again" },
    });
    fireEvent.click(view.getByRole("button", { name: /save role/i }));

    await waitFor(() => expect(rolePosts()).toHaveLength(2));
    expect(rolePosts()[1]).toEqual({
      ...rolePosts()[0],
      reason: "Promote Sam again",
    });
    expect(rolePosts()[1]).toMatchObject({
      membershipId: "00000000-0000-4000-8000-00000000a0a3",
      expectedUpdatedAt: "2026-11-23T09:12:34.567890+00:00",
    });
  });

  async function revokeInvitation() {
    const view = show();
    fireEvent.click(
      await view.findByRole("button", {
        name: "Revoke invitation for pending@example.org",
      }),
    );
    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Mistyped address" },
    });
    fireEvent.click(view.getByRole("button", { name: /^revoke invitation$/i }));

    return view;
  }

  it.each([
    {
      write: "role change",
      url: "/api/admin/members/role",
      list: "users" as const,
      start: changeRole,
      action: /save role/i,
      reload: "Reload members",
    },
    {
      write: "invitation revoke",
      url: "/api/admin/members/invitations/inv-pending-1/revoke",
      list: "invitations" as const,
      start: revokeInvitation,
      action: /^revoke invitation$/i,
      reload: "Reload invitations",
    },
  ])(
    "shows inside the open dialog that the read after an unconfirmed $write failed, and reads again from there",
    async ({ url, list, start, action, reload }) => {
      const reads = { users: 0, invitations: 0 };
      fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
        if (path === url && init?.method === "POST") {
          return await cutOff();
        }

        if (path === withAppBasePath("/api/admin/worker-clearance")) {
          return Response.json({ error: "Unavailable" }, { status: 503 });
        }

        const read = path.startsWith("/api/admin/members/invitations")
          ? "invitations"
          : "users";

        reads[read] += 1;

        if (read === list && reads[read] === 2) {
          return { ok: false };
        }

        return read === "users"
          ? { ok: true, json: async () => ({ users: [sam("finance")] }) }
          : { ok: true, json: async () => ({ invitations: [pending] }) };
      });
      const view = await start();
      const dialog = await view.findByRole("dialog");

      await expect(
        within(dialog).findByText(READ_FAILED_TOO),
      ).resolves.toBeTruthy();
      const button = within(dialog).getByRole("button", { name: reload });
      expect(button).toHaveProperty("type", "button");
      fireEvent.click(button);

      await waitFor(() => expect(reads[list]).toBe(3));
      await waitFor(() =>
        expect(
          unavailable(within(dialog).getByRole("button", { name: action })),
        ).toBe(false),
      );
    },
  );

  async function revokeMember() {
    const view = show();
    fireEvent.click(
      await view.findByRole("button", { name: "Revoke Sam Staff" }),
    );
    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Left the organization" },
    });
    fireEvent.click(view.getByRole("button", { name: "Revoke membership" }));

    return view;
  }

  const OTHER_MEMBERSHIP = "00000000-0000-4000-8000-00000000a0b9";

  it.each([
    {
      write: "role change",
      url: "/api/admin/members/role",
      list: "users" as const,
      start: changeRole,
      result: {
        changed: true,
        tenant_id: "t-1",
        user_id: "u-other",
        membership_id: "00000000-0000-4000-8000-00000000a0ba",
        previous_membership_id: OTHER_MEMBERSHIP,
        role: "staff",
        staff_role: "finance",
        is_tenant_admin: false,
        updated_at: "2026-11-23T10:00:00.000Z",
      },
    },
    {
      write: "membership revoke",
      url: "/api/admin/members/revoke",
      list: "users" as const,
      start: revokeMember,
      result: {
        changed: true,
        tenant_id: "t-1",
        user_id: "u-other",
        membership_id: OTHER_MEMBERSHIP,
        revoked_at: "2026-11-23T10:00:00.000Z",
      },
    },
    {
      write: "invitation revoke",
      url: "/api/admin/members/invitations/inv-pending-1/revoke",
      list: "invitations" as const,
      start: revokeInvitation,
      result: {
        invitation_id: "inv-other-1",
        tenant_id: "t-1",
        status: "revoked",
        revoked_at: "2026-11-23T10:00:00.000Z",
      },
    },
  ])(
    "reads an answer to the $write that names another row as an answer it cannot read, and reads the list again",
    async ({ url, list, start, result }) => {
      const reads = serving({
        url,
        answer: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ result }),
        }),
        secondUsers: list === "users" ? unanswered() : undefined,
        secondInvitations: list === "invitations" ? unanswered() : undefined,
      });

      const view = await start();

      await expect(view.findByText(UNKNOWN_CHANGE)).resolves.toBeTruthy();
      await waitFor(() => expect(reads[list]).toBe(2));
    },
  );

  it("says a role change that threw after it was sent may have been made, never the exception's words or a plain retry", async () => {
    const reads = serving({
      url: "/api/admin/members/role",
      answer: thrown,
      secondUsers: unanswered(),
    });

    const view = await changeRole();

    await expect(view.findByText(UNKNOWN_CHANGE)).resolves.toBeTruthy();
    expect(view.queryByText("Failed to fetch")).toBeNull();
    expect(
      view.queryByText("Could not reach the server. Try again."),
    ).toBeNull();
    await waitFor(() => expect(reads.users).toBe(2));
  });

  it("says a revoke that threw after it was sent may have been made, and reads the list again", async () => {
    const reads = serving({
      url: "/api/admin/members/revoke",
      answer: thrown,
      secondUsers: unanswered(),
    });

    const view = show();
    fireEvent.click(
      await view.findByRole("button", { name: "Revoke Sam Staff" }),
    );
    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Left the organization" },
    });
    fireEvent.click(view.getByRole("button", { name: "Revoke membership" }));

    await expect(view.findByText(UNKNOWN_CHANGE)).resolves.toBeTruthy();
    expect(
      view.queryByText("Could not reach the server. Try again."),
    ).toBeNull();
    await waitFor(() => expect(reads.users).toBe(2));
  });

  it("says an invitation revoke that threw after it was sent may have been made, and reads the invitations again", async () => {
    const reads = serving({
      url: "/api/admin/members/invitations/inv-pending-1/revoke",
      answer: thrown,
      secondInvitations: unanswered(),
    });

    const view = show();
    fireEvent.click(
      await view.findByRole("button", {
        name: "Revoke invitation for pending@example.org",
      }),
    );
    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Mistyped address" },
    });
    fireEvent.click(view.getByRole("button", { name: /^revoke invitation$/i }));

    await expect(view.findByText(UNKNOWN_CHANGE)).resolves.toBeTruthy();
    expect(
      view.queryByText("Could not reach the server. Try again."),
    ).toBeNull();
    await waitFor(() => expect(reads.invitations).toBe(2));
  });

  it("stops offering to revoke a membership the read after an unconfirmed revoke no longer shows (claim 11)", async () => {
    const reads = serving({
      url: "/api/admin/members/revoke",
      answer: thrown,
      secondUsers: Promise.resolve({
        ok: true,
        json: async () => ({ users: [] }),
      }),
    });

    const view = show();
    fireEvent.click(
      await view.findByRole("button", { name: "Revoke Sam Staff" }),
    );
    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Left the organization" },
    });
    fireEvent.click(view.getByRole("button", { name: "Revoke membership" }));

    await waitFor(() => expect(reads.users).toBe(2));
    await waitFor(() =>
      expect(
        view.queryByRole("button", { name: "Revoke membership" }),
      ).toBeNull(),
    );
  });

  it("stops offering to revoke an invitation the read after an unconfirmed revoke no longer shows (claim 11)", async () => {
    const reads = serving({
      url: "/api/admin/members/invitations/inv-pending-1/revoke",
      answer: thrown,
      secondInvitations: Promise.resolve({
        ok: true,
        json: async () => ({ invitations: [] }),
      }),
    });

    const view = await revokeInvitation();

    await waitFor(() => expect(reads.invitations).toBe(2));
    await waitFor(() =>
      expect(
        view.queryByRole("button", { name: /^revoke invitation$/i }),
      ).toBeNull(),
    );
  });

  it("says an invitation that threw after it was sent may have been created, and reads the invitations again", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    vi.stubEnv("CORE_APP_BASE_PATH", "");

    const reads = serving({
      url: "/api/admin/members/invitations",
      answer: thrown,
      secondInvitations: unanswered(),
    });

    const view = show();
    fireEvent.click(
      await view.findByRole("button", { name: /invite member/i }),
    );
    fireEvent.change(view.getByLabelText("Email address"), {
      target: { value: "new@example.org" },
    });
    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Joining the team" },
    });
    fireEvent.click(view.getByRole("button", { name: /create invitation/i }));

    await expect(view.findByText(UNKNOWN_INVITATION)).resolves.toBeTruthy();
    expect(
      view.queryByText("Could not reach the server. Try again."),
    ).toBeNull();
    await waitFor(() => expect(reads.invitations).toBe(2));
  });

  const CHANGED_AT = "2026-12-06T08:00:00.000000+00:00";

  it("never shows the member's old role or offers their row while the change is unconfirmed (note 4)", async () => {
    let answerUsers: (value: MemberReply) => void = () => {};

    const reads = serving({
      url: "/api/admin/members/role",
      answer: cutOff,
      secondUsers: new Promise((resolve) => {
        answerUsers = resolve;
      }),
    });

    const view = await changeRole();
    await waitFor(() => expect(reads.users).toBe(2));
    fireEvent.click(view.getByRole("button", { name: /^cancel$/i }));

    await expect(view.findByText("Not confirmed")).resolves.toBeTruthy();
    expect(
      unavailable(
        view.getByRole("button", { name: "Change role for Sam Staff" }),
      ),
    ).toBe(true);
    expect(
      unavailable(view.getByRole("button", { name: "Revoke Sam Staff" })),
    ).toBe(true);

    answerUsers({
      ok: true,
      json: async () => ({ users: [{ ...sam("hr"), updated_at: CHANGED_AT }] }),
    });

    await waitFor(() =>
      expect(
        unavailable(
          view.getByRole("button", { name: "Change role for Sam Staff" }),
        ),
      ).toBe(false),
    );
    expect(view.queryByText("Not confirmed")).toBeNull();
  });

  it("keeps the open editor on the row the read returned, so a save after it is checked against what is stored (note 4)", async () => {
    let answerUsers: (value: MemberReply) => void = () => {};

    const reads = serving({
      url: "/api/admin/members/role",
      answer: cutOff,
      secondUsers: new Promise((resolve) => {
        answerUsers = resolve;
      }),
    });

    const view = await changeRole();
    await waitFor(() => expect(reads.users).toBe(2));

    answerUsers({
      ok: true,
      json: async () => ({ users: [{ ...sam("hr"), updated_at: CHANGED_AT }] }),
    });
    await waitFor(() =>
      expect(
        unavailable(view.getByRole("button", { name: /save role/i })),
      ).toBe(false),
    );
    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Promote Sam" },
    });
    fireEvent.click(view.getByRole("button", { name: /save role/i }));

    await waitFor(() => expect(rolePosts()).toHaveLength(2));
    expect(rolePosts()[1]).toMatchObject({
      expectedUpdatedAt: CHANGED_AT,
      staffRole: "hr",
    });
  });

  it("keeps an invitation unconfirmed when its dialog was cancelled while the request was in flight, and Create invitation stays unavailable on reopen (note 9)", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    vi.stubEnv("CORE_APP_BASE_PATH", "");
    let answerInvite: (value: MemberReply) => void = () => {};

    const reads = serving({
      url: "/api/admin/members/invitations",
      answer: () =>
        new Promise((resolve) => {
          answerInvite = resolve;
        }),
      initialInvitations: [],
      secondInvitations: new Promise(() => {}),
    });

    const view = show();
    await view.findByText("No pending invitations.");
    fireEvent.click(
      await view.findByRole("button", { name: /invite member/i }),
    );
    fireEvent.change(view.getByLabelText("Email address"), {
      target: { value: "new@example.org" },
    });
    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Joining the team" },
    });
    fireEvent.click(view.getByRole("button", { name: /create invitation/i }));
    await view.findByRole("button", { name: /creating/i });
    fireEvent.click(view.getByRole("button", { name: /^cancel$/i }));

    answerInvite({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected end of JSON input");
      },
    });

    await waitFor(() => expect(reads.invitations).toBe(2));
    await expect(view.findByText(UNKNOWN_INVITATION)).resolves.toBeTruthy();
    expect(view.queryByText("No pending invitations.")).toBeNull();
    expect(view.getByText("Checking invitations…")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: /invite member/i }));
    expect(
      unavailable(
        await view.findByRole("button", { name: /create invitation/i }),
      ),
    ).toBe(true);
  });
});

describe("FR-75 (d): a finished Members change is announced, not only shown by its dialog closing (WCAG 4.1.3)", () => {
  const MEMBERSHIP = "00000000-0000-4000-8000-00000000a0a3";

  const person = (id: string, name: string, admin = false) => ({
    id: `u-${id}`,
    membership_id: id,
    user_id: `u-${id}`,
    tenant_id: "t-1",
    display_name: name,
    email: `${id}@example.org`,
    role: "staff",
    staff_role: "finance",
    is_tenant_admin: admin,
    updated_at: "2026-11-23T09:12:34.567890+00:00",
  });

  const roleReceipt = (id: string) => ({
    changed: true,
    tenant_id: "t-1",
    user_id: `u-${id}`,
    membership_id: "00000000-0000-4000-8000-00000000a0a4",
    previous_membership_id: id,
    role: "staff",
    staff_role: "finance",
    is_tenant_admin: false,
    updated_at: "2026-11-23T10:00:00.000Z",
  });

  function serve(answers: Record<string, () => MemberReply>) {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const answer = init?.method === "POST" ? answers[url] : undefined;

      if (answer) {
        return answer();
      }

      if (url.startsWith("/api/admin/members/invitations")) {
        return {
          ok: true,
          json: async () => ({
            invitations: [
              {
                id: "inv-pending-1",
                tenant_id: "t-1",
                email: "pending@example.org",
                role: "missionary",
                staff_role: null,
                is_tenant_admin: false,
                purpose: "member_invite",
                delivery_mode: "email",
                status: "issued",
                expires_at: "2099-01-01T00:00:00.000Z",
                created_at: "2026-11-23T09:00:00.000Z",
              },
            ],
          }),
        };
      }

      return {
        ok: true,
        json: async () => ({
          users: [
            person(MEMBERSHIP, "Sam Staff"),
            person(workspace.currentMembershipId, "Ada Admin", true),
          ],
        }),
      };
    });
  }

  const accepted =
    (
      result: Readonly<Record<string, string | boolean | undefined>>,
    ): (() => MemberReply) =>
    () => ({ ok: true, json: async () => ({ result }) });

  const refused = (): MemberReply => ({
    ok: false,
    status: 409,
    json: async () => ({ error: "The last administrator must stay." }),
  });

  async function send(open: string, submit: string) {
    render(<Toaster />);
    const view = show();
    fireEvent.click(await view.findByRole("button", { name: open }));
    const dialog = await view.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "Left the team" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: submit }));

    return view;
  }

  function announced() {
    return [...document.querySelectorAll("[aria-live='polite']")]
      .map((region) => region.textContent)
      .join(" ");
  }

  afterEach(() => {
    toast.dismiss();
  });

  it.each([
    {
      change: "a revoked invitation",
      open: "Revoke invitation for pending@example.org",
      submit: "Revoke invitation",
      url: "/api/admin/members/invitations/inv-pending-1/revoke",
      result: {
        invitation_id: "inv-pending-1",
        tenant_id: "t-1",
        status: "revoked",
        revoked_at: "2026-11-23T10:00:00.000Z",
      },
      says: "The invitation for pending@example.org was revoked.",
    },
    {
      change: "a revoked membership",
      open: "Revoke Sam Staff",
      submit: "Revoke membership",
      url: "/api/admin/members/revoke",
      result: {
        changed: true,
        tenant_id: "t-1",
        user_id: `u-${MEMBERSHIP}`,
        membership_id: MEMBERSHIP,
        revoked_at: "2026-11-23T10:00:00.000Z",
      },
      says: "Sam Staff’s membership was revoked.",
    },
    {
      change: "a changed role",
      open: "Change role for Sam Staff",
      submit: "Save role",
      url: "/api/admin/members/role",
      result: roleReceipt(MEMBERSHIP),
      says: "Sam Staff’s role was saved.",
    },
  ])(
    "announces $change by name in a polite live region",
    async ({ open, submit, url, result, says }) => {
      serve({ [url]: accepted(result) });
      const view = await send(open, submit);

      await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(announced()).toContain(says));
    },
  );

  it("announces a person's own administrator role as given up, not as someone else's change", async () => {
    workspace.currentMembershipId = "00000000-0000-4000-8000-00000000a0b1";
    serve({
      "/api/admin/members/role": accepted(
        roleReceipt(workspace.currentMembershipId),
      ),
    });
    await send("Give up admin", "Give up administrator role");

    await waitFor(() =>
      expect(announced()).toContain("You gave up your administrator role."),
    );
  });

  it.each([
    {
      change: "a membership revocation",
      open: "Revoke Sam Staff",
      submit: "Revoke membership",
      url: "/api/admin/members/revoke",
    },
    {
      change: "an invitation revocation",
      open: "Revoke invitation for pending@example.org",
      submit: "Revoke invitation",
      url: "/api/admin/members/invitations/inv-pending-1/revoke",
    },
    {
      change: "a role change",
      open: "Change role for Sam Staff",
      submit: "Save role",
      url: "/api/admin/members/role",
    },
  ])(
    "announces no success for $change the server refused",
    async ({ open, submit, url }) => {
      serve({ [url]: refused });
      const view = await send(open, submit);

      expect((await view.findByRole("alert")).textContent).toContain(
        "The last administrator must stay.",
      );
      expect(announced()).not.toMatch(/was revoked|was saved/);
    },
  );
});

describe("AL-2676: Members screen displays revoked invitations and their revocation reason", () => {
  it("shows revoked invitations with Revoked status and revocation_reason alongside pending invitations, with no revoke action button on revoked rows", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/admin/members/invitations")) {
        return {
          ok: true,
          json: async () => ({
            invitations: [
              {
                id: "inv-live-1",
                tenant_id: "t-1",
                email: "still-pending@example.org",
                role: "missionary",
                staff_role: null,
                is_tenant_admin: false,
                purpose: "member_invite",
                delivery_mode: "email",
                status: "issued",
                expires_at: "2099-01-01T00:00:00.000Z",
                created_at: "2026-12-01T09:00:00.000Z",
                revoked_at: null,
                revocation_reason: null,
              },
              {
                id: "inv-revoked-1",
                tenant_id: "t-1",
                email: "blocked-admin@example.org",
                role: "staff",
                staff_role: "finance",
                is_tenant_admin: true,
                purpose: "member_invite",
                delivery_mode: "email",
                status: "revoked",
                expires_at: "2099-01-01T00:00:00.000Z",
                created_at: "2026-12-01T08:00:00.000Z",
                revoked_at: "2026-12-02T10:00:00.000Z",
                revocation_reason:
                  "Issuer is no longer an active organization administrator",
              },
            ],
          }),
        };
      }

      return { ok: true, json: async () => ({ users: [] }) };
    });

    const view = show();
    await expect(
      view.findByText("still-pending@example.org"),
    ).resolves.toBeTruthy();

    const revokedHeading = await view.findByRole("heading", {
      name: "Revoked invitations",
    });

    const revokedSection = revokedHeading.closest("section");
    assert.isNotNull(revokedSection);
    const scoped = within(revokedSection);
    expect(scoped.getByText("blocked-admin@example.org")).toBeTruthy();
    expect(scoped.getByText("Revoked")).toBeTruthy();
    expect(
      scoped.getByText(
        "Issuer is no longer an active organization administrator",
      ),
    ).toBeTruthy();
    expect(scoped.queryByRole("button", { name: /revoke/i })).toBeNull();
  });

  it("shows No pending invitations while still displaying revoked invitations and handles null revocation_reason cleanly", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/admin/members/invitations")) {
        return {
          ok: true,
          json: async () => ({
            invitations: [
              {
                id: "inv-revoked-legacy",
                tenant_id: "t-1",
                email: "legacy-revoked@example.org",
                role: "missionary",
                staff_role: null,
                is_tenant_admin: false,
                purpose: "member_invite",
                delivery_mode: "email",
                status: "revoked",
                expires_at: "2099-01-01T00:00:00.000Z",
                created_at: "2026-12-01T08:00:00.000Z",
                revoked_at: "2026-12-02T10:00:00.000Z",
                revocation_reason: null,
              },
            ],
          }),
        };
      }

      return { ok: true, json: async () => ({ users: [] }) };
    });

    const view = show();
    await expect(
      view.findByText("No pending invitations."),
    ).resolves.toBeTruthy();
    await expect(
      view.findByText("legacy-revoked@example.org"),
    ).resolves.toBeTruthy();
    expect(view.getByText("Revoked")).toBeTruthy();
    expect(view.queryByText("null")).toBeNull();
  });
});

describe("inviting a missionary names their worker record (FR-109)", () => {
  const NO_WORKER_TO_INVITE =
    "Every missionary signs in to a worker record. Add the worker first.";

  const NO_SENDER =
    "This organization can’t send email yet, so the invitation wasn’t created. Connect the organization’s email first.";

  const HAS_LOGIN = "This worker already has a login.";

  const maria = worker(MARIA, "Maria Santos", {
    publicAlias: "Joy Light",
    securityLevel: "sensitive",
    doNotPublish: true,
  });

  const peter = worker(PETER, "Peter Okafor", {
    securityLevelSource: "unreviewed_default",
  });

  const linda = worker("00000000-0000-4000-8000-00000000c003", "Linda Linked", {
    hasLogin: true,
  });

  beforeEach(() => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    vi.stubEnv("CORE_APP_BASE_PATH", "");
    workerRoutes.served = true;
  });

  type WorkerMail = {
    delivery: "mailed" | "not-mailed" | "queued";
    reason?: string;
  };

  const MAILED: WorkerMail = { delivery: "mailed" };

  type RouteBody = Partial<WorkerMail> & {
    workers?: Worker[];
    users?: [];
    invitations?: [];
    invitation?: Record<string, string | boolean>;
    error?: string;
    code?: string;
  };

  function answer(status: number, body: RouteBody): MemberReply {
    return { ok: status < 300, status, json: async () => body };
  }

  function listing(...workers: Worker[]) {
    return async () => answer(200, { workers });
  }

  function invited(mail = MAILED) {
    return async () =>
      answer(201, {
        invitation: {
          invitationId: "00000000-0000-4000-8000-00000000f002",
          email: "new@example.org",
          expiresAt: "2099-01-01T00:00:00.000Z",
        },
        ...mail,
      });
  }

  function refusing(status: number, code: string, error: string) {
    return async () => answer(status, { error, code });
  }

  function serving({
    workers = listing(maria, peter, linda),
    invite = invited(),
  }: {
    workers?: () => Promise<MemberReply>;
    invite?: () => Promise<MemberReply>;
  } = {}) {
    const served = { workers, invite, workerReads: 0, invitationReads: 0 };

    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/admin/workers") {
        served.workerReads += 1;

        return await served.workers();
      }

      if (url === "/api/admin/members/invitations" && init?.method === "POST") {
        return answer(201, {
          invitation: {
            invitation_id: "inv-staff-1",
            tenant_id: "t-1",
            expires_at: "2099-01-01T00:00:00.000Z",
            role: "staff",
            staff_role: "development",
            is_tenant_admin: false,
          },
          delivery: "queued",
        });
      }

      if (init?.method === "POST") {
        return await served.invite();
      }

      if (url === "/api/admin/members/invitations") {
        served.invitationReads += 1;

        return answer(200, { invitations: [] });
      }

      return answer(200, { users: [] });
    });

    return served;
  }

  function posts() {
    return fetchMock.mock.calls
      .filter(([, init]) => init?.method === "POST")
      .map(([url, init]) => ({
        url,
        body: z
          .record(z.string(), z.unknown())
          .parse(JSON.parse(z.string().parse(init?.body))),
      }));
  }

  async function openInvite(view = show()) {
    await view.findByText("No members found");
    fireEvent.click(view.getByRole("button", { name: /invite member/i }));
    await view.findByRole("dialog");

    return view;
  }

  function describeInvitee(view: ReturnType<typeof show>) {
    fireEvent.change(view.getByLabelText("Email address"), {
      target: { value: "new@example.org" },
    });
    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Joining the field team" },
    });
  }

  function submit(view: ReturnType<typeof show>) {
    fireEvent.click(view.getByRole("button", { name: "Create invitation" }));
  }

  async function inviteMaria() {
    const view = await openInvite();
    await chooseClass(view, "Missionary");
    await chooseWorker(view, /Maria Santos/);
    describeInvitee(view);
    submit(view);

    return view;
  }

  function worksOnce(view: ReturnType<typeof show>) {
    return view.findByText("Invitation sent");
  }

  it("asks which worker the missionary is in place of the staff fields, and reads the workers only once Missionary is chosen", async () => {
    const served = serving();
    const view = await openInvite();
    expect(view.getByLabelText("Staff sub-role")).toBeTruthy();
    expect(view.queryByLabelText("Worker record")).toBeNull();
    expect(served.workerReads).toBe(0);

    await chooseClass(view, "Missionary");

    const picker = await view.findByRole("combobox", {
      name: "Worker record",
      description: "Workers who already sign in aren't listed.",
    });

    await waitFor(() => expect(picker.textContent).toBe("Choose a worker"));
    expect(view.queryByLabelText("Staff sub-role")).toBeNull();
    expect(view.queryByLabelText("Organization administrator")).toBeNull();
    expect(served.workerReads).toBe(1);
  });

  it("never reads the workers to invite staff", async () => {
    const served = serving();
    const view = await openInvite();
    describeInvitee(view);
    submit(view);
    await view.findByRole("button", { name: "Done" });
    expect(posts().map(({ url }) => url)).toEqual([
      "/api/admin/members/invitations",
    ]);
    expect(served.workerReads).toBe(0);
  });

  it("offers each worker without a login by name, alias and level, and no worker who already signs in", async () => {
    serving();
    const view = await openInvite();
    await chooseClass(view, "Missionary");
    await openWorkerPicker(view);

    expect(
      view
        .getAllByRole("option")
        .map((option) => option.textContent.replaceAll(/\s+/g, " ")),
    ).toEqual([
      "Maria SantosAlias: Joy LightSensitiveDo not publish",
      "Peter OkaforStandardSecurity level unreviewed",
    ]);
    expect(document.body.textContent).not.toContain("Linda Linked");
  });

  it("finds a worker by alias as well as by name", async () => {
    serving();
    const view = await openInvite();
    await chooseClass(view, "Missionary");
    await openWorkerPicker(view);
    fireEvent.change(
      view.getByRole("combobox", { name: "Search workers by name or alias" }),
      { target: { value: "joy" } },
    );

    await waitFor(() => expect(view.getAllByRole("option")).toHaveLength(1));
    expect(view.getByRole("option", { name: /Maria Santos/ })).toBeTruthy();
  });

  it("invites the missionary through the chosen worker's own route and never through Members", async () => {
    const served = serving();
    const view = await inviteMaria();
    await expect(worksOnce(view)).resolves.toBeTruthy();
    expect(
      view.getByText(
        "We’ve emailed new@example.org a link to accept the invitation. It works once, until the invitation expires.",
      ),
    ).toBeTruthy();
    expect(posts()).toEqual([
      {
        url: `/api/admin/workers/${MARIA}/invite`,
        body: { email: "new@example.org", reason: "Joining the field team" },
      },
    ]);
    await waitFor(() => expect(served.invitationReads).toBe(2));
  });

  it("says why the missionary's invitation was not mailed", async () => {
    serving({
      invite: invited({ delivery: "not-mailed", reason: "suppressed" }),
    });
    const view = await inviteMaria();
    await expect(view.findByText("Invitation not sent")).resolves.toBeTruthy();
    expect((await view.findByRole("alert")).textContent).toContain(
      "mail to this address bounced, was reported as spam, or was blocked",
    );
  });

  it("sends nothing until a worker is chosen", async () => {
    serving();
    const view = await openInvite();
    await chooseClass(view, "Missionary");
    describeInvitee(view);
    const create = view.getByRole("button", { name: "Create invitation" });
    await waitFor(() => expect(unavailable(create)).toBe(false));
    const form = create.closest("form");
    assert.isNotNull(form);
    fireEvent.submit(form);

    await expect(
      view.findByText("Choose the worker this invitation is for."),
    ).resolves.toBeTruthy();
    expect(posts()).toEqual([]);
  });

  it("offers no worker and no invitation while the workers are being read", async () => {
    let answerWorkers: (value: MemberReply) => void = () => {};

    serving({
      workers: () =>
        new Promise((resolve) => {
          answerWorkers = resolve;
        }),
    });
    const view = await openInvite();
    await chooseClass(view, "Missionary");
    const picker = await view.findByRole("combobox", { name: "Worker record" });
    expect(picker.textContent).toBe("Loading workers…");
    expect(unavailable(picker)).toBe(true);
    expect(
      unavailable(view.getByRole("button", { name: "Create invitation" })),
    ).toBe(true);
    expect(view.queryByText(NO_WORKER_TO_INVITE, { exact: false })).toBeNull();

    answerWorkers(answer(200, { workers: [maria] }));
    await waitFor(() => expect(unavailable(picker)).toBe(false));
    expect(
      unavailable(view.getByRole("button", { name: "Create invitation" })),
    ).toBe(false);
  });

  it("says the workers could not be read, never that there are none, and reads them again on request", async () => {
    const served = serving({ workers: async () => answer(503, {}) });
    const view = await openInvite();
    await chooseClass(view, "Missionary");
    const alert = await view.findByRole("alert");
    expect(alert.textContent).toContain("Workers could not be loaded.");
    expect(view.queryByText(NO_WORKER_TO_INVITE, { exact: false })).toBeNull();
    expect(view.queryByRole("combobox", { name: "Worker record" })).toBeNull();
    expect(
      view.queryByRole("button", { name: "Create invitation" }),
    ).toBeNull();

    served.workers = listing(maria);
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await chooseWorker(view, /Maria Santos/);
    expect(served.workerReads).toBe(2);
    expect(view.queryByText("Workers could not be loaded.")).toBeNull();
    expect(
      view.getByRole("button", { name: "Create invitation" }),
    ).toBeTruthy();
  });

  it.each([
    ["there are no workers", listing()],
    ["every worker already signs in", listing(linda)],
  ])(
    "sends the administrator to Workers and offers no invitation when %s",
    async (_case, workers) => {
      serving({ workers });
      const view = await openInvite();
      await chooseClass(view, "Missionary");
      await expect(
        view.findByText(NO_WORKER_TO_INVITE, { exact: false }),
      ).resolves.toBeTruthy();
      expect(
        view.getByRole("link", { name: "Open Workers" }).getAttribute("href"),
      ).toBe("/workers");
      expect(
        view.queryByRole("button", { name: "Create invitation" }),
      ).toBeNull();
      expect(
        view.queryByRole("combobox", { name: "Worker record" }),
      ).toBeNull();
    },
  );

  it("says the worker already has a login, reads the workers again and asks for another choice", async () => {
    const served = serving({ invite: refusing(409, "HAS_LOGIN", HAS_LOGIN) });
    const view = await openInvite();
    await chooseClass(view, "Missionary");
    await chooseWorker(view, /Maria Santos/);
    describeInvitee(view);
    let answerWorkers: (value: MemberReply) => void = () => {};

    served.workers = () =>
      new Promise((resolve) => {
        answerWorkers = resolve;
      });
    submit(view);

    expect((await view.findByRole("alert")).textContent).toBe(HAS_LOGIN);
    await waitFor(() => expect(served.workerReads).toBe(2));
    const picker = view.getByRole("combobox", { name: "Worker record" });
    expect(picker.textContent).toBe("Choose a worker");
    answerWorkers(
      answer(200, { workers: [{ ...maria, hasLogin: true }, peter] }),
    );
    await openWorkerPicker(view);
    await waitFor(() => expect(view.getAllByRole("option")).toHaveLength(1));
    fireEvent.click(view.getByRole("option", { name: /Peter Okafor/ }));
    await waitFor(() => expect(picker.textContent).toBe("Peter Okafor"));
    served.invite = invited();
    submit(view);
    await expect(worksOnce(view)).resolves.toBeTruthy();
    expect(posts().map(({ url }) => url)).toEqual([
      `/api/admin/workers/${MARIA}/invite`,
      `/api/admin/workers/${PETER}/invite`,
    ]);
  });

  it("gives the route's own sentence when the organization has no email sender, keeps the draft and says nothing was left unconfirmed", async () => {
    serving({
      invite: refusing(503, "INVITATION_MAIL_UNAVAILABLE", NO_SENDER),
    });
    const view = await inviteMaria();
    expect((await view.findByRole("alert")).textContent).toBe(NO_SENDER);
    expect(
      view.getByRole("combobox", { name: "Worker record" }).textContent,
    ).toContain("Maria Santos");
    expect(view.getByLabelText("Email address")).toHaveProperty(
      "value",
      "new@example.org",
    );
    expect(view.queryByLabelText("Private invitation link")).toBeNull();
    expect(
      unavailable(view.getByRole("button", { name: "Create invitation" })),
    ).toBe(false);
  });

  it("holds the invitation back after a lost answer, in Members' own words, until the invitations are read again", async () => {
    const served = serving({
      invite: () => Promise.reject(new TypeError("Failed to fetch")),
    });

    const view = await openInvite();
    const settled = fetchMock.getMockImplementation();
    assert.isDefined(settled);
    let answerInvitations: (value: MemberReply) => void = () => {};

    await chooseClass(view, "Missionary");
    await chooseWorker(view, /Maria Santos/);
    describeInvitee(view);
    fetchMock.mockImplementation(async (url, init) => {
      if (url === "/api/admin/members/invitations") {
        served.invitationReads += 1;

        return await new Promise((resolve) => {
          answerInvitations = resolve;
        });
      }

      return await settled(url, init);
    });
    submit(view);

    await expect(
      view.findByText(
        "The invitation may have been created, but its answer couldn’t be read. Pending invitations are being read again: check them before you invite again.",
      ),
    ).resolves.toBeTruthy();
    expect(document.body.textContent).not.toContain("Reload this worker");
    await waitFor(() => expect(served.invitationReads).toBe(2));
    const create = view.getByRole("button", { name: "Create invitation" });
    expect(unavailable(create)).toBe(true);

    answerInvitations(answer(200, { invitations: [] }));
    await waitFor(() => expect(unavailable(create)).toBe(false));
    expect(posts()).toHaveLength(1);
  });

  it("offers neither a second invitation nor another worker while one is being created", async () => {
    let answerInvite: (value: MemberReply) => void = () => {};

    serving({
      invite: () =>
        new Promise((resolve) => {
          answerInvite = resolve;
        }),
    });
    const view = await inviteMaria();

    expect(
      unavailable(await view.findByRole("button", { name: "Creating…" })),
    ).toBe(true);
    expect(
      unavailable(view.getByRole("combobox", { name: "Worker record" })),
    ).toBe(true);

    answerInvite(await invited()());
    await expect(worksOnce(view)).resolves.toBeTruthy();
    expect(posts()).toHaveLength(1);
  });

  it("forgets the worker on a change back to Staff and sends a staff invitation with no worker", async () => {
    serving();
    const view = await openInvite();
    await chooseClass(view, "Missionary");
    await chooseWorker(view, /Maria Santos/);
    await chooseClass(view, "Staff");
    await view.findByLabelText("Staff sub-role");
    await chooseClass(view, "Missionary");
    const picker = await view.findByRole("combobox", { name: "Worker record" });
    await waitFor(() => expect(picker.textContent).toBe("Choose a worker"));

    await chooseWorker(view, /Maria Santos/);
    await chooseClass(view, "Staff");
    await view.findByLabelText("Staff sub-role");
    describeInvitee(view);
    submit(view);
    await view.findByRole("button", { name: "Done" });
    const issuanceKey: unknown = expect.any(String);
    expect(posts()).toEqual([
      {
        url: "/api/admin/members/invitations",
        body: {
          email: "new@example.org",
          role: "staff",
          staffRole: "development",
          isTenantAdmin: false,
          reason: "Joining the field team",
          issuanceKey,
        },
      },
    ]);
  });

  it("forgets the worker when the dialog closes, and never shows the late answer to an abandoned invitation", async () => {
    let answerInvite: (value: MemberReply) => void = () => {};

    serving({
      invite: () =>
        new Promise((resolve) => {
          answerInvite = resolve;
        }),
    });
    const view = await inviteMaria();
    await view.findByRole("button", { name: "Creating…" });
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await openInvite(view);
    await chooseClass(view, "Missionary");
    const picker = await view.findByRole("combobox", { name: "Worker record" });
    await waitFor(() => expect(picker.textContent).toBe("Choose a worker"));

    answerInvite(await invited()());
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(view.queryByText("Invitation sent")).toBeNull();
    expect(picker.isConnected).toBe(true);
  });

  it("sends an invitation that waited for the connection to the worker it was made for, not to one chosen since", async () => {
    serving();
    const view = await openInvite();
    await chooseClass(view, "Missionary");
    await chooseWorker(view, /Maria Santos/);
    describeInvitee(view);
    onlineManager.setOnline(false);
    submit(view);
    await view.findByRole("button", { name: "Creating…" });
    expect(posts()).toEqual([]);
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await openInvite(view);
    await chooseClass(view, "Missionary");
    await chooseWorker(view, /Peter Okafor/);

    onlineManager.setOnline(true);
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.url).toBe(`/api/admin/workers/${MARIA}/invite`);
  });
});

describe("an invitation being typed when the first session answer comes late (FR-172)", () => {
  async function typeThenAnswer(give: () => Promise<Response>) {
    const page = globalThis.fetch;
    const late = Promise.withResolvers<typeof give>();

    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url === withAppBasePath("/api/auth/session")) {
        const answer = await late.promise;

        return await answer();
      }

      return await page(url, init);
    });

    const view = show();
    await view.findByText("No members found");
    fireEvent.click(view.getByRole("button", { name: /invite member/i }));
    const email = view.getByLabelText("Email address");
    fireEvent.change(email, { target: { value: "new.person@example.org" } });

    await act(async () => {
      late.resolve(give);
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    return { view, email };
  }

  it.each([
    [
      "names the same person",
      async () => Response.json({ user: { id: "u-self", email: null } }),
    ],
    ["is a 503", async () => Response.json({ user: null }, { status: 503 })],
    [
      "is lost with the connection",
      async () => {
        throw new TypeError("Failed to fetch");
      },
    ],
  ])("keeps the dialog and its text when the answer %s", async (_, give) => {
    const { view, email } = await typeThenAnswer(give);

    expect(view.getByLabelText("Email address")).toBe(email);
    expect(email).toHaveProperty("value", "new.person@example.org");
  });

  it.each([
    ["names another person", { user: { id: "u-other", email: null } }, 200],
    ["says that nobody is signed in", { user: null }, 200],
    ["refuses the session", { user: null }, 401],
    ["forbids the session", { user: null }, 403],
  ])("drops both when the answer %s", async (_, body, status) => {
    const { view, email } = await typeThenAnswer(async () =>
      Response.json(body, { status }),
    );

    expect(email.isConnected).toBe(false);
    expect(view.queryByDisplayValue("new.person@example.org")).toBeNull();
  });
});

describe("AL-3339 Unit 5: Members screen keeps loaded data on a failed read", () => {
  function member(id: string, displayName: string) {
    return {
      id,
      membership_id: `m-${id}`,
      user_id: id,
      tenant_id: "t-1",
      display_name: displayName,
      email: `${id}@example.org`,
      role: "staff",
      staff_role: "development",
      is_tenant_admin: false,
      updated_at: "2026-11-23T09:00:00.000Z",
    };
  }

  it("keeps loaded members and offers a single Retry when a background read fails with 503", async () => {
    let memberReads = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/admin/users?limit=100&offset=0&directory=teams") {
        memberReads += 1;

        if (memberReads === 1) {
          return {
            ok: true,
            json: async () => ({ users: [member("u-1", "Zoe Staff")] }),
          };
        }

        return { ok: false, status: 503, json: async () => ({}) };
      }

      if (url === "/api/admin/members/invitations") {
        return { ok: true, json: async () => ({ invitations: [] }) };
      }

      return { ok: true, json: async () => ({ users: [] }) };
    });

    const view = show();
    await view.findByText("Zoe Staff");

    await act(async () => {
      await client.invalidateQueries({
        queryKey: ["admin", "members-directory"],
      });
    });

    await waitFor(() => expect(memberReads).toBe(2));

    const [section] = view.getAllByRole("region", {
      name: "Active memberships",
    });

    expect(section).toBeTruthy();

    assert.isDefined(section);
    expect(within(section).getByText("Zoe Staff")).toBeTruthy();

    const retries = within(section).queryAllByRole("button", {
      name: /retry/i,
    });

    expect(retries).toHaveLength(1);
  });

  it("removes loaded members when a background read is refused with 403", async () => {
    let memberReads = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/admin/users?limit=100&offset=0&directory=teams") {
        memberReads += 1;

        if (memberReads === 1) {
          return {
            ok: true,
            json: async () => ({ users: [member("u-1", "Zoe Staff")] }),
          };
        }

        return { ok: false, status: 403, json: async () => ({}) };
      }

      if (url === "/api/admin/members/invitations") {
        return { ok: true, json: async () => ({ invitations: [] }) };
      }

      return { ok: true, json: async () => ({ users: [] }) };
    });

    const view = show();
    await view.findByText("Zoe Staff");

    await act(async () => {
      await client.invalidateQueries({
        queryKey: ["admin", "members-directory"],
      });
    });

    await waitFor(() => expect(memberReads).toBe(2));
    await waitFor(() => expect(view.queryByText("Zoe Staff")).toBeNull());
  });

  it("says No pending invitations when a kept empty list survives a failed refresh", async () => {
    let inviteReads = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/admin/members/invitations") {
        inviteReads += 1;

        if (inviteReads === 1) {
          return { ok: true, json: async () => ({ invitations: [] }) };
        }

        return { ok: false, status: 503, json: async () => ({}) };
      }

      return { ok: true, json: async () => ({ users: [] }) };
    });

    const view = show();

    const section = within(
      view.getByRole("region", { name: "Pending invitations" }),
    );

    await section.findByText("No pending invitations.");

    await act(async () => {
      await client.invalidateQueries({
        queryKey: ["admin", "member-invitations"],
      });
    });

    await waitFor(() => expect(inviteReads).toBe(2));
    expect(section.queryByText("Checking invitations…")).toBeNull();
    expect(section.getByText("No pending invitations.")).toBeTruthy();
  });
});

describe("Security clearance in Members", () => {
  const url = "/api/admin/worker-clearance";

  const roles = [
    "tenant_admin",
    "staff:finance",
    "staff:hr",
    "staff:mobilizer",
    "staff:development",
    "staff:member_care",
  ];

  function status(granted: boolean) {
    return {
      people: granted ? 3 : 1,
      roles: roles.map((role) => ({
        role,
        members: role === "staff:finance" ? 2 : 1,
        holds: role === "tenant_admin" || (granted && role === "staff:finance"),
        changed_at: null,
      })),
    };
  }

  function serve(
    load: () => Response | Promise<Response>,
    write: () => Response,
  ) {
    const save = vi.fn(write);
    const read = vi.fn(load);
    fetchMock.mockImplementation(async (path, init) => {
      if (path === withAppBasePath(url)) {
        return await read();
      }

      if (path === withAppBasePath(`${url}/roles`) && init?.method === "PUT") {
        return save();
      }

      return Response.json(
        path.includes("invitations") ? { invitations: [] } : { users: [] },
      );
    });

    return { save, read };
  }

  it("only shows clearance management to people who can manage members", async () => {
    workspace.role = "finance";
    workspace.canManageMembers = false;
    const page = show();

    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(0));
    expect(
      page.queryByRole("heading", { name: "Security clearance" }),
    ).toBeNull();
    expect(
      fetchMock.mock.calls.some(([path]) => path.includes("worker-clearance")),
    ).toBe(false);
  });

  it("names the role and affected members and requires a reason before changing clearance", async () => {
    let granted = false;

    const { read, save } = serve(
      () => Response.json(status(granted)),
      () => {
        granted = true;

        return Response.json({
          role: "staff:finance",
          holds: true,
          changed: true,
          people: 3,
        });
      },
    );

    const page = show();
    await expect(
      page.findByText("1 member with clearance through a role"),
    ).resolves.toBeTruthy();
    expect(read).toHaveBeenCalledOnce();
    fireEvent.click(
      await page.findByRole("button", { name: "Give clearance to Finance" }),
    );

    const form = within(
      await page.findByRole("dialog", { name: "Give clearance to Finance" }),
    );

    expect(form.getByText(/2 members/)).toBeTruthy();
    const apply = form.getByRole("button", { name: "Give clearance" });
    const reason = form.getByLabelText("Reason for this change");
    fireEvent.change(reason, { target: { value: "    " } });
    expect(unavailable(apply)).toBe(true);
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(reason, { target: { value: "Annual access review" } });
    fireEvent.click(apply);

    await expect(
      page.findByRole("button", {
        name: "Remove clearance from Finance",
      }),
    ).resolves.toBeTruthy();
    expect(read).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenCalledOnce();

    const write = fetchMock.mock.calls.find(
      ([, init]) => init?.method === "PUT",
    );

    expect(JSON.parse(z.string().parse(write?.[1]?.body))).toEqual({
      role: "staff:finance",
      holds: true,
      reason: "Annual access review",
    });
  });

  it.each([
    [
      "the roles load",
      () => Response.json(status(true)),
      "3 members with clearance through a role",
    ],
    [
      "the roles fail to load",
      () => Response.json({ error: "Unavailable" }, { status: 503 }),
      "Couldn’t confirm the current roles. Reload security clearance before making a change.",
    ],
  ])(
    "moves focus to the section heading after a save, while the roles are read again and once %s",
    async (_outcome, answer, settled) => {
      const reread = Promise.withResolvers<Response>();
      let saved = false;

      const { read } = serve(
        () => (saved ? reread.promise : Response.json(status(false))),
        () => {
          saved = true;

          return Response.json({
            role: "staff:finance",
            holds: true,
            changed: true,
            people: 3,
          });
        },
      );

      const page = show();

      const opener = await page.findByRole("button", {
        name: "Give clearance to Finance",
      });

      opener.focus();
      fireEvent.click(opener);
      const form = within(await page.findByRole("dialog"));
      fireEvent.change(form.getByLabelText("Reason for this change"), {
        target: { value: "Annual access review" },
      });
      fireEvent.click(form.getByRole("button", { name: "Give clearance" }));

      await page.findByText("Checking roles…");
      await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
      const heading = page.getByRole("heading", { name: "Security clearance" });
      await waitFor(() => expect(document.activeElement).toBe(heading));
      expect(read).toHaveBeenCalledTimes(2);

      reread.resolve(answer());
      await page.findByText(settled);
      expect(document.activeElement).toBe(heading);
    },
  );

  it("returns focus to the role's button when the change is cancelled", async () => {
    serve(
      () => Response.json(status(false)),
      () => Response.json({}),
    );
    const page = show();

    const opener = await page.findByRole("button", {
      name: "Give clearance to Finance",
    });

    opener.focus();
    fireEvent.click(opener);
    const form = within(await page.findByRole("dialog"));
    fireEvent.click(form.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("hides the old controls after an uncertain result, then reads the roles before another change", async () => {
    let failed = false;

    const { save } = serve(
      () =>
        failed ? Response.json({ roles: [] }) : Response.json(status(true)),
      () => {
        failed = true;

        return Response.json({
          role: "staff:hr",
          holds: false,
          changed: true,
          people: 2,
        });
      },
    );

    const page = show();
    fireEvent.click(
      await page.findByRole("button", {
        name: "Remove clearance from Finance",
      }),
    );
    const form = within(await page.findByRole("dialog"));
    fireEvent.change(form.getByLabelText("Reason for this change"), {
      target: { value: "Duties changed" },
    });
    fireEvent.click(form.getByRole("button", { name: "Remove clearance" }));

    const retry = await page.findByRole("button", {
      name: "Reload security clearance",
    });

    expect(
      page.queryByRole("button", { name: "Remove clearance from Finance" }),
    ).toBeNull();
    expect(save).toHaveBeenCalledOnce();
    failed = false;
    fireEvent.click(retry);
    await expect(
      page.findByRole("button", {
        name: "Remove clearance from Finance",
      }),
    ).resolves.toBeTruthy();
    expect(save).toHaveBeenCalledOnce();
  });
});
