import { getAdminClient } from "@asym/database/supabase/admin";
import { sendEmail } from "@asym/email";
import { z } from "zod";

import { readAuthSender } from "../auth/auth-mail";
import type { AuthMail } from "../auth/auth-mail";
import { isBareMailbox } from "../email/address";
import { evaluateEmailConsentRecord } from "../email/consent";
import type { EmailConsentRecord } from "../email/consent";
import {
  deliverMail,
  mailClient,
  refuseMail,
  unaddressableMail,
} from "../email/gateway";
import type {
  MailDependencies,
  MailOutcome,
  MailRefusal,
  MailSender,
} from "../email/gateway";
import { findProfileByUserId } from "../shared/queries";
import { MEMBER_INVITATION_EVENT } from "../workflows/events";
import {
  dispatchWithWorkClaim,
  mapWorkflowDispatchRequestRow,
} from "../workflows/ledger";
import type { WorkflowDispatchRequestRow } from "../workflows/ledger";

export type AuthMailPurpose =
  | "auth_recovery"
  | "auth_registration"
  | "auth_invitation"
  | "auth_address_change_current"
  | "auth_address_change_new"
  | "auth_address_changed"
  | "auth_account_claim"
  | "auth_monthly_gift_proof"
  | "auth_account_address"
  | "auth_sign_in";

export type AuthMailRequest<P extends AuthMailPurpose = AuthMailPurpose> = {
  purpose: P;
  tenantId: string;
  requestId: string;
  recipient:
    | { kind: "login" | "typed"; id: string; email: string }
    | { kind: "link"; email: string };
};

export type AuthMailAnchor = { selector: string } | { membershipId: string };

export class AuthMailStoreUnavailableError extends Error {
  constructor() {
    super("Auth mail's records are unavailable.");
    this.name = "AuthMailStoreUnavailableError";
  }
}

type AdminClient = NonNullable<ReturnType<typeof getAdminClient>["client"]>;

const errorWithCodeSchema = z.object({ code: z.string() });

const dispatchContextSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.null()]),
);

function adminClient(): AdminClient {
  const { client } = getAdminClient();

  if (!client) {
    throw new AuthMailStoreUnavailableError();
  }

  return client;
}

async function authSenderOf(tenantId: string): Promise<MailSender | null> {
  const sender = await readAuthSender(tenantId);

  return sender
    ? {
        apiKey: sender.apiKey,
        fromEmail: sender.fromEmail,
        fromName: sender.fromName ?? "",
        replyToEmail: sender.replyTo,
      }
    : null;
}

function consentFor(
  client: AdminClient,
  purpose: AuthMailPurpose,
  tenantId: string,
  email: string,
): Promise<EmailConsentRecord> {
  return evaluateEmailConsentRecord({
    supabaseAdmin: client,
    tenantId,
    email,
    donorId: null,
    messageType: "transactional",
    ...(purpose === "auth_invitation"
      ? { everyDonorAtAddress: true }
      : { hardSuppressionsOnly: true }),
  });
}

function dependencies(
  client: AdminClient,
  purpose: AuthMailPurpose,
): MailDependencies {
  return {
    sendEmail,
    readSender: authSenderOf,
    evaluateConsent: (input) =>
      consentFor(client, purpose, input.tenantId, input.email),
  };
}

async function refusalOf(
  client: AdminClient,
  request: AuthMailRequest,
  anchor?: AuthMailAnchor,
): Promise<MailRefusal> {
  let sourceId: string;
  const metadata: MailRefusal["metadata"] = { source: "auth_mail" };

  if (request.purpose === "auth_address_changed") {
    sourceId = request.requestId;
  } else if (!anchor) {
    throw new AuthMailStoreUnavailableError();
  } else if ("membershipId" in anchor) {
    sourceId = anchor.membershipId;
    metadata.anchor_kind = "membership";
  } else {
    const { data, error } = await mailClient(client).rpc(
      "mail_link_source_id",
      {
        p_kind: request.purpose.slice("auth_".length),
        p_selector: anchor.selector,
      },
    );

    if (error) {
      throw new AuthMailStoreUnavailableError();
    }

    if (data === null) {
      throw Object.assign(new Error("mail_anchor_not_found"), {
        code: "42501",
      });
    }

    const parsedSourceId = z.string().min(1).safeParse(data);

    if (!parsedSourceId.success) {
      throw new AuthMailStoreUnavailableError();
    }

    sourceId = parsedSourceId.data;
  }

  return {
    tenantId: request.tenantId,
    purpose: request.purpose,
    source: {
      kind:
        request.purpose === "auth_address_changed"
          ? "address_change"
          : "auth_request",
      id: sourceId,
    },
    stagedGiftId: null,
    recipient: {
      ...(request.recipient.kind === "link"
        ? { kind: "typed" as const, id: sourceId }
        : { kind: request.recipient.kind, id: request.recipient.id }),
      email: request.recipient.email,
      name: null,
      donorId: null,
    },
    submissionKey: `auth/${request.tenantId}/${request.requestId}/${request.purpose}`,
    metadata,
  };
}

export async function authMailConsent(input: {
  tenantId: string;
  purpose: AuthMailPurpose;
  email: string;
}): Promise<EmailConsentRecord> {
  return await consentFor(
    adminClient(),
    input.purpose,
    input.tenantId,
    input.email,
  );
}

export async function refuseAuthMail(
  request: AuthMailRequest,
  anchor: AuthMailAnchor,
): Promise<MailOutcome | null> {
  if (!isBareMailbox(request.recipient.email)) {
    return unaddressableMail();
  }

  const client = adminClient();

  const consent = await consentFor(
    client,
    request.purpose,
    request.tenantId,
    request.recipient.email,
  );

  if (consent.allowed) {
    return null;
  }

  return await refuseMail(
    mailClient(client),
    await refusalOf(client, request, anchor),
    dependencies(client, request.purpose),
    consent,
  );
}

export function deliverAuthMail(
  request: AuthMailRequest<"auth_address_changed">,
  mail: AuthMail,
): Promise<MailOutcome>;
export function deliverAuthMail(
  request: AuthMailRequest,
  mail: AuthMail,
  anchor: AuthMailAnchor,
  onProviderCall?: () => void,
  clientOverride?: AdminClient,
): Promise<MailOutcome>;
export async function deliverAuthMail(
  request: AuthMailRequest,
  mail: AuthMail,
  anchor?: AuthMailAnchor,
  onProviderCall?: () => void,
  clientOverride?: AdminClient,
): Promise<MailOutcome> {
  if (!isBareMailbox(request.recipient.email)) {
    return unaddressableMail();
  }

  const client = clientOverride ?? adminClient();
  let source: MailRefusal;

  try {
    source = await refusalOf(client, request, anchor);
  } catch (error) {
    const parsedError = errorWithCodeSchema.safeParse(error);

    if (
      !anchor ||
      !("selector" in anchor) ||
      (parsedError.success && parsedError.data.code === "42501")
    ) {
      throw error;
    }

    return { ...unaddressableMail(), errorCode: "mail_source_unavailable" };
  }

  return await deliverMail(
    mailClient(client),
    {
      ...source,
      followUp: request.purpose === "auth_address_changed",
      content: () => ({
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
      }),
    },
    {
      ...dependencies(client, request.purpose),
      sendEmail: onProviderCall
        ? (key, options) => sendEmail(key, options, onProviderCall)
        : sendEmail,
    },
  );
}

type InvitationDispatchRef = {
  id: string;
  tenantId: string;
  invitationId: string;
};

function invitationDispatchRow(
  client: AdminClient,
  ref: InvitationDispatchRef,
) {
  return client
    .from("workflow_dispatch_requests")
    .select("*")
    .eq("id", ref.id)
    .eq("tenant_id", ref.tenantId)
    .eq("subject_id", ref.invitationId)
    .eq("subject_type", "membership_invitation")
    .eq("product_area", "identity")
    .eq("workflow_name", MEMBER_INVITATION_EVENT)
    .maybeSingle();
}

export async function handOffMemberInvitation(
  ref: InvitationDispatchRef,
  deps?: { dispatchWithWorkClaim?: typeof dispatchWithWorkClaim },
) {
  try {
    const client = adminClient();
    const { data, error } = await invitationDispatchRow(client, ref);

    if (error) {
      throw new AuthMailStoreUnavailableError();
    }

    if (!data || (data.status !== "pending" && data.status !== "failed")) {
      return;
    }

    const parsedContext = dispatchContextSchema.safeParse(data.context);

    const row: WorkflowDispatchRequestRow = {
      ...data,
      status: data.status,
      context: parsedContext.success ? parsedContext.data : {},
    };

    const dispatchClaim = deps?.dispatchWithWorkClaim ?? dispatchWithWorkClaim;

    const handoff = await dispatchClaim(
      { client },
      mapWorkflowDispatchRequestRow(row),
      "members",
    );

    if (handoff.outcome === "failed") {
      throw new AuthMailStoreUnavailableError();
    }
  } catch {
    console.warn("[members] invitation_dispatch_deferred", {
      requestId: ref.id,
    });
  }
}

const mintResult = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("already_minted"),
    tenant_id: z.guid(),
    invitation_id: z.guid(),
    submission_id: z.guid(),
  }),
  z.object({
    outcome: z.literal("minted"),
    tenant_id: z.guid(),
    invitation_id: z.guid(),
    submission_id: z.guid(),
    surface: z.enum(["staff", "missionary"]),
    host: z.string().min(1),
    email: z.email(),
    inviter_user_id: z.guid(),
    selector: z.string().regex(/^[A-Za-z0-9_-]{32}$/),
    verifier: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    expires_at: z.iso.datetime({ offset: true }),
  }),
]);

const dispatchState = z.object({
  status: z.string(),
  dispatch_attempts: z.number().int().nonnegative(),
  last_error_code: z.string().nullable(),
  inviter_user_id: z.guid().nullable(),
  host_remapped: z.boolean(),
  live_unminted: z.boolean(),
});

async function readDispatchState(
  client: AdminClient,
  ref: InvitationDispatchRef,
) {
  const { data, error } = await mailClient(client).rpc(
    "read_member_invitation_dispatch",
    {
      p_dispatch_id: ref.id,
      p_expected_tenant_id: ref.tenantId,
      p_invitation_id: ref.invitationId,
    },
  );

  if (error) {
    throw new AuthMailStoreUnavailableError();
  }

  if (data === null) {
    return null;
  }

  const parsed = dispatchState.safeParse(data);

  if (!parsed.success) {
    throw new AuthMailStoreUnavailableError();
  }

  const work = parsed.data;

  if (work.status === "pending" || work.status === "failed") {
    throw new AuthMailStoreUnavailableError();
  }

  if (work.status !== "dispatched") {
    return null;
  }

  return {
    attempt: work.dispatch_attempts,
    stopped: work.last_error_code?.startsWith("invitation_") ?? false,
    inviterUserId: work.inviter_user_id,
    hostRemapped: work.host_remapped,
    liveUnminted: work.live_unminted,
  };
}

export async function readInvitationDispatch(ref: InvitationDispatchRef) {
  return await readDispatchState(adminClient(), ref);
}

type InvitationFailure =
  | "invitation_sender_unready"
  | "invitation_reissue_required";

export async function recordInvitationFailure(
  ref: InvitationDispatchRef,
  code: InvitationFailure,
) {
  const { error } = await adminClient()
    .from("workflow_dispatch_requests")
    .update({ last_error_code: code })
    .eq("id", ref.id)
    .eq("tenant_id", ref.tenantId)
    .eq("subject_id", ref.invitationId)
    .eq("subject_type", "membership_invitation")
    .eq("product_area", "identity")
    .eq("workflow_name", MEMBER_INVITATION_EVENT)
    .in("status", ["pending", "dispatched", "failed"])
    .is("last_error_code", null);

  if (error) {
    throw new AuthMailStoreUnavailableError();
  }
}

type MintResult = z.infer<typeof mintResult>;

function assertMintRef(
  parsed: z.ZodSafeParseResult<MintResult>,
  ref: InvitationDispatchRef,
): MintResult {
  if (
    !parsed.success ||
    parsed.data.tenant_id !== ref.tenantId ||
    parsed.data.invitation_id !== ref.invitationId ||
    parsed.data.submission_id !== ref.id
  ) {
    throw new AuthMailStoreUnavailableError();
  }

  return parsed.data;
}

export async function mintDispatchedInvitation(
  ref: InvitationDispatchRef,
  attempt: number,
) {
  const client = adminClient();

  const callMint = () =>
    mailClient(client).rpc("mint_member_invitation", {
      p_dispatch_id: ref.id,
      p_attempt: attempt,
    });

  const minted = await callMint();

  if (minted.error?.code === "42501") {
    const work = await readDispatchState(client, ref);

    if (!work) {
      return null;
    }

    if (work.hostRemapped) {
      return { outcome: "host_remapped" as const };
    }

    if (work.stopped) {
      return { outcome: "stopped" as const };
    }

    const retried = await callMint();

    if (retried.error?.code === "42501") {
      const after = await readDispatchState(client, ref);

      if (after?.hostRemapped) {
        return { outcome: "host_remapped" as const };
      }

      if (after?.stopped) {
        return { outcome: "stopped" as const };
      }

      if (after?.liveUnminted && after.attempt === attempt) {
        return { outcome: "mint_refused" as const };
      }

      return null;
    }

    if (retried.error) {
      throw new AuthMailStoreUnavailableError();
    }

    return assertMintRef(mintResult.safeParse(retried.data), ref);
  }

  if (minted.error) {
    throw new AuthMailStoreUnavailableError();
  }

  return assertMintRef(mintResult.safeParse(minted.data), ref);
}

export async function invitationInviterProfile(userId: string | null) {
  if (!userId) {
    throw new AuthMailStoreUnavailableError();
  }

  const { data, error } = await findProfileByUserId(adminClient(), userId);

  if (error || !data?.id) {
    throw new AuthMailStoreUnavailableError();
  }

  return data.id;
}

export async function invitationSubmissionStatus(ref: InvitationDispatchRef) {
  const { data, error } = await adminClient()
    .from("email_send_logs")
    .select("status")
    .eq("tenant_id", ref.tenantId)
    .eq("source_kind", "auth_request")
    .eq("source_id", ref.invitationId)
    .eq("purpose", "auth_invitation")
    .eq("idempotency_key", `auth/${ref.tenantId}/${ref.id}/auth_invitation`)
    .maybeSingle();

  if (error) {
    throw new AuthMailStoreUnavailableError();
  }

  if (!data) {
    return null;
  }

  switch (data.status) {
    case "sent":
    case "delivered":
    case "bounced":
    case "complained":
    case "suppressed":
    case "failed":
    case "not_sent": {
      return data.status;
    }

    case "unknown":
    case "submitting": {
      return "uncertain";
    }

    case "pending": {
      return "reissue_required";
    }

    default: {
      return "uncertain";
    }
  }
}
