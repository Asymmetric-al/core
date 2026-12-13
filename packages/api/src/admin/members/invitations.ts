import { isCoreName } from "@asym/auth/core-names";
import { isOrganizationNameRequest } from "@asym/auth/organization-name";
import { crossAppHref } from "@asym/database/app-base-path";
import { after, NextResponse } from "next/server";
import { z } from "zod";

import { type MembershipInvitationSummary } from "./invitation-answer";
import { linkOrigin } from "../../auth/link-request";
import { handOffMemberInvitation } from "../../identity/auth-mail-store";
import { databaseStaffRefusal } from "../../identity/staff-refusal";
import { ApiHttpError, ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

const STAFF_SUBROLES = [
  "finance",
  "mobilizer",
  "development",
  "hr",
  "member_care",
] as const;

const inviteMemberBodySchema = z
  .object({
    issuanceKey: z.guid("Refresh Members before creating an invitation."),
    email: z
      .string()
      .trim()
      .email("A valid email address is required")
      .max(320),
    role: z.enum(["staff", "missionary"]),
    staffRole: z.enum(STAFF_SUBROLES).nullable().optional(),
    isTenantAdmin: z.boolean().optional().default(false),
    reason: z
      .string()
      .transform((value) => value.trim())
      .refine((value) => value.length > 0, "A reason is required")
      .refine((value) => value.length <= 500, "Reason is too long"),
  })
  .superRefine((value, ctx) => {
    if (value.role === "staff" && !value.staffRole) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["staffRole"],
        message: "Select a staff sub-role.",
      });
    }

    if (value.role === "missionary" && value.staffRole) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["staffRole"],
        message: "Missionary invitations do not carry a staff sub-role.",
      });
    }

    if (value.role === "missionary" && value.isTenantAdmin) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["isTenantAdmin"],
        message: "Only staff invitations can grant administrator access.",
      });
    }
  });

export type { MembershipInvitationSummary } from "./invitation-answer";

const invitationFields = {
  invitation_id: z.guid(),
  tenant_id: z.guid(),
  expires_at: z.string(),
  role: z.enum(["staff", "missionary"]),
  staff_role: z.string().nullable(),
  is_tenant_admin: z.boolean(),
};

const preparedInvitation = z.discriminatedUnion("outcome", [
  z.object({
    ...invitationFields,
    outcome: z.literal("queued"),
    dispatch_id: z.guid(),
  }),
  z.object({ ...invitationFields, outcome: z.literal("already_issued") }),
  z.object({
    ...invitationFields,
    outcome: z.literal("handoff"),
    host: z.string().refine((host) => isCoreName(host)),
    selector: z.string().regex(/^[A-Za-z0-9_-]{32}$/),
    verifier: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  }),
]);

interface InvitationsRpcClient {
  rpc(
    fn: "tenant_membership_invitations_list" | "tenant_membership_invitations",
    args: { p_tenant_id: string },
  ): Promise<{
    data: MembershipInvitationSummary[] | null;
    error: { code?: string; message?: string } | null;
  }>;
  rpc(
    fn: "create_member_invitation",
    args: {
      p_tenant_id: string;
      p_issuance_key: string;
      p_email: string;
      p_role: string;
      p_staff_role: string | null;
      p_is_tenant_admin: boolean;
      p_reason: string;
    },
  ): Promise<{
    data: unknown;
    error: { code?: string; message?: string } | null;
  }>;
}

const INVITATION_RESPONSE_HEADERS = {
  "Cache-Control": "private, no-store, no-transform, max-age=0",
  "CDN-Cache-Control": "no-store",
  "Vercel-CDN-Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
} as const;

function isMissingInvitationListReader(error: {
  code?: string;
  message?: string;
}): boolean {
  return error.code === "PGRST202" || error.code === "42883";
}

export const GET = withOperation(
  async ({ auth: ctx, sessionClient }) => {
    const client = sessionClient as unknown as InvitationsRpcClient;

    let { data, error } = await client.rpc(
      "tenant_membership_invitations_list",
      {
        p_tenant_id: ctx.tenantId,
      },
    );

    if (error && isMissingInvitationListReader(error)) {
      ({ data, error } = await client.rpc("tenant_membership_invitations", {
        p_tenant_id: ctx.tenantId,
      }));
    }

    if (error) {
      const staffRefusal = databaseStaffRefusal(error);

      if (staffRefusal) {
        return staffRefusal;
      }

      const status = error.code === "42501" ? 403 : 500;

      return NextResponse.json(
        {
          error:
            status === 403
              ? error.message || "Forbidden"
              : "Could not load invitations",
        },
        {
          status,
          headers: INVITATION_RESPONSE_HEADERS,
        },
      );
    }

    return NextResponse.json(
      { invitations: data ?? [] },
      { status: 200, headers: INVITATION_RESPONSE_HEADERS },
    );
  },
  { capability: "people.manage_members" },
);

export const POST = withOperation(
  async ({ auth: ctx, request, sessionClient }) => {
    let rawBody: unknown;

    try {
      rawBody = await ensureJsonBody(request);
    } catch (error) {
      if (error instanceof ApiHttpError) {
        return NextResponse.json(
          { error: error.message },
          { status: error.status, headers: INVITATION_RESPONSE_HEADERS },
        );
      }

      return NextResponse.json(
        { error: "Invalid JSON body" },
        { status: 400, headers: INVITATION_RESPONSE_HEADERS },
      );
    }

    const parsed = inviteMemberBodySchema.safeParse(rawBody);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid invitation details",
        },
        { status: 400, headers: INVITATION_RESPONSE_HEADERS },
      );
    }

    if (isOrganizationNameRequest(request)) {
      return NextResponse.json(
        { error: "Open Members on Core to issue an invitation." },
        { status: 404, headers: INVITATION_RESPONSE_HEADERS },
      );
    }

    const client = sessionClient as unknown as InvitationsRpcClient;

    const { data, error } = await client.rpc("create_member_invitation", {
      p_tenant_id: ctx.tenantId,
      p_issuance_key: parsed.data.issuanceKey,
      p_email: parsed.data.email,
      p_role: parsed.data.role,
      p_staff_role:
        parsed.data.role === "staff" ? (parsed.data.staffRole ?? null) : null,
      p_is_tenant_admin:
        parsed.data.role === "staff" ? parsed.data.isTenantAdmin : false,
      p_reason: parsed.data.reason,
    });

    if (error || !data) {
      const staffRefusal = databaseStaffRefusal(error);

      if (staffRefusal) {
        return staffRefusal;
      }

      const status =
        error?.code === "42501"
          ? 403
          : error?.code === "23505" || error?.code === "55000"
            ? 409
            : error?.code === "22023" || error?.code === "22004"
              ? 400
              : 503;

      return NextResponse.json(
        {
          error:
            "Could not create the invitation. Check pending invitations before trying again.",
        },
        { status, headers: INVITATION_RESPONSE_HEADERS },
      );
    }

    const result = preparedInvitation.safeParse(data);

    if (
      !result.success ||
      result.data.tenant_id !== ctx.tenantId ||
      result.data.role !== parsed.data.role
    ) {
      return NextResponse.json(
        { error: "Invitation outcome unavailable." },
        { status: 503, headers: INVITATION_RESPONSE_HEADERS },
      );
    }

    const entry = result.data;

    const invitation = {
      invitation_id: entry.invitation_id,
      tenant_id: entry.tenant_id,
      expires_at: entry.expires_at,
      role: entry.role,
      staff_role: entry.staff_role,
      is_tenant_admin: entry.is_tenant_admin,
    };

    if (entry.outcome === "queued") {
      const ref = {
        id: entry.dispatch_id,
        tenantId: entry.tenant_id,
        invitationId: entry.invitation_id,
      };

      after(() => handOffMemberInvitation(ref));
    }

    const answer =
      entry.outcome === "handoff"
        ? {
            invitation,
            delivery: entry.outcome,
            handoffUrl:
              linkOrigin(entry.host) +
              crossAppHref(
                entry.role === "staff" ? "admin" : "missionary",
                `/invite/${entry.selector}#${entry.verifier}`,
              ),
          }
        : { invitation, delivery: entry.outcome };

    return NextResponse.json(answer, {
      status: 201,
      headers: INVITATION_RESPONSE_HEADERS,
    });
  },
  { freshProof: true, capability: "people.manage_members" },
);
