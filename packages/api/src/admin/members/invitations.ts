import type { RequestSessionClient } from "../../shared/request-session-client";
import { isCoreName } from "@asym/auth/core-names";
import { isOrganizationNameRequest } from "@asym/auth/organization-name";
import { crossAppHref } from "@asym/database/app-base-path";
import { rpcArgs } from "@asym/database/types";
import type { Database } from "@asym/database/types";
import { isDonorLoginAddress } from "@asym/env/donor-login-address";
import { after, NextResponse } from "next/server";
import { z } from "zod";

import { linkOrigin } from "../../auth/link-request";
import { handOffMemberInvitation } from "../../identity/auth-mail-store";
import { databaseStaffRefusal } from "../../identity/staff-refusal";
import { ApiHttpError, ensureJsonBody } from "../../shared/http-errors";
import { newestFirst } from "../../shared/newest-first";
import { readAllAfterId } from "../../shared/read-all-pages";
import { withOperation } from "../../shared/with-operation";

const STAFF_SUBROLES = [
  "finance",
  "mobilizer",
  "development",
  "hr",
  "member_care",
] as const;

const MISSIONARY_NEEDS_WORKER =
  "A missionary's invitation names their worker record. Reload Members and choose the worker.";

const INVALID_EMAIL = "A valid email address is required";

const inviteMemberBodySchema = z
  .object({
    issuanceKey: z.guid("Refresh Members before creating an invitation."),
    email: z
      .string()
      .trim()
      .max(320)
      .pipe(z.email(INVALID_EMAIL))
      .refine((email) => !isDonorLoginAddress(email), INVALID_EMAIL),
    role: z.literal("staff", {
      error: (issue) =>
        issue.input === "missionary" ? MISSIONARY_NEEDS_WORKER : undefined,
    }),
    staffRole: z.enum(STAFF_SUBROLES).nullable().optional(),
    isTenantAdmin: z.boolean().optional().default(false),
    reason: z
      .string()
      .transform((value) => value.trim())
      .refine((value) => value.length > 0, "A reason is required")
      .refine((value) => value.length <= 500, "Reason is too long"),
  })
  .superRefine((value, ctx) => {
    if (!value.staffRole) {
      ctx.addIssue({
        code: "custom",
        path: ["staffRole"],
        message: "Select a staff sub-role.",
      });
    }
  });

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

type InvitationListRow =
  | Database["public"]["Functions"]["tenant_membership_invitations_list"]["Returns"][number]
  | Database["public"]["Functions"]["tenant_membership_invitations"]["Returns"][number];

type InvitationReadError = { code?: string; message: string };

type InvitationReader =
  | "tenant_membership_invitations_list"
  | "tenant_membership_invitations";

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

function createInvitationErrorStatus(code: string | undefined): number {
  if (code === "42501") {
    return 403;
  }

  if (code === "23505" || code === "55000") {
    return 409;
  }

  if (code === "22023" || code === "22004") {
    return 400;
  }

  return 503;
}

async function readInvitationPage(
  client: RequestSessionClient,
  reader: InvitationReader,
  tenantId: string,
  afterId: string | null,
  pageSize: number,
): Promise<{
  data: InvitationListRow[] | null;
  error: InvitationReadError | null;
}> {
  const query = client
    .rpc(reader, { p_tenant_id: tenantId })
    .order("id", { ascending: true })
    .limit(pageSize);

  return await (afterId === null ? query : query.gt("id", afterId));
}

async function readInvitations(
  client: RequestSessionClient,
  tenantId: string,
): Promise<
  | { invitations: InvitationListRow[]; error: null }
  | { invitations: null; error: InvitationReadError }
> {
  let reader: InvitationReader = "tenant_membership_invitations_list";
  let failed: InvitationReadError | null = null;

  const rows = await readAllAfterId(async (afterId, pageSize) => {
    let page = await readInvitationPage(
      client,
      reader,
      tenantId,
      afterId,
      pageSize,
    );

    if (
      afterId === null &&
      page.error &&
      isMissingInvitationListReader(page.error)
    ) {
      reader = "tenant_membership_invitations";
      page = await readInvitationPage(
        client,
        reader,
        tenantId,
        afterId,
        pageSize,
      );
    }

    failed = page.error;

    return page;
  }).catch(() => null);

  if (rows === null) {
    return {
      invitations: null,
      error: failed ?? { message: `${reader} page` },
    };
  }

  return { invitations: rows.sort(newestFirst("created_at")), error: null };
}

export const GET = withOperation(
  async ({ auth: ctx, sessionClient }) => {
    const { invitations, error } = await readInvitations(
      sessionClient,
      ctx.tenantId,
    );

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
      { invitations },
      { status: 200, headers: INVITATION_RESPONSE_HEADERS },
    );
  },
  { capability: "people.manage_members" },
);

type CreateInvitationArgs =
  Database["public"]["Functions"]["create_member_invitation"]["Args"];

async function issueInvitation(
  client: RequestSessionClient,
  args: CreateInvitationArgs,
) {
  return await client.rpc("create_member_invitation", args);
}

export function createMemberInvitationPost(
  dispatch: typeof handOffMemberInvitation,
  issue = issueInvitation,
) {
  return withOperation(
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

      const { data, error } = await issue(
        sessionClient,
        rpcArgs("create_member_invitation", {
          p_tenant_id: ctx.tenantId,
          p_issuance_key: parsed.data.issuanceKey,
          p_email: parsed.data.email,
          p_role: parsed.data.role,
          p_staff_role: parsed.data.staffRole ?? null,
          p_is_tenant_admin: parsed.data.isTenantAdmin,
          p_reason: parsed.data.reason,
        }),
      );

      if (error || data === null) {
        const staffRefusal = databaseStaffRefusal(error);

        if (staffRefusal) {
          return staffRefusal;
        }

        const status = createInvitationErrorStatus(error?.code);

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

        after(() => dispatch(ref));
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
}

export const POST = createMemberInvitationPost(handOffMemberInvitation);
