import { markSharedOriginSessionChange } from "@asym/auth/clipboard-reset";
import {
  isNameTenantRefused,
  nameTenantIdOf,
  readNameTenantState,
  TENANT_HEADER,
} from "@asym/auth/request-headers";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ApiHttpError, ensureJsonBody } from "../shared/http-errors";
import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
} from "../shared/request-session-client";
import type { RequestSessionClient } from "../shared/request-session-client";

const acceptInvitationBodySchema = z.object({
  selector: z.string().trim().min(1).max(256),
  verifier: z.string().trim().min(1).max(256),
});

const acceptInvitationRpcPayloadSchema = z.object({
  invitation_id: z.string(),
  tenant_id: z.string(),
  membership_id: z.string(),
  user_id: z.string(),
  role: z.enum(["staff", "missionary"]),
  staff_role: z.string().nullable(),
  is_tenant_admin: z.boolean(),
  revived: z.boolean(),
  accepted_at: z.string(),
  party_id: z.string().optional(),
  assignment_id: z.string().optional(),
});

type AcceptInvitationRpcPayload = z.infer<
  typeof acceptInvitationRpcPayloadSchema
>;

const BUSY_TEXT = "This organization is busy right now. Try again.";

const KNOWN_REFUSALS: Record<
  string,
  { status: number; code: string; error: string }
> = {
  "55006": {
    status: 409,
    code: "WORKER_HAS_LOGIN",
    error: "This worker already has a login. Ask your organization for help.",
  },
  "21000": {
    status: 409,
    code: "LOGIN_TIED_ELSEWHERE",
    error:
      "This account already belongs to another person in this organization. Ask your organization for help.",
  },
  "55P03": {
    status: 503,
    code: "RETRY",
    error: BUSY_TEXT,
  },
  "40001": {
    status: 503,
    code: "RETRY",
    error: BUSY_TEXT,
  },
  "40P01": {
    status: 503,
    code: "RETRY",
    error: BUSY_TEXT,
  },
};

type AcceptRpcResult = {
  data: AcceptInvitationRpcPayload | null;
  error: { code?: string; message?: string } | null;
};

export interface AcceptRpcClient {
  rpc: (
    fn: "accept_membership_invitation",
    args: { p_selector: string; p_verifier: string },
  ) => AcceptRpcCall;
}

interface AcceptInvitationClient extends AcceptRpcClient {
  auth: {
    getUser: () => Promise<{
      data: { user: { id: string } | null };
      error: unknown;
    }>;
  };
}

export type AcceptOutcome =
  | { ok: true; data: AcceptInvitationRpcPayload }
  | { ok: false; status: number; code: string; error: string };

const INVITATION_INVALID = {
  ok: false,
  status: 403,
  code: "INVITATION_INVALID",
  error: "Invitation is invalid or no longer available",
} as const;

export async function acceptMembershipInvitation(
  client: RequestSessionClient | AcceptRpcClient,
  selector: string,
  verifier: string,
  nameTenantId: string | null,
): Promise<AcceptOutcome> {
  const { data, error } =
    "from" in client
      ? await (() => {
          const call = client.rpc("accept_membership_invitation", {
            p_selector: selector,
            p_verifier: verifier,
          });

          return nameTenantId
            ? call.setHeader(TENANT_HEADER, nameTenantId)
            : call;
        })()
      : await (() => {
          const call = client.rpc("accept_membership_invitation", {
            p_selector: selector,
            p_verifier: verifier,
          });

          return nameTenantId
            ? call.setHeader(TENANT_HEADER, nameTenantId)
            : call;
        })();

  if (!error && data) {
    const parsed = acceptInvitationRpcPayloadSchema.safeParse(data);

    if (parsed.success) {
      return { ok: true, data: parsed.data };
    }
  }

  const pgCode = error?.code;

  if (pgCode === "42501") {
    return INVITATION_INVALID;
  }

  if (pgCode === "55000") {
    return {
      ok: false,
      status: 409,
      code: "TENANT_INACTIVE",
      error:
        error?.message ||
        "This organization is not currently active and cannot accept invitations",
    };
  }

  if (pgCode === "23505") {
    return {
      ok: false,
      status: 409,
      code: "ALREADY_MEMBER",
      error:
        error?.message ||
        "You already hold this active membership in this organization",
    };
  }

  const worker = pgCode ? KNOWN_REFUSALS[pgCode] : undefined;

  if (worker) {
    return { ok: false, ...worker };
  }

  return {
    ok: false,
    status: 500,
    code: "INVITATION_ACCEPT_FAILED",
    error: "Could not accept invitation",
  };
}

interface AcceptRpcCall extends PromiseLike<AcceptRpcResult> {
  setHeader: (name: string, value: string) => AcceptRpcCall;
}

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

function invitationInvalid(): NextResponse {
  return NextResponse.json(
    { error: INVITATION_INVALID.error, code: INVITATION_INVALID.code },
    { status: INVITATION_INVALID.status, headers: NO_STORE_HEADERS },
  );
}

function redirectPathFor(
  tenantId: string,
  nameTenantId: string | null,
  off: boolean,
): string {
  if (off) {
    return `/${tenantId}`;
  }

  return tenantId === nameTenantId ? "/" : "/no-access";
}

export async function POST(request: NextRequest) {
  let rawBody: unknown;

  try {
    rawBody = await ensureJsonBody(request);
  } catch (error) {
    if (error instanceof ApiHttpError) {
      return NextResponse.json(
        { error: error.message, code: "INVALID_REQUEST" },
        { status: error.status, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(
      { error: "Invalid JSON body", code: "INVALID_REQUEST" },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const parsed = acceptInvitationBodySchema.safeParse(rawBody);

  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invitation is invalid or no longer available",
        code: "INVITATION_INVALID",
      },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  if (!requestCarriesSupabaseSession(request)) {
    return NextResponse.json(
      {
        error: "Sign in to accept this invitation.",
        code: "UNAUTHENTICATED",
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const sessionClient = (await createRequestSessionClient(
    request,
    null,
  )) as unknown as AcceptInvitationClient;

  const {
    data: { user },
    error: authError,
  } = await sessionClient.auth.getUser();

  if (authError || !user) {
    return NextResponse.json(
      {
        error: "Sign in to accept this invitation.",
        code: "UNAUTHENTICATED",
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const name = readNameTenantState(request.headers);

  if (isNameTenantRefused(name)) {
    return invitationInvalid();
  }

  const nameTenantId = nameTenantIdOf(name);

  const outcome = await acceptMembershipInvitation(
    sessionClient,
    parsed.data.selector,
    parsed.data.verifier,
    nameTenantId,
  );

  if (!outcome.ok) {
    return NextResponse.json(
      { error: outcome.error, code: outcome.code },
      { status: outcome.status, headers: NO_STORE_HEADERS },
    );
  }

  const data = outcome.data;

  return markSharedOriginSessionChange(
    NextResponse.json(
      {
        ...data,
        redirectPath: redirectPathFor(
          data.tenant_id,
          nameTenantId,
          name.kind === "off",
        ),
      },
      { status: 200, headers: NO_STORE_HEADERS },
    ),
  );
}
