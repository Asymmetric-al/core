import { callerHeaders, offlineCaller, tenantId } from "./offline-supabase";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { GET, PATCH, POST } from "../../src/admin/source-codes/route";

type SourceCodeFixtureRow = {
  id: string;
  tenant_id: string;
  code: string;
  label: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

type SourceCodeRpcArgs = {
  p_tenant_id: string;
  p_code?: string;
  p_source_code_id?: string;
  p_label?: string | null;
  p_is_active?: boolean | null;
  p_reason: string;
};

type SourceCodeRpcResponse = {
  data: {
    source_code_id: string;
    tenant_id: string;
    code: string;
    label: string;
    is_active: boolean;
    changed?: boolean;
  } | null;
  error: { code?: string; message: string } | null;
};

const listResponseSchema = z.object({
  sourceCodes: z.array(z.object({ code: z.string(), label: z.string() })),
});

const sourceArgs = z.strictObject({
  p_tenant_id: z.string(),
  p_code: z.string().optional(),
  p_source_code_id: z.string().optional(),
  p_label: z.string().nullish(),
  p_is_active: z.boolean().nullish(),
  p_reason: z.string(),
});

function makeFakeSession(options: {
  rows?: SourceCodeFixtureRow[];
  rpcHandler?: (
    fn: string,
    args: SourceCodeRpcArgs,
  ) => Promise<SourceCodeRpcResponse>;
}) {
  offlineCaller(
    async (url, request) => {
      if (url.pathname === "/rest/v1/giving_source_codes") {
        z.literal("code.asc").parse(url.searchParams.get("order"));

        return Response.json(options.rows ?? []);
      }

      if (!options.rpcHandler) {
        throw new Error("Unexpected source code mutation");
      }

      const result = await options.rpcHandler(
        url.pathname.replace("/rest/v1/rpc/", ""),
        sourceArgs.parse(await request.json()),
      );

      return result.error
        ? Response.json(result.error, { status: 400 })
        : Response.json(result.data);
    },
    { admin: true },
  );
}

describe("Mission Control giving source codes route (Item 8)", () => {
  it("guards all handlers with contributions.manage_settings on the caller lane", async () => {
    offlineCaller(() => {
      throw new Error(
        "A finance user without settings access reached the handler",
      );
    });

    for (const [method, handler] of Object.entries({ GET, POST, PATCH })) {
      const response = await handler(
        new NextRequest("https://admin.asymmetric.al/api/admin/source-codes", {
          method,
          headers: callerHeaders(),
        }),
      );

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({
        error: "Forbidden: requires contributions.manage_settings",
      });
    }
  });

  it("lists tenant source codes on GET via sessionClient", async () => {
    makeFakeSession({
      rows: [
        {
          id: "00000000-0000-0000-0000-000000000201",
          tenant_id: tenantId,
          code: "spring_2026",
          label: "Spring Appeal",
          is_active: true,
          created_at: "2026-11-23T00:00:00Z",
          updated_at: "2026-11-23T00:00:00Z",
        },
      ],
    });

    const res = await GET(
      new NextRequest("https://admin.asymmetric.al/api/admin/source-codes", {
        headers: callerHeaders(),
      }),
    );

    expect(res.status).toBe(200);

    const body = listResponseSchema.parse(await res.json());

    expect(body.sourceCodes).toHaveLength(1);
    expect(body.sourceCodes[0]).toMatchObject({
      code: "spring_2026",
      label: "Spring Appeal",
    });
  });

  it("creates a source code via create_giving_source_code RPC and maps validation/conflict errors", async () => {
    const rpc = vi.fn(
      async (
        _fn: string,
        args: SourceCodeRpcArgs,
      ): Promise<SourceCodeRpcResponse> => {
        if (args.p_code === "duplicate") {
          return {
            data: null,
            error: { code: "23505", message: "duplicate code" },
          };
        }

        return {
          data: {
            source_code_id: "00000000-0000-0000-0000-000000000202",
            tenant_id: args.p_tenant_id,
            code: (args.p_code ?? "").trim().toLowerCase(),
            label: args.p_label ?? "",
            is_active: true,
          },
          error: null,
        };
      },
    );

    makeFakeSession({ rpcHandler: rpc });

    const created = await POST(
      new NextRequest("https://admin.asymmetric.al/api/admin/source-codes", {
        method: "POST",
        headers: { ...callerHeaders(), "content-type": "application/json" },
        body: JSON.stringify({
          code: "Spring_2026",
          label: "Spring Mailer",
          reason: "Launch spring appeal",
        }),
      }),
    );

    expect(created.status).toBe(201);
    expect(rpc).toHaveBeenCalledWith("create_giving_source_code", {
      p_tenant_id: tenantId,
      p_code: "Spring_2026",
      p_label: "Spring Mailer",
      p_reason: "Launch spring appeal",
    });

    const dup = await POST(
      new NextRequest("https://admin.asymmetric.al/api/admin/source-codes", {
        method: "POST",
        headers: { ...callerHeaders(), "content-type": "application/json" },
        body: JSON.stringify({
          code: "duplicate",
          label: "Dup",
          reason: "Test conflict",
        }),
      }),
    );

    expect(dup.status).toBe(409);

    const blankReason = await POST(
      new NextRequest("https://admin.asymmetric.al/api/admin/source-codes", {
        method: "POST",
        headers: { ...callerHeaders(), "content-type": "application/json" },
        body: JSON.stringify({
          code: "autumn",
          label: "Autumn",
          reason: "   ",
        }),
      }),
    );

    expect(blankReason.status).toBe(400);
  });

  it("updates label or active state via update_giving_source_code RPC and maps 404/403", async () => {
    const missingId = "00000000-0000-0000-0000-000000000999";
    const okId = "00000000-0000-0000-0000-000000000201";

    const rpc = vi.fn(
      async (
        _fn: string,
        args: SourceCodeRpcArgs,
      ): Promise<SourceCodeRpcResponse> => {
        if (args.p_source_code_id === missingId) {
          return { data: null, error: { code: "P0002", message: "not found" } };
        }

        return {
          data: {
            changed: true,
            source_code_id: args.p_source_code_id ?? okId,
            tenant_id: args.p_tenant_id,
            code: "spring_2026",
            label: args.p_label ?? "Spring Appeal",
            is_active: args.p_is_active ?? true,
          },
          error: null,
        };
      },
    );

    makeFakeSession({ rpcHandler: rpc });

    const patched = await PATCH(
      new NextRequest("https://admin.asymmetric.al/api/admin/source-codes", {
        method: "PATCH",
        headers: { ...callerHeaders(), "content-type": "application/json" },
        body: JSON.stringify({
          id: okId,
          is_active: false,
          reason: "Retire campaign",
        }),
      }),
    );

    expect(patched.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("update_giving_source_code", {
      p_tenant_id: tenantId,
      p_source_code_id: okId,
      p_label: null,
      p_is_active: false,
      p_reason: "Retire campaign",
    });

    const notFound = await PATCH(
      new NextRequest("https://admin.asymmetric.al/api/admin/source-codes", {
        method: "PATCH",
        headers: { ...callerHeaders(), "content-type": "application/json" },
        body: JSON.stringify({
          id: missingId,
          label: "Renamed",
          reason: "Update label",
        }),
      }),
    );

    expect(notFound.status).toBe(404);

    const noFields = await PATCH(
      new NextRequest("https://admin.asymmetric.al/api/admin/source-codes", {
        method: "PATCH",
        headers: { ...callerHeaders(), "content-type": "application/json" },
        body: JSON.stringify({
          id: okId,
          reason: "Nothing changed",
        }),
      }),
    );

    expect(noFields.status).toBe(400);
  });
});
