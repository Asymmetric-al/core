// @vitest-environment jsdom

import config from "../../../../apps/admin/payload.config";
import { BasePayload } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import {
  signWebStudioSelection,
  WEB_STUDIO_TENANT_COOKIE,
} from "@asym/auth/web-studio";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSupabaseAuthStrategy } from "../../../../apps/admin/src/cms/auth/supabase-strategy";

const state = vi.hoisted(() => ({
  headers: new Headers(),
  rows: new Array<ReturnType<typeof row>>(),
  userId: "",
  scope: {
    userId: "",
    tenantId: "",
    assignmentId: "",
    addressPrefix: "",
  },
  findByID:
    vi.fn<
      (args: {
        user: { tenantId: string; assignmentId: string };
      }) => Promise<{ id: string; title: string; _status: string } | null>
    >(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Deliver the signed selection and verified name headers without document claims to the real preview strategy outside a Next request.
vi.mock("next/headers", () => ({ headers: async () => state.headers }));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The name-based preview calls connection before resolving its page parameters and has no Next render pass in jsdom.
vi.mock("next/server", () => ({ connection: async () => undefined }));

let unexpected: Error | undefined;

const payloadStore = {
  find: vi.fn(async () => ({ docs: [] })),
  create: vi.fn(async (options: { data: object }) => ({
    id: 5,
    ...options.data,
  })),
  update: vi.fn(async (options: { id: unknown; data: object }) => ({
    id: options.id,
    ...options.data,
  })),
};

vi.mock("../../../../apps/admin/src/cms/get-payload", () => ({
  getPayloadClient: async () => {
    const payload = new BasePayload();
    payload.config = await config;
    payload.authStrategies = [createSupabaseAuthStrategy()];

    return Object.assign(payload, payloadStore, { findByID: state.findByID });
  },
}));

vi.mock("../../../../apps/admin/src/cms/web-studio-access", () => ({
  requireWebStudioAccess: async () => ({
    scope: state.scope,
    organization: { name: "Alpha Mission", canSwitch: true },
  }),
}));

const SECRET = "unit-test-preview-on-name-secret";
const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const P = "00000000-0000-4000-8000-0000000000c1";
const Q = "00000000-0000-4000-8000-0000000000c2";
const R = "00000000-0000-4000-8000-0000000000c3";

function row(id: string, user: string, tenant: string, staffRole: string) {
  return {
    id,
    user_id: user,
    tenant_id: tenant,
    role: "staff",
    staff_role: staffRole,
    is_tenant_admin: false,
    updated_at: "2026-11-27T09:00:00.000000+00:00",
  };
}

const P_DEV = row("00000000-0000-4000-8000-000000000a01", P, TA, "development");
const P_FIN = row("00000000-0000-4000-8000-000000000a02", P, TA, "finance");

const Q_CARE = row(
  "00000000-0000-4000-8000-000000000a03",
  Q,
  TA,
  "member_care",
);

const R_DEV = row("00000000-0000-4000-8000-000000000b01", R, TB, "development");

async function signedInAs(
  userId: string,
  rows: ReturnType<typeof row>[],
  selected: ReturnType<typeof row>,
) {
  state.userId = userId;
  state.rows = rows;
  state.scope = {
    userId,
    tenantId: selected.tenant_id,
    assignmentId: selected.id,
    addressPrefix: "",
  };

  const cookie = await signWebStudioSelection(
    { tenantId: selected.tenant_id, assignmentId: selected.id },
    SECRET,
  );

  const session = Buffer.from(
    JSON.stringify({
      access_token: "offline-user",
      refresh_token: "offline-refresh",
      expires_at: 4_102_444_800,
    }),
  ).toString("base64url");

  state.headers = new Headers({
    cookie: `sb=1; ${WEB_STUDIO_TENANT_COOKIE}=${cookie}; __Host-sb-example-auth-token=base64-${session}`,
    "x-asym-name-tenant": TA,
    "x-asym-name-generation": "7",
  });
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("PAYLOAD_SECRET", SECRET);
  vi.stubEnv("E2E_AUTH_BYPASS", undefined);
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const { url, method } = new Request(input, init);

      if (
        method === "GET" &&
        url === "https://example.supabase.co/auth/v1/user"
      ) {
        return Response.json({ id: state.userId, email: "staff@example.org" });
      }

      if (
        method === "POST" &&
        url ===
          "https://example.supabase.co/rest/v1/rpc/current_user_assignments"
      ) {
        return Response.json(state.rows);
      }

      unexpected = new Error(`Unexpected request: ${method} ${url}`);

      throw unexpected;
    },
  );

  state.findByID.mockImplementation(
    async ({ user }: { user: { tenantId: string } }) =>
      user.tenantId === TA
        ? { id: "page-1", title: "Draft of the year", _status: "draft" }
        : null,
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  const failure = unexpected;
  unexpected = undefined;

  if (failure) {
    throw failure;
  }
});

async function renderPreview() {
  vi.resetModules();

  const { default: PreviewPage } =
    await import("../../../../apps/admin/app/(payload)/web-studio/preview/[collection]/[id]/page");

  return render(
    await PreviewPage({
      params: Promise.resolve({ collection: "pages", id: "page-1" }),
    }),
  );
}

function actedAs() {
  const [call] = state.findByID.mock.calls;

  return call?.[0].user.assignmentId;
}

describe("on: a draft preview opens on the name's headers, which carry no claim (F2)", () => {
  it("renders the draft for Q, who has one row (base: sent to the login page)", async () => {
    await signedInAs(Q, [Q_CARE], Q_CARE);
    await renderPreview();
    expect(
      screen.getByRole("heading", { name: "Draft of the year" }),
    ).toBeTruthy();
    expect(actedAs()).toBe(Q_CARE.id);
  });

  it.each([
    ["development", P_DEV],
    ["finance", P_FIN],
  ] as const)(
    "renders the draft for P on the %s row the cookie selects (base: sent to the login page)",
    async (_label, selected) => {
      await signedInAs(P, [P_DEV, P_FIN], selected);
      await renderPreview();
      expect(
        screen.getByRole("heading", { name: "Draft of the year" }),
      ).toBeTruthy();
      expect(actedAs()).toBe(selected.id);
    },
  );

  it("gives a person of another organization nothing (guard)", async () => {
    await signedInAs(R, [R_DEV], R_DEV);
    const redirect = await renderPreview().catch((error: unknown) => error);
    expect(redirect).toBeInstanceOf(Error);
    expect(redirect).toHaveProperty(
      "digest",
      expect.stringMatching(/^NEXT_REDIRECT;replace;.*\/login\?next=/),
    );
    expect(state.findByID).not.toHaveBeenCalled();
  });
});
