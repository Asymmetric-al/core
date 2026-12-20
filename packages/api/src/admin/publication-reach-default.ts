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

const storedText = z.string();

const savedReachDefaultSchema = z.object({
  default_reach: z.enum(["listed", "link_only"]),
  set_at: z.string(),
});

export const GET = withOperation(
  async ({ auth, sessionClient }) => {
    const { data, error } = await sessionClient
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

    const reason = storedText.safeParse(data?.reason);
    const setAt = storedText.safeParse(data?.set_at);

    const reach =
      data?.default_reach === "listed" || data?.default_reach === "link_only"
        ? data.default_reach
        : null;

    return NextResponse.json(
      {
        defaultReach: reach,
        reason: reason.success ? reason.data : null,
        setAt: setAt.success ? setAt.data : null,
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

    const { data, error } = await sessionClient.rpc(
      "set_publication_reach_default",
      {
        p_tenant_id: auth.tenantId,
        p_default_reach: parsed.defaultReach,
        p_reason: parsed.reason,
      },
    );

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

    const saved = savedReachDefaultSchema.safeParse(data);

    if (!saved.success) {
      throw new ApiHttpError(500, "Failed to set default publication reach");
    }

    return NextResponse.json(
      {
        defaultReach: saved.data.default_reach,
        setAt: saved.data.set_at,
      },
      { status: 200, headers: NO_STORE },
    );
  },
  {
    capability: "safety.restrict_publication",
    roleClasses: ["staff"],
  },
);
