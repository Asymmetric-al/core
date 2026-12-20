import type { Database } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { findMissionaryById } from "../../../../../packages/api/src/missionaries/queries";

function createSingleChainMock(result: {
  data: { id: string } | null;
  error: { message: string } | null;
}) {
  const supabase = createClient<Database>("https://example.test", "unit-test", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async () =>
        Response.json(result.error ?? result.data, {
          status: result.error ? 400 : 200,
        }),
    },
  });

  const table = supabase.from("missionaries");
  const query = table.select("id");

  type Reads = { from: (relation: "missionaries") => typeof table };

  const projection: { select: (columns: "id") => typeof query } = table;
  const from = vi.spyOn<Reads, "from">(supabase, "from").mockReturnValue(table);
  const select = vi.spyOn(projection, "select").mockReturnValue(query);
  const eq = vi.spyOn(query, "eq");
  const single = vi.spyOn(query, "single");

  return { supabase, from, select, eq, single };
}

describe("api/missionaries/queries", () => {
  it("returns missionary id for matching tenant (happy path)", async () => {
    const result = { data: { id: "missionary-1" }, error: null };
    const mock = createSingleChainMock(result);

    const response = await findMissionaryById(
      mock.supabase,
      "missionary-1",
      "tenant-1",
    );

    expect(response).toEqual({
      ...result,
      count: null,
      status: 200,
      statusText: "",
      success: true,
    });
    expect(mock.single).toHaveBeenCalledOnce();
    expect(mock.from).toHaveBeenCalledWith("missionaries");
    expect(mock.select).toHaveBeenCalledWith("id");
    expect(mock.eq).toHaveBeenNthCalledWith(1, "id", "missionary-1");
    expect(mock.eq).toHaveBeenNthCalledWith(2, "tenant_id", "tenant-1");
  });

  it("returns null data when missionary is not found", async () => {
    const result = { data: null, error: { message: "No rows found" } };
    const mock = createSingleChainMock(result);

    const response = await findMissionaryById(
      mock.supabase,
      "missing-id",
      "tenant-1",
    );

    expect(response).toEqual({
      ...result,
      count: null,
      status: 400,
      statusText: "",
      success: false,
    });
    expect(mock.single).toHaveBeenCalledOnce();
  });

  it("returns raw error from Supabase (error path)", async () => {
    const result = { data: null, error: { message: "query failed" } };
    const mock = createSingleChainMock(result);

    const response = await findMissionaryById(
      mock.supabase,
      "missionary-1",
      "tenant-1",
    );

    expect(response).toEqual({
      ...result,
      count: null,
      status: 400,
      statusText: "",
      success: false,
    });
    expect(mock.single).toHaveBeenCalledOnce();
  });
});
