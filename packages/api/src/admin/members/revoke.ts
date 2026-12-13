import { NextResponse } from "next/server";
import { z } from "zod";

import { type MembershipRevokeAnswer } from "./command-answers";
import { databaseStaffRefusal } from "../../identity/staff-refusal";
import {
  ApiHttpError,
  ensureJsonBody,
  logApiError,
} from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

const revokeMembershipBodySchema = z.object({
  membershipId: z.string().uuid("A valid membership id is required"),
  reason: z
    .string()
    .transform((value) => value.trim())
    .refine((value) => value.length > 0, "A reason is required")
    .refine((value) => value.length <= 500, "Reason is too long"),
});

interface RevokeMembershipRpcClient {
  rpc(
    fn: "revoke_membership",
    args: {
      p_tenant_id: string;
      p_membership_id: string;
      p_reason: string;
    },
  ): Promise<{
    data: MembershipRevokeAnswer["result"] | null;
    error: { code?: string; message?: string } | null;
  }>;
}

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

    const parsed = revokeMembershipBodySchema.safeParse(rawBody);

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid revoke request" },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

    const client = sessionClient as unknown as RevokeMembershipRpcClient;

    const { data, error } = await client.rpc("revoke_membership", {
      p_tenant_id: ctx.tenantId,
      p_membership_id: parsed.data.membershipId,
      p_reason: parsed.data.reason,
    });

    if (error || !data) {
      const staffRefusal = databaseStaffRefusal(error);

      if (staffRefusal) {
        return staffRefusal;
      }

      if (error?.code === "42501") {
        const isLastAdminRefusal =
          typeof error.message === "string" &&
          error.message.includes("make someone else an administrator first");

        return NextResponse.json(
          {
            error: isLastAdminRefusal
              ? "This is the organization's last administrator; make someone else an administrator first"
              : "You do not have permission to revoke this membership.",
          },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }

      if (error?.code === "P0002") {
        return NextResponse.json(
          { error: "Membership not found." },
          { status: 404, headers: NO_STORE_HEADERS },
        );
      }

      if (error?.code === "22023") {
        return NextResponse.json(
          { error: "Invalid revoke request." },
          { status: 400, headers: NO_STORE_HEADERS },
        );
      }

      if (error) {
        logApiError("admin.members.revoke", error);
      }

      return NextResponse.json(
        { error: "Could not revoke membership" },
        { status: 500, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(
      { result: data } satisfies MembershipRevokeAnswer,
      { status: 200, headers: NO_STORE_HEADERS },
    );
  },
  { freshProof: true, capability: "people.manage_members" },
);
