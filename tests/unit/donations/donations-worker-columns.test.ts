import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "../../../packages/api/src/donations";
import {
  expectedFieldPolicyRows,
  loadManifest,
} from "../../../scripts/verify/field-policy-census.mjs";

import type * as AuthModule from "../../../packages/auth/context";
import type { AuthContext } from "../../../packages/auth/context";
import { membershipsForRole } from "../../fixtures/auth-memberships";

const POLICY_ROWS = expectedFieldPolicyRows(loadManifest());

type Row = Record<string, unknown>;

const PRIVATE_WORKER_COLUMNS = [
  "phone",
  "birth_date",
  "location",
  "region",
  "timezone",
  "social_links",
  "health_status",
  "health_signals",
  "last_check_in",
  "manual_attention",
  "party_id",
  "profile_id",
  "legal_entity_id",
  "import_batch_id",
  "tagline",
];

const WORKER_ROW: Row = {
  id: "missionary-1",
  tenant_id: "tenant-a",
  profile_id: "profile-m",
  party_id: "party-m",
  legal_entity_id: "entity-a",
  import_batch_id: null,
  bio: "Unreviewed biography",
  worker_public_profile: {
    story: "Approved biography",
    tagline: null,
    photo_url: "/api/media/608d64c0-6203-4d4f-8e51-3e26c6410603",
  },
  mission_field: "Field",
  funding_goal: 100,
  current_funding: 50,
  tagline: "Tagline",
  location: "Precise place",
  region: "Region",
  timezone: "UTC",
  phone: "+15555550100",
  birth_date: "1980-01-01",
  social_links: {},
  cover_url: null,
  health_status: "watch",
  health_signals: {},
  last_check_in: null,
  manual_attention: false,
  created_at: "2026-10-24T00:00:00.000Z",
  updated_at: "2026-10-24T00:00:00.000Z",
  worker_public_name: "Cedar",
  profile: { id: "profile-m", avatar_url: null, full_name: "Profile Rowan" },
};

const EMBEDDED = new Set(["profile"]);

function matching(text: string, open: number) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    if (text[i] === ")" && --depth === 0) return i;
  }
  return -1;
}

function topLevel(text: string) {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "(") depth++;
    if (text[i] === ")") depth--;
    if (text[i] === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

function project(row: Row, select: string): Row {
  const out: Row = {};
  for (const part of topLevel(select)) {
    const embed = /^(?:(\w+):)?(\w+)(?:![\w!]+)?\((.+)\)$/s.exec(part);
    const key = embed ? (embed[1] ?? embed[2]!) : null;
    if (embed && key !== null && EMBEDDED.has(key)) {
      const value = row[key] as Row | null | undefined;
      out[key] = value ? project(value, embed[3]!) : (value ?? null);
    } else if (part === "*") {
      for (const [k, v] of Object.entries(row))
        if (!EMBEDDED.has(k)) out[k] = v;
    } else if (/^\w+$/.test(part)) {
      if (!Object.hasOwn(row, part))
        throw new Error(`the stub's row has no column "${part}"`);
      out[part] = row[part];
    } else throw new Error(`the stub cannot project "${part}"`);
  }
  return out;
}

function workerSelect(select: string) {
  const at = select.indexOf("missionary:missionaries(");
  if (at < 0) throw new Error(`no worker embed in "${select}"`);
  const open = at + "missionary:missionaries".length;
  const close = matching(select, open);
  if (close < 0) throw new Error(`an unclosed worker embed in "${select}"`);
  return select.slice(open + 1, close);
}

const DONOR_OWN_DONATIONS_WORKER =
  "*, missionary:missionaries(id, tenant_id, worker_public_profile, mission_field, funding_goal, current_funding, created_at, updated_at, worker_public_name)";

const s = vi.hoisted(() => ({
  auth: null as unknown,
  donation: null as Row | null,
}));

vi.mock("@asym/auth/context", async (orig) => ({
  ...(await orig<typeof AuthModule>()),
  getAuthContext: async () => s.auth,
}));
vi.mock(
  "../../../packages/api/src/shared/request-session-client",
  async (orig) => {
    const actual = await orig<Record<string, unknown>>();
    const fetchStub = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const table = url.pathname.split("/").pop();
      const one = (new Headers(init?.headers).get("accept") ?? "").includes(
        "vnd.pgrst.object",
      );
      if (url.pathname.endsWith("/rpc/donor_own_donations") && s.donation) {
        const row = {
          ...s.donation,
          missionary: {
            ...project(
              s.donation.missionary as Row,
              workerSelect(DONOR_OWN_DONATIONS_WORKER),
            ),
            profile: { id: "profile-m" },
          },
        };
        return Response.json([row]);
      }
      if (table === "field_policies") {
        const recordType = url.searchParams
          .get("record_type")
          ?.replace(/^eq\./, "");
        const surface = url.searchParams.get("surface")?.replace(/^eq\./, "");
        const matched = POLICY_ROWS.filter(
          (r: Record<string, unknown>) =>
            (!recordType || r.record_type === recordType) &&
            (!surface || r.surface === surface),
        );
        return Response.json(matched);
      }
      return Response.json(one ? null : []);
    };
    const client = createClient("http://postgrest.test", "anon-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: fetchStub },
    });
    return {
      ...actual,
      createRequestSessionClient: async () => client,
    };
  },
);
vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));

const donor: AuthContext = {
  userId: "profile-d",
  email: null,
  tenantId: "tenant-a",
  role: "donor",
  memberships: membershipsForRole("donor", "tenant-a"),
  assignment: {
    assignmentId: "assignment-donor",
    userId: "profile-d",
    tenantId: "tenant-a",
    membershipRole: "donor",
    staffRole: null,
    isTenantAdmin: false,
    revision: "rev-1",
  },
  profileId: "profile-d",
  isAuthenticated: true,
};

const request = (method: "GET") =>
  new NextRequest("http://localhost/api/donations", {
    method,
    headers: { authorization: "Bearer test-token" },
  });

beforeEach(() => {
  s.auth = donor;
  s.donation = {
    id: "gift-1",
    tenant_id: "tenant-a",
    donor_id: "donor-1",
    missionary_id: "missionary-1",
    fund_id: null,
    amount: 2500,
    currency: "usd",
    status: "completed",
    donor: { id: "donor-1", profile: { id: "profile-d" } },
    missionary: WORKER_ROW,
  };
});

describe("AL-2678 r1 (Q4): a donor's donations responses carry none of a worker's private columns", () => {
  it("GET /api/donations names the worker by its public name and returns none of its private columns or its profile's name (D-18, AL-2678 WP5 rest: the stub answers the caller's account link, through which the donor is found; AL-2677 WP4b PR 9: DONATION_WITH_PARTIES_SELECT is deleted with the GraphQL handler, its one reader, so the stub answers the worker columns donor_own_donations builds in 20270138010000_wp4b_wave2a_portals.sql)", async () => {
    const response = await GET(request("GET"));
    const body = (await response.json()) as {
      donations: Array<{ missionary: Row & { profile: Row } }>;
    };
    expect(response.status, JSON.stringify(body)).toBe(200);
    const worker = body.donations[0]!.missionary;
    expect(worker.worker_public_name).toBe("Cedar");
    expect(PRIVATE_WORKER_COLUMNS.filter((column) => column in worker)).toEqual(
      [],
    );
    expect(Object.keys(worker.profile).sort()).toEqual(["avatar_url", "id"]);
  });
});

describe("AL-2678 r2a (gate g): the projecting stub refuses a select part it cannot project, instead of dropping it", () => {
  it.each([
    ["an aliased column", "id, name:display_name", "name:display_name"],
    ["a cast", "id, id::text", "id::text"],
    ["a spread embed", "id, ...profile(id)", "...profile(id)"],
    ["an aggregate", "id, count()", "count()"],
  ])("project throws on %s, naming the part", (_label, select, part) => {
    expect(() => project(WORKER_ROW, select)).toThrow(part);
  });

  it("project throws on a requested column the fixture row does not hold, naming it, and keeps a column that is present and null (second round B5)", () => {
    expect(() => project(WORKER_ROW, "id, missing_column")).toThrow(
      "missing_column",
    );
    expect(project({ id: "x", note: null }, "id, note")).toEqual({
      id: "x",
      note: null,
    });
  });

  it("workerSelect throws on a select with no worker embed and on one whose embed is not closed", () => {
    expect(() => workerSelect("id, amount")).toThrow();
    expect(() =>
      workerSelect("*, missionary:missionaries(id, worker_public_name"),
    ).toThrow();
  });

  it("reads the approved profile without profiles!profile_id for gift history (D-18, AL-2677 WP4b PR 9: DONATION_WITH_PARTIES_SELECT is deleted with the GraphQL handler, its one reader, so the projection is the worker object donor_own_donations builds)", () => {
    expect(
      project(WORKER_ROW, workerSelect(DONOR_OWN_DONATIONS_WORKER)),
    ).toEqual({
      id: "missionary-1",
      tenant_id: "tenant-a",
      worker_public_profile: {
        story: "Approved biography",
        tagline: null,
        photo_url: "/api/media/608d64c0-6203-4d4f-8e51-3e26c6410603",
      },
      mission_field: "Field",
      funding_goal: 100,
      current_funding: 50,
      created_at: "2026-10-24T00:00:00.000Z",
      updated_at: "2026-10-24T00:00:00.000Z",
      worker_public_name: "Cedar",
    });
  });
});
