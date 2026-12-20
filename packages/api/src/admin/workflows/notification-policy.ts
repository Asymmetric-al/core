import { NextResponse } from "next/server";
import { z } from "zod";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

const overridesSchema = z
  .object({
    urgentOnRetry: z.array(z.string().min(1).max(64)).max(16).optional(),
    muteFailed: z.array(z.string().min(1).max(64)).max(16).optional(),
  })
  .strict();

/** Tenant admins read the current workflow notification overrides. */
export const GET = withOperation(
  async ({ sessionClient, auth }) => {
    const { data, error } = await sessionClient
      .from("workflow_notification_policies")
      .select("overrides")
      .eq("tenant_id", auth.tenantId)
      .maybeSingle();

    if (error) {
      return NextResponse.json(
        { error: "Could not read the notification policy." },
        { status: 503 },
      );
    }

    return NextResponse.json({ overrides: data?.overrides ?? {} });
  },
  { tenantAdministrator: true },
);

/**
 * Tenant admins adjust notification behavior. Only bounded override knobs
 * are accepted; the quiet defaults stay in code so adjustments cannot make
 * the default noisy for everyone.
 */
export const PUT = withOperation(
  async ({ sessionClient, auth, request }) => {
    const parsed = overridesSchema.safeParse(await ensureJsonBody(request));

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid notification policy." },
        { status: 400 },
      );
    }

    const { error } = await sessionClient.rpc(
      "upsert_workflow_notification_policy",
      { p_tenant_id: auth.tenantId, p_overrides: parsed.data },
    );

    if (error?.code === "42501") {
      return NextResponse.json(
        { error: "Tenant administrator access is required." },
        { status: 403 },
      );
    }

    if (error) {
      return NextResponse.json(
        { error: "Could not save the notification policy." },
        { status: 503 },
      );
    }

    return NextResponse.json({ saved: true, overrides: parsed.data });
  },
  { tenantAdministrator: true },
);
