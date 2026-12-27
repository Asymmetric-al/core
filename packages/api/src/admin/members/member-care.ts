import { NextResponse } from "next/server";
import { z } from "zod";

import { ownMemberCareAnswerSchema } from "./command-answers";
import type { OwnMemberCareAnswer } from "./command-answers";
import { databaseStaffRefusal } from "../../identity/staff-refusal";
import {
  ApiHttpError,
  ensureJsonBody,
  logApiError,
} from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

const ownMemberCareBodySchema = z.object({
  enabled: z.boolean("Say whether to give or give up Member Care access"),
  reason: z
    .string()
    .transform((value) => value.trim())
    .refine((value) => value.length > 0, "A reason is required")
    .refine((value) => value.length <= 500, "Reason is too long"),
});

const REFUSALS = [
  [
    "Another administrator must give you the Member care role",
    "Your organization has another administrator. Ask them to invite you with the Member care role.",
  ],
  [
    "is also an administrator role",
    "This Member care role is also your administrator role. Ask another administrator to change it.",
  ],
] as const;

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

export const POST = withOperation(
  async ({ auth: ctx, request, sessionClient }) => {
    let rawBody: unknown;

    try {
      rawBody = await ensureJsonBody(request);
    } catch (error) {
      if (error instanceof ApiHttpError) {
        return NextResponse.json(
          { error: error.message },
          { status: error.status, headers: NO_STORE_HEADERS },
        );
      }

      return NextResponse.json(
        { error: "Invalid JSON body" },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

    const parsed = ownMemberCareBodySchema.safeParse(rawBody);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid Member Care request",
        },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

    const { data, error } = await sessionClient.rpc("set_own_member_care", {
      p_tenant_id: ctx.tenantId,
      p_enabled: parsed.data.enabled,
      p_reason: parsed.data.reason,
    });

    if (error || data === null) {
      const staffRefusal = databaseStaffRefusal(error);

      if (staffRefusal) {
        return staffRefusal;
      }

      if (error?.code === "42501") {
        const refusal = REFUSALS.find(([said]) =>
          (error.message || "").includes(said),
        );

        return NextResponse.json(
          {
            error:
              refusal?.[1] ??
              "You do not have permission to change your Member Care access.",
          },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }

      if (error?.code === "22023") {
        return NextResponse.json(
          { error: "Invalid Member Care request." },
          { status: 400, headers: NO_STORE_HEADERS },
        );
      }

      if (error) {
        logApiError("admin.members.member-care", error);
      }

      return NextResponse.json(
        { error: "Could not change your Member Care access" },
        { status: 500, headers: NO_STORE_HEADERS },
      );
    }

    const answer = ownMemberCareAnswerSchema.safeParse({ result: data });

    if (!answer.success) {
      return NextResponse.json(
        { error: "Could not change your Member Care access" },
        { status: 500, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(answer.data satisfies OwnMemberCareAnswer, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  },
  { freshProof: true, capability: "people.manage_members" },
);
