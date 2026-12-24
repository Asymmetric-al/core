import type { AuthContext } from "@asym/auth/context";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BindDataTools } from "../../../../apps/admin/features/data-tools/binding-types";
import { bindDataTools } from "../../../../apps/admin/features/data-tools/bindings";
import { grantedDestinations } from "../../../../apps/admin/features/data-tools/menu";
import {
  GRANTED_PAGES,
  resolveDataToolsPage,
  UNKNOWN_PAGE,
} from "../../../../apps/admin/features/data-tools/page-address";
import {
  createE2EAuthCookieValue,
  E2E_AUTH_COOKIE_NAMES,
} from "../../../../packages/auth/e2e-auth";
import { createAuthMiddleware } from "../../../../packages/auth/middleware";
import { parseTenantAddress } from "../../../../packages/auth/tenant-address";
import type { UserRole } from "@asym/database/types";
import {
  COLLEAGUE,
  FOREIGN_IMPORT,
  IMPORT,
  PERSON,
  shellWorld,
  UNKNOWN_IMPORT,
} from "./shell-world";

const { dataToolsPage, runProxy } =
  await import("../../../../apps/admin/lib/proxy-pipeline");

const TABS = [
  "/data-tools",
  "/data-tools/imports",
  "/data-tools/switch",
  "/data-tools/remembered-mappings",
];

const ADDED = "/data-tools/fixture-values";
const NO_ROUTE = "/data-tools/no-such-tab";
const importAddress = (id: string) => `/data-tools/imports/${id}`;

const EVERY_ADDRESS = [
  ...TABS,
  ADDED,
  NO_ROUTE,
  ...[IMPORT, FOREIGN_IMPORT, UNKNOWN_IMPORT, "not-an-id"].map(importAddress),
];

let world: ReturnType<typeof shellWorld>;
let bind: BindDataTools;

const authOf = (personId: string): AuthContext => ({
  userId: personId,
  email: null,
  tenantId: world.A,
  role: "admin",
  memberships: [],
  assignment: null,
  assignmentDenial: null,
  profileId: personId,
  isAuthenticated: true,
});

const opened = (address: string) => `${GRANTED_PAGES}${address}`;

const noCookie = async () => await Promise.resolve(undefined);

const pageFor = async (pathname: string, personId = PERSON) =>
  await resolveDataToolsPage({
    pathname,
    readAuth: async () => await Promise.resolve(authOf(personId)),
    readCookie: noCookie,
    bind,
  });

beforeEach(() => {
  world = shellWorld();
  bind = async () =>
    await Promise.resolve({
      ...world.ports,
      addedTabs: [
        {
          label: "Fixture values",
          href: ADDED,
          render: async () => await Promise.resolve(null),
        },
      ],
    });
});

describe("#2556 answers at Data Tools addresses", () => {
  it.each(EVERY_ADDRESS)(
    "%s opens no page for anyone while the module is absent",
    async (address) => {
      world.permissions.grantLevel(PERSON, "admin", { tenantId: world.A });
      world.permissions.setState("absent");

      await expect(pageFor(address)).resolves.toBe(address);
      await expect(pageFor(address, COLLEAGUE)).resolves.toBe(address);
    },
  );

  it.each(EVERY_ADDRESS)(
    "%s opens the same page for a person without access, whether it exists or not",
    async (address) => {
      await expect(pageFor(address)).resolves.toBe(opened(address));
      world.permissions.grantLevel(PERSON, "admin", { tenantId: world.A });
      world.permissions.setState("unavailable");
      await expect(pageFor(address)).resolves.toBe(opened(address));
    },
  );

  it("gives a holder the tabs, an added tab and their own ministry's import", async () => {
    world.permissions.grantLevel(PERSON, "view", { tenantId: world.A });
    const open = [...TABS, ADDED, importAddress(IMPORT)];

    await expect(
      Promise.all(open.map(async (address) => await pageFor(address))),
    ).resolves.toEqual(open.map(opened));
  });

  it("opens the page of a new import only for a person who may prepare one", async () => {
    const address = importAddress("new");
    world.permissions.grantLevel(PERSON, "view", { tenantId: world.A });
    await expect(pageFor(address)).resolves.toBe(address);

    world.permissions.grantLevel(PERSON, "manage", { tenantId: world.A });
    await expect(pageFor(address)).resolves.toBe(opened(address));
  });

  it.each([
    importAddress(FOREIGN_IMPORT),
    importAddress(UNKNOWN_IMPORT),
    importAddress("not-an-id"),
    `${importAddress(IMPORT)}/no-such-step`,
    NO_ROUTE,
    "/data%2Dtools/imports",
  ])("opens no page for a holder at %s", async (address) => {
    world.permissions.grantLevel(PERSON, "admin", { tenantId: world.A });

    await expect(pageFor(address)).resolves.toBe(address);
  });

  it.each([
    GRANTED_PAGES,
    `${GRANTED_PAGES}/anything`,
    `${GRANTED_PAGES}/data-tools/imports`,
    `${GRANTED_PAGES}/data-tools/imports/`,
    "/gr%61nted/data-tools/imports",
    "/%67ranted/data-tools/imports/%ZZ",
    "/gr%61nted/data-tools/%E0%A4%A",
  ])("answers %s as unknown to everyone, a holder too", async (address) => {
    world.permissions.grantLevel(PERSON, "admin", { tenantId: world.A });

    await expect(pageFor(address)).resolves.toBe(UNKNOWN_PAGE);
  });

  it("reads one trailing slash as the same address", async () => {
    const real = [...TABS, ADDED, importAddress(IMPORT)];

    for (const address of [...real, NO_ROUTE]) {
      await expect(pageFor(`${address}/`)).resolves.toBe(opened(address));
    }

    world.permissions.grantLevel(PERSON, "view", { tenantId: world.A });

    for (const address of real) {
      await expect(pageFor(`${address}/`)).resolves.toBe(opened(address));
    }

    for (const unknown of [
      `${NO_ROUTE}/`,
      `${importAddress(UNKNOWN_IMPORT)}/`,
      "/data-tools/imports//",
    ]) {
      await expect(pageFor(unknown)).resolves.toBe(unknown);
    }

    world.permissions.setState("absent");
    await expect(pageFor("/data-tools/imports/")).resolves.toBe(
      "/data-tools/imports/",
    );
  });

  it("leaves every other address alone and reads nothing for it", async () => {
    const readAuth = vi.fn<() => Promise<AuthContext>>();

    for (const pathname of ["/", "/crm", "/data-toolshed", "/settings"]) {
      await expect(
        resolveDataToolsPage({
          pathname,
          readAuth,
          readCookie: noCookie,
          bind,
        }),
      ).resolves.toBe(pathname);
    }

    expect(readAuth).not.toHaveBeenCalled();
  });

  it("reads nothing about the person while no module is delivered", async () => {
    const readAuth = vi.fn<() => Promise<AuthContext>>();

    await expect(
      resolveDataToolsPage({
        pathname: "/data-tools/imports",
        readAuth,
        readCookie: noCookie,
        bind: bindDataTools,
      }),
    ).resolves.toBe("/data-tools/imports");
    expect(readAuth).not.toHaveBeenCalled();
  });
});

describe("#2556 the menu the browser receives", () => {
  it("holds the one entry only for the person the decision includes", async () => {
    world.permissions.grantLevel(PERSON, "view", { tenantId: world.A });
    await expect(grantedDestinations(authOf(PERSON), bind)).resolves.toEqual(
      [],
    );
    await world.turnOn("gift_file");

    const [entry, ...others] = await grantedDestinations(authOf(PERSON), bind);

    expect(others).toEqual([]);
    expect(entry?.navigation).toMatchObject({
      title: "Data Tools",
      href: "/data-tools",
      section: "system",
    });
    expect(entry?.navigation).not.toHaveProperty("items");
    await expect(grantedDestinations(authOf(COLLEAGUE), bind)).resolves.toEqual(
      [],
    );
  });

  it("is empty for an administrator by name today", async () => {
    await expect(grantedDestinations(authOf(PERSON))).resolves.toEqual([]);
  });
});

describe("#2556 Mission Control's proxy as it ships", () => {
  const TENANT = "00000000-0000-0000-0000-000000000001";
  const ORIGIN = "http://localhost:3030";

  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("E2E_AUTH_BYPASS", "true");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function answer(path: string, role: UserRole, method: string) {
    const cookie = await createE2EAuthCookieValue({
      userId: PERSON,
      role,
      tenantId: TENANT,
    });

    const response = await runProxy(
      new NextRequest(new URL(`/${TENANT}${path}`, ORIGIN), {
        method,
        headers: {
          host: "localhost:3030",
          cookie: `${E2E_AUTH_COOKIE_NAMES.admin}=${cookie}`,
        },
      }),
      parseTenantAddress,
    );

    const headers = new Headers(response?.headers);
    const target = headers.get("x-middleware-rewrite");
    headers.delete("x-middleware-rewrite");
    headers.delete("x-middleware-request-x-asym-pathname");
    headers.delete("x-middleware-request-cookie");

    return { status: response?.status, target, headers: [...headers] };
  }

  it.each(
    (["staff", "admin"] as const).flatMap((role) =>
      ["GET", "POST"].map((method) => [role, method] as const),
    ),
  )("sends %s %s to no page at all", async (role, method) => {
    const unknown = await answer("/no-such-page", role, method);
    expect(unknown.target).toBe(`${ORIGIN}/no-such-page`);

    for (const address of EVERY_ADDRESS) {
      await expect(answer(address, role, method)).resolves.toEqual({
        ...unknown,
        target: `${ORIGIN}${address}`,
      });
    }
  });

  it("opens for a holder under an organization's own name, whose page loads claim no scope generation", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    world.permissions.grantLevel(PERSON, "view", { tenantId: TENANT });

    const named = createAuthMiddleware({
      publicRoutes: ["/login", "/no-access"],
      protectedRoutePrefixes: ["/"],
      loginPath: "/login",
      redirectAuthenticatedTo: "/",
      unauthorizedRedirectTo: "/no-access",
      roleClass: "staff",
      tenantAddress: true,
      resolvePage: async (page) => await dataToolsPage(page, bind),
    });

    const cookie = await createE2EAuthCookieValue({
      userId: PERSON,
      role: "admin",
      tenantId: TENANT,
    });

    const response = await named(
      new NextRequest(new URL("/data-tools/imports", ORIGIN), {
        headers: {
          host: "localhost:3030",
          cookie: `${E2E_AUTH_COOKIE_NAMES.admin}=${cookie}`,
        },
      }),
      { nameTenantId: TENANT, nameGeneration: 7 },
    );

    expect(response.headers.get("x-middleware-rewrite")).toBe(
      `${ORIGIN}/granted/data-tools/imports`,
    );
  });
});
