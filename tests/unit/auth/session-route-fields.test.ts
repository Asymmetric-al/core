import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { GET } from "../../../packages/api/src/auth/session";

const USER = {
  id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
  email: "ada@example.test",
};

const NAMED = [
  "avatar_url",
  "display_name",
  "email",
  "first_name",
  "id",
  "last_name",
  "user_id",
];

const ROW = {
  id: "p-1",
  user_id: USER.id,
  email: USER.email,
  first_name: "Ada",
  last_name: "Lovelace",
  display_name: "Ada",
  avatar_url: null,
  full_name: "Ada Lovelace",
  phone: "+1 555 0100",
  tenant_id: "00000000-0000-0000-0000-00000000000b",
  role: "admin",
  created_at: "2026-11-01T00:00:00Z",
  updated_at: "2026-11-02T00:00:00Z",
  a_column_added_later: "anything",
};

const h = vi.hoisted(() => ({ select: vi.fn() }));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: USER }, error: null }),
    },
    from: () => ({
      select: (columns: string) => {
        h.select(columns);

        return {
          eq: () => ({ maybeSingle: async () => ({ data: ROW, error: null }) }),
        };
      },
    }),
  }),
}));

beforeEach(() => {
  h.select.mockReset();
});

describe("AL-2671 N6 PR 1 fix round 1, R4: the session route names the profile fields it returns", () => {
  it("asks for the named fields one by one, never every column", async () => {
    await GET(new Request("http://localhost:3000/api/auth/session?profile=1"));
    expect(h.select).toHaveBeenCalledOnce();

    const firstCall = h.select.mock.calls[0];
    assert.isDefined(firstCall);

    const columns = String(firstCall[0])
      .split(",")
      .map((column) => column.trim())
      .sort();

    expect(columns).toEqual(NAMED);
  });

  it("answers exactly the named fields: no organization, no role, nothing added later", async () => {
    const response = await GET(
      new Request("http://localhost:3000/api/auth/session?profile=1"),
    );

    const body = z
      .object({ profile: z.record(z.string(), z.string().nullable()) })
      .parse(await response.json());

    expect(Object.keys(body.profile).sort()).toEqual(NAMED);
    expect(body.profile).not.toHaveProperty("tenant_id");
    expect(body.profile).not.toHaveProperty("role");
  });
});
