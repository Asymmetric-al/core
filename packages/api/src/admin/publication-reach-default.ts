import { NextResponse } from "next/server";
import { z } from "zod";

import { normalizesToNothing } from "./workers/safety-text";
import { provesRollback } from "../shared/command-outcome";
import { ApiHttpError, ensureJsonBody } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";

const NO_STORE = { "Cache-Control": "private, no-store" };

const setReachDefaultBodySchema = z
  .object({
    defaultReach: z.enum(["listed", "link_only"]),
    reason: z.string().min(1).max(500),
  })
  .strict();

type ReachDefaultRow = {
  default_reach?: unknown;
  reason?: unknown;
  set_at?: unknown;
};

function parseSetDefaultPayload(data: unknown): {
  defaultReach: "listed" | "link_only";
  setAt: string;
} {
  if (!data || typeof data !== "object") {
    throw new ApiHttpError(500, "Failed to set default publication reach");
  }

  const record = data as Record<string, unknown>;

  if (
    (record.default_reach !== "listed" &&
      record.default_reach !== "link_only") ||
    typeof record.set_at !== "string"
  ) {
    throw new ApiHttpError(500, "Failed to set default publication reach");
  }

  return {
    defaultReach: record.default_reach,
    setAt: record.set_at,
  };
}

export const GET = withOperation(
  async ({ auth, sessionClient }) => {
    const { data, error } = await (
      sessionClient as unknown as {
        from: (table: "publication_reach_defaults") => {
          select: (columns: "default_reach, reason, set_at") => {
            eq: (
              column: "tenant_id",
              value: string,
            ) => {
              maybeSingle: () => Promise<{
                data: ReachDefaultRow | null;
                error: { code?: string; message?: string } | null;
              }>;
            };
          };
        };
      }
    )
      .from("publication_reach_defaults")
      .select("default_reach, reason, set_at")
      .eq("tenant_id", auth.tenantId)
      .maybeSingle();

    if (error) {
      if (error.code === "42501") {
        throw new ApiHttpError(403, "Forbidden");
      }

      throw new ApiHttpError(500, "Failed to load default publication reach");
    }

    const reach =
      data?.default_reach === "listed" || data?.default_reach === "link_only"
        ? data.default_reach
        : null;

    return NextResponse.json(
      {
        defaultReach: reach,
        reason: typeof data?.reason === "string" ? data.reason : null,
        setAt: typeof data?.set_at === "string" ? data.set_at : null,
      },
      { status: 200, headers: NO_STORE },
    );
  },
  {
    capability: "sites.manage",
    roleClasses: ["staff"],
  },
);

export const PUT = withOperation(
  async ({ auth, request, sessionClient }) => {
    const rawBody = await ensureJsonBody(request);
    const parsed = setReachDefaultBodySchema.parse(rawBody);

    if (normalizesToNothing(parsed.reason)) {
      throw new ApiHttpError(
        400,
        "A reason is required to set the default publication reach.",
      );
    }

    const { data, error } = await (
      sessionClient as unknown as {
        rpc: (
          name: "set_publication_reach_default",
          params: Record<string, unknown>,
        ) => Promise<{
          data: unknown;
          error: { code?: string; message?: string } | null;
        }>;
      }
    ).rpc("set_publication_reach_default", {
      p_tenant_id: auth.tenantId,
      p_default_reach: parsed.defaultReach,
      p_reason: parsed.reason,
    });

    if (error) {
      if (error.code === "42501") {
        throw new ApiHttpError(403, "Forbidden");
      }

      if (error.code === "22023" || error.code === "22004") {
        throw new ApiHttpError(400, error.message || "Invalid request");
      }

      if (!provesRollback(error.code)) {
        throw new ApiHttpError(
          503,
          "Default reach update could not be confirmed; retry safely.",
        );
      }

      throw new ApiHttpError(500, "Failed to set default publication reach");
    }

    const saved = parseSetDefaultPayload(data);

    return NextResponse.json(
      {
        defaultReach: saved.defaultReach,
        setAt: saved.setAt,
      },
      { status: 200, headers: NO_STORE },
    );
  },
  {
    capability: "safety.restrict_publication",
    roleClasses: ["staff"],
  },
);
