import { NextResponse } from "next/server";
import { z } from "zod";

import { invitationRevokeAnswerSchema } from "./command-answers";
import type { InvitationRevokeAnswer } from "./command-answers";
import { databaseStaffRefusal } from "../../identity/staff-refusal";
import {
  ApiHttpError,
  ensureJsonBody,
  logApiError,
} from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

const invitationIdSchema = z.uuid("A valid invitation id is required");

const revokeInvitationBodySchema = z.object({
  reason: z
    .string()
    .transform((value) => value.trim())
    .refine((value) => value.length > 0, "A reason is required")
    .refine((value) => value.length <= 500, "Reason is too long"),
});

type RevokeInvitationRouteContext = {
  params: Promise<{ invitationId: string }>;
};

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

export const POST = withOperation<RevokeInvitationRouteContext>(
  async ({ auth: ctx, request, sessionClient }, routeContext) => {
    const rawParams = routeContext?.params ? await routeContext.params : null;
    const idParsed = invitationIdSchema.safeParse(rawParams?.invitationId);

    if (!idParsed.success) {
      return NextResponse.json(
        { error: idParsed.error.issues[0]?.message ?? "Invalid invitation id" },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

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

    const parsed = revokeInvitationBodySchema.safeParse(rawBody);

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid revoke request" },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

    const { data, error } = await sessionClient.rpc(
      "revoke_membership_invitation",
      {
        p_tenant_id: ctx.tenantId,
        p_invitation_id: idParsed.data,
        p_reason: parsed.data.reason,
      },
    );

    if (error || data === null) {
      const staffRefusal = databaseStaffRefusal(error);

      if (staffRefusal) {
        return staffRefusal;
      }

      if (error?.code === "42501") {
        return NextResponse.json(
          { error: "You do not have permission to revoke this invitation." },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }

      if (error?.code === "P0002") {
        return NextResponse.json(
          { error: "Invitation not found." },
          { status: 404, headers: NO_STORE_HEADERS },
        );
      }

      if (error?.code === "55000") {
        return NextResponse.json(
          { error: "This invitation can no longer be revoked." },
          { status: 409, headers: NO_STORE_HEADERS },
        );
      }

      if (error?.code === "22023" || error?.code === "22004") {
        return NextResponse.json(
          { error: "Invalid revoke request." },
          { status: 400, headers: NO_STORE_HEADERS },
        );
      }

      if (error) {
        logApiError("admin.members.revoke_invitation", error);
      }

      return NextResponse.json(
        { error: "Could not revoke invitation" },
        { status: 500, headers: NO_STORE_HEADERS },
      );
    }

    const answer = invitationRevokeAnswerSchema.safeParse({ result: data });

    if (!answer.success) {
      return NextResponse.json(
        { error: "Could not revoke invitation" },
        { status: 500, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(answer.data satisfies InvitationRevokeAnswer, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  },
  { freshProof: true, capability: "people.manage_members" },
);
