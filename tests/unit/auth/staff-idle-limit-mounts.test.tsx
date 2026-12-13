// @vitest-environment node

import { Suspense } from "react";
import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { resolveAsyncElement } from "../helpers/resolve-async-element";

const TENANT = "00000000-0000-0000-0000-000000000001";

const SCOPE = {
  userId: "00000000-0000-4000-8000-0000000000c1",
  tenantId: TENANT,
  assignmentId: "00000000-0000-4000-8000-0000000000b1",
  addressPrefix: `/${TENANT}`,
};

const DEADLINES = {
  idleEndsAt: "2026-12-06T11:00:00.000Z",
  endsAt: "2026-12-06T22:00:00.000Z",
  checkedAt: "2026-12-06T10:00:00.000Z",
};

const state = vi.hoisted(() => ({ headers: new Headers() }));

vi.mock("@asym/api/auth/donor-portal-admission", () => ({
  donorPortalLinkRedirect: async () => null,
}));

vi.mock("next/headers", () => ({ headers: async () => state.headers }));

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => undefined,
}));

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

vi.mock("@asym/ui/fonts", () => ({ fontVariables: "" }));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: async () => ({
    isAuthenticated: true,
    userId: SCOPE.userId,
    tenantId: TENANT,
    role: "missionary",
  }),
  hasAnyContextRole: () => true,
}));

vi.mock("@asym/auth/tenant-server", () => ({
  readDocumentScope: async () => SCOPE,
  readPortalDocumentScope: async () => ({ ...SCOPE, addressPrefix: "" }),
  redirectInTenant: async (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

vi.mock("@asym/auth/tenant-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/tenant-navigation")>()),
  useRoutePathname: () => "/tasks",
}));

vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: () => ({ url: "https://example.supabase.co" }),
}));

vi.mock("../../../apps/admin/lib/admin-access", () => ({
  getTenantShell: async () => ({ scope: SCOPE, shellState: {} }),
}));

vi.mock("../../../apps/admin/app/mc-shell", () => ({
  MCShell: function MCShell(props: { children: ReactNode }) {
    return props.children;
  },
}));

vi.mock("../../../apps/admin/app/staff-proof-prompt", () => ({
  StaffProofPrompt: () => null,
}));

vi.mock("@payload-config", () => ({ default: {} }));

vi.mock("../../../apps/admin/app/(payload)/web-studio/importMap", () => ({
  importMap: {},
}));

vi.mock(
  "../../../apps/admin/node_modules/@payloadcms/next/dist/exports/layouts.js",
  () => ({ handleServerFunctions: async () => undefined }),
);

vi.mock(
  "../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  () => ({
    RootProviders: function RootProviders(props: { children: ReactNode }) {
      return props.children;
    },
  }),
);

vi.mock(
  "../../../apps/admin/node_modules/@payloadcms/ui/dist/elements/RenderServerComponent/index.js",
  () => ({ RenderServerComponent: () => null }),
);

vi.mock(
  "../../../apps/admin/node_modules/@payloadcms/ui/dist/layouts/Root/getRootLayoutData.js",
  () => ({ getRootLayoutData: async () => ({}) }),
);

vi.mock("../../../apps/admin/node_modules/payload/dist/index.js", () => ({
  parseCookies: () => new Map(),
  getPayload: async () => ({ config: {} }),
  getRequestLanguage: () => "en",
  getLocalI18n: async () => ({}),
  executeAuthStrategies: async () => ({
    responseHeaders: new Headers(),
    user: null,
  }),
  createPayloadRequest: async () => ({
    payload: { config: { admin: { components: {} } } },
    user: null,
    i18n: {},
  }),
  getAccessResults: async () => ({}),
}));

vi.mock("../../../apps/admin/src/cms/payload-database-config", () => ({
  assertPayloadDatabaseConfiguration: () => undefined,
  PayloadDatabaseConfigurationError: class extends Error {},
}));

vi.mock("../../../apps/admin/src/cms/payload-next-router-adapter", () => ({
  NextRouterAdapter: () => null,
}));

vi.mock("../../../apps/admin/src/cms/web-studio-access", () => ({
  requireWebStudioAccess: async () => ({
    scope: { ...SCOPE, addressPrefix: "" },
    organization: { name: "Alpha Mission", canSwitch: false },
  }),
}));

vi.mock("../../../apps/admin/src/cms/web-studio-server-function", () => ({
  runForWebStudioDocument: async (run: () => unknown) => run(),
}));

vi.mock("../../../apps/admin/src/cms/web-studio-server-functions", () => ({
  webStudioServerFunctions: {},
}));

vi.mock(
  "../../../apps/admin/src/cms-ui/web-studio/shell/mission-control-link",
  () => ({ MissionControlLink: () => null }),
);

vi.mock(
  "../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document",
  () => ({
    WebStudioDocument: function WebStudioDocument(props: {
      children: ReactNode;
    }) {
      return props.children;
    },
  }),
);

vi.mock("@asym/ui/components/primitives/agent-bridge", () => ({
  AgentBridge: () => null,
}));

vi.mock(
  "../../../apps/donor/features/donor/components/donor-portal-header",
  () => ({ DonorPortalHeader: () => null }),
);

const { StaffIdleLimit } =
  await import("../../../packages/ui/components/staff-idle-limit");

const { StaffIdleLimitFromRequest } =
  await import("../../../packages/ui/components/staff-idle-limit-from-request");

function findElement(
  node: unknown,
  type: unknown,
): ReactElement<Record<string, unknown>> | null {
  if (!node || typeof node !== "object") {
    return null;
  }

  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, type);

      if (found) {
        return found;
      }
    }

    return null;
  }

  const element = node as ReactElement<Record<string, unknown>>;

  if (element.type === type) {
    return element;
  }

  for (const value of Object.values(element.props ?? {})) {
    const found = findElement(value, type);

    if (found) {
      return found;
    }
  }

  return null;
}

const page = <p>the page</p>;

const surfaces: [string, string, () => Promise<ReactNode>][] = [
  [
    "Mission Control",
    "Mission Control",
    async () => {
      const { default: AppLayout } =
        await import("../../../apps/admin/app/(app)/layout");

      return await resolveAsyncElement(AppLayout({ children: page }));
    },
  ],
  [
    "Web Studio",
    "Mission Control",
    async () => {
      const { default: PayloadLayout } =
        await import("../../../apps/admin/app/(payload)/layout");

      return await resolveAsyncElement(<PayloadLayout>{page}</PayloadLayout>);
    },
  ],
  [
    "the missionary workspace",
    "Missionary Dashboard",
    async () => {
      const { default: RootLayout } =
        await import("../../../apps/missionary/app/layout");

      const { MissionaryLayoutShell } =
        await import("../../../apps/missionary/app/_providers/missionary-layout-shell");

      const shell = findElement(
        RootLayout({ children: page }),
        MissionaryLayoutShell,
      );

      return await resolveAsyncElement(
        shell &&
          MissionaryLayoutShell(
            shell.props as Parameters<typeof MissionaryLayoutShell>[0],
          ),
      );
    },
  ],
  [
    "the donor portal",
    (await import("@asym/config/site-client")).siteConfig.name,
    async () => {
      const { default: DonorDashboardLayout } =
        await import("../../../apps/donor/app/(dashboard)/donor-dashboard/layout");

      const boundary = findElement(
        DonorDashboardLayout({ children: page }),
        Suspense,
      );

      return await resolveAsyncElement(boundary?.props.children as ReactNode);
    },
  ],
];

beforeEach(() => {
  state.headers = new Headers({
    host: "localhost",
    "x-asym-pathname": `/${TENANT}/tasks`,
  });
});

describe.each(surfaces)("%s", (_surface, appName, render) => {
  it(`renders the staff reporter, naming ${appName}, from the deadlines Proxy forwarded`, async () => {
    const mount = findElement(await render(), StaffIdleLimitFromRequest);
    expect(mount?.props).toEqual({ appName });
    state.headers.set("x-asym-staff-deadlines", JSON.stringify(DEADLINES));
    const reporter = (await resolveAsyncElement(mount)) as ReactElement;
    expect(reporter.type).toBe(StaffIdleLimit);
    expect(reporter.props).toEqual({ deadlines: DEADLINES, appName });
  });

  it("renders no reporter for a session with no limit", async () => {
    const mount = findElement(await render(), StaffIdleLimitFromRequest);
    expect(mount).not.toBeNull();
    await expect(resolveAsyncElement(mount)).resolves.toBeNull();
  });
});
