import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it, vi } from "vitest";

import { findFullProfileById } from "../../../../../packages/api/src/profile/queries";

function createSingleChainMock(result: {
  data: unknown;
  error: { message: string } | null;
}) {
  const requests: URL[] = [];

  const supabase = createFakeSupabaseClient(async (input, init) => {
    requests.push(postgrestRequestUrl(input));

    if (
      new Headers(init?.headers).get("accept") !==
      "application/vnd.pgrst.object+json"
    ) {
      throw new Error("Expected a single profile");
    }

    return result.error
      ? Response.json(result.error, { status: 400 })
      : Response.json(result.data);
  });

  const rpc = vi.spyOn(supabase, "rpc");

  return { supabase, requests, rpc };
}

/**
 * Council round 1 on WP2a, F12: the one caller passes the signed-in person's
 * profile, whose membership in the request's tenant the resolver has checked,
 * so the lookup reads no membership again (it used to read
 * tenant_member_profiles first). Profiles are read by id, never by the
 * profile's tenant column (AL-2675, NR-68).
 */
describe("api/profile/queries", () => {
  it("returns the signed-in person's full profile by id, reading no membership again", async () => {
    const result = {
      data: { id: "profile-1", tenant_id: "tenant-1" },
      error: null,
    };

    const mock = createSingleChainMock(result);

    const response = await findFullProfileById(mock.supabase, "profile-1");

    expect(response).toEqual({
      ...result,
      count: null,
      success: true,
      status: 200,
      statusText: "",
    });
    expect(mock.rpc).not.toHaveBeenCalled();
    expect(mock.requests).toHaveLength(1);
    expect(mock.requests[0]?.pathname).toBe("/rest/v1/profiles");
    expect([...(mock.requests[0]?.searchParams ?? [])]).toEqual([
      ["select", "id,email,first_name,last_name,avatar_url"],
      ["id", "eq.profile-1"],
    ]);
  });

  it("returns null data for missing profile", async () => {
    const result = { data: null, error: { message: "No rows found" } };
    const mock = createSingleChainMock(result);

    const response = await findFullProfileById(mock.supabase, "profile-1");

    expect(response).toEqual({
      ...result,
      count: null,
      success: false,
      status: 400,
      statusText: "",
    });
  });

  it("returns raw error from Supabase (error path)", async () => {
    const result = { data: null, error: { message: "database timeout" } };
    const mock = createSingleChainMock(result);

    const response = await findFullProfileById(mock.supabase, "profile-1");

    expect(response).toEqual({
      ...result,
      count: null,
      success: false,
      status: 400,
      statusText: "",
    });
  });
});
