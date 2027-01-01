import { providerAddressOf } from "@asym/auth/login-mailbox";
import type { MailAddress, ProviderAddress } from "@asym/auth/login-mailbox";
import { getAdminClient } from "@asym/database/supabase/admin";
import { rpcArgs } from "@asym/database/types";
import type {
  Database,
  Json,
  JsonObject,
  RpcArgs,
  RpcClient,
  RpcFunctionName,
} from "@asym/database/types";
import { z } from "zod";

import { identityService } from "./obligation-store";
import { runIdentityWork } from "./obligations";
import { ApiHttpError } from "../shared/http-errors";

export class ProtectedLinksUnavailableError extends Error {
  constructor() {
    super("Core's protected links are unavailable.");
    this.name = "ProtectedLinksUnavailableError";
  }
}

export type ProtectedSurface = "donor_account" | "staff" | "missionary";

export const LINK_KINDS = [
  "recovery",
  "registration",
  "invitation",
  "account_claim",
  "monthly_gift_proof",
  "address_change_current",
  "address_change_new",
  "sign_in",
] as const;

export type LinkKind = (typeof LINK_KINDS)[number];

export type LinkAnchor =
  | { readonly site: string }
  | { readonly membership: string }
  | { readonly invitation: string };

const CANONICAL_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const SURFACES: readonly ProtectedSurface[] = [
  "donor_account",
  "staff",
  "missionary",
];

const jsonObjectSchema = z.record(z.string(), z.json().optional());
const jsonObjectListSchema = z.array(jsonObjectSchema);

function isString(value: Json | undefined): value is string {
  return typeof value === "string";
}

function isNumber(value: Json | undefined): value is number {
  return typeof value === "number";
}

function isBoolean(value: Json | undefined): value is boolean {
  return typeof value === "boolean";
}

const bytea = (bytes: Buffer) => `\\x${bytes.toString("hex")}`;

const base64Bytes = (value: Json | undefined): Buffer | null =>
  isString(value) && value !== ""
    ? Buffer.from(value.replaceAll(/\s+/g, ""), "base64")
    : null;

const text = (value: Json | undefined): string | null =>
  isString(value) && value !== "" ? value : null;

function linksClient() {
  const { client } = getAdminClient();

  if (!client) {
    throw new ProtectedLinksUnavailableError();
  }

  return client;
}

async function callLinks<FnName extends RpcFunctionName>(
  name: FnName,
  args: RpcArgs<FnName>,
): Promise<Database["public"]["Functions"][FnName]["Returns"]> {
  const functions: RpcClient = linksClient();

  try {
    const { data, error } = await functions.rpc(name, rpcArgs(name, args));

    if (error) {
      throw new ProtectedLinksUnavailableError();
    }

    return data;
  } catch {
    throw new ProtectedLinksUnavailableError();
  }
}

async function answerOf<FnName extends RpcFunctionName>(
  name: FnName,
  args: RpcArgs<FnName>,
): Promise<JsonObject> {
  const data = await callLinks(name, args);
  const parsed = jsonObjectSchema.safeParse(data);

  if (!parsed.success) {
    throw new ProtectedLinksUnavailableError();
  }

  return parsed.data;
}

export async function readDonorAccountLabel(
  tenantId: string,
): Promise<string | null> {
  return text(
    await callLinks("donor_account_label", { p_tenant_id: tenantId }),
  );
}

export async function issueProtectedLink(link: {
  anchor: { readonly site: string } | { readonly membership: string };
  surface: ProtectedSurface;
  kind: LinkKind;
  recipientUserId: string | null;
  recipientEmail: MailAddress;
  selector: string;
  verifierDigest: Buffer;
  sealedCredential: Buffer;
  lifetimeSeconds: number;
}): Promise<{ host: string; expiresAt: string } | null> {
  const common = {
    p_surface: link.surface,
    p_kind: link.kind,
    p_recipient_user_id: link.recipientUserId,
    p_recipient_email: link.recipientEmail,
    p_selector: link.selector,
    p_verifier_digest: bytea(link.verifierDigest),
    p_sealed_credential: bytea(link.sealedCredential),
    p_lifetime_seconds: link.lifetimeSeconds,
  };

  const answer =
    "site" in link.anchor
      ? await answerOf("issue_site_protected_link", {
          p_site_id: link.anchor.site,
          ...common,
        })
      : await answerOf("issue_membership_protected_link", {
          p_membership_id: link.anchor.membership,
          ...common,
        });

  if (answer.issued !== true) {
    return null;
  }

  const host = text(answer.host);
  const expiresAt = text(answer.expires_at);

  if (!host || !expiresAt) {
    throw new ProtectedLinksUnavailableError();
  }

  return { host, expiresAt };
}

export async function issueRegistrationLink(link: {
  site: string;
  recipientUserId: string | null;
  recipientEmail: MailAddress;
  selector: string;
  verifierDigest: Buffer;
  sealedCredential: Buffer;
  lifetimeSeconds: number;
}): Promise<{ host: string; expiresAt: string } | null> {
  const answer = await answerOf("issue_registration_link", {
    p_site_id: link.site,
    p_recipient_user_id: link.recipientUserId,
    p_recipient_email: link.recipientEmail,
    p_selector: link.selector,
    p_verifier_digest: bytea(link.verifierDigest),
    p_sealed_credential: bytea(link.sealedCredential),
    p_lifetime_seconds: link.lifetimeSeconds,
  });

  if (answer.issued !== true) {
    return null;
  }

  const host = text(answer.host);
  const expiresAt = text(answer.expires_at);

  if (!host || !expiresAt) {
    throw new ProtectedLinksUnavailableError();
  }

  return { host, expiresAt };
}

export async function issueSignIn(link: {
  tenantId: string;
  senderId: string;
  email: string;
  selector: string;
  verifierDigest: Buffer;
  codeDigest: Buffer;
  lifetimeSeconds: number;
}): Promise<{ host: string; expiresAt: string } | null> {
  const answer = await answerOf("issue_sign_in", {
    p_expected_tenant_id: link.tenantId,
    p_sender_id: link.senderId,
    p_email: link.email,
    p_selector: link.selector,
    p_verifier_digest: bytea(link.verifierDigest),
    p_code_digest: bytea(link.codeDigest),
    p_lifetime_seconds: link.lifetimeSeconds,
  });

  if (answer.issued !== true) {
    return null;
  }

  const host = text(answer.host);
  const expiresAt = text(answer.expires_at);

  if (!host || !expiresAt) {
    throw new ProtectedLinksUnavailableError();
  }

  return { host, expiresAt };
}

export type SignInProof = {
  readonly kind: "link" | "code";
  readonly digest: Buffer;
};

export type SignInRedemption =
  | { status: "ready" | "redeemed"; email: string }
  | { status: "ended" }
  | { status: "refused" };

export async function redeemSignIn(link: {
  tenantId: string;
  selector: string;
  proof: SignInProof;
  landingDigest: Buffer | null;
}): Promise<SignInRedemption> {
  const { kind, digest } = link.proof;

  const answer = await answerOf("redeem_sign_in", {
    p_expected_tenant_id: link.tenantId,
    p_selector: link.selector,
    p_verifier_digest: kind === "link" ? bytea(digest) : null,
    p_code_digest: kind === "code" ? bytea(digest) : null,
    p_landing_digest: link.landingDigest ? bytea(link.landingDigest) : null,
  });

  if (answer.status === "ready" || answer.status === "redeemed") {
    const email = text(answer.email);

    if (
      !email ||
      (answer.status === "redeemed") !== (link.landingDigest !== null)
    ) {
      throw new ProtectedLinksUnavailableError();
    }

    return { status: answer.status, email };
  }

  return { status: answer.status === "ended" ? "ended" : "refused" };
}

export interface SignInLanding {
  tenantId: string;
  selector: string;
  landingDigest: Buffer;
}

export async function bindSignIn(
  landing: SignInLanding,
  userId: string,
): Promise<boolean> {
  return z.literal(true).safeParse(
    await callLinks("bind_sign_in", {
      p_expected_tenant_id: landing.tenantId,
      p_selector: landing.selector,
      p_landing_digest: bytea(landing.landingDigest),
      p_user_id: userId,
    }),
  ).success;
}

export async function releaseSignIn(landing: SignInLanding): Promise<boolean> {
  return z.literal(true).safeParse(
    await callLinks("release_sign_in", {
      p_expected_tenant_id: landing.tenantId,
      p_selector: landing.selector,
      p_landing_digest: bytea(landing.landingDigest),
    }),
  ).success;
}

export async function linkNamesGivingHistory(
  selector: string,
): Promise<boolean> {
  const named = z
    .boolean()
    .safeParse(
      await callLinks("link_names_giving_history", { p_selector: selector }),
    );

  if (!named.success) {
    throw new ProtectedLinksUnavailableError();
  }

  return named.data;
}

export async function readTenantName(tenantId: string): Promise<string | null> {
  const { data, error } = await linksClient()
    .from("tenants")
    .select("name")
    .eq("id", tenantId)
    .maybeSingle();

  if (error) {
    throw new ApiHttpError(500, error.message, undefined, error.code);
  }

  return data?.name.trim() || null;
}

const loginResetSchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("waiting"), email: z.string().min(1) }),
  z.strictObject({ state: z.literal("confirmed") }),
  z.strictObject({ state: z.literal("unknown") }),
]);

export async function resetUnconfirmedLogin(
  userId: string,
): Promise<z.infer<typeof loginResetSchema>> {
  const answer = loginResetSchema.safeParse(
    await callLinks("reset_unconfirmed_login", { p_user_id: userId }),
  );

  if (!answer.success) {
    throw new ProtectedLinksUnavailableError();
  }

  return answer.data;
}

export async function issueInvitationLink(link: {
  surface: ProtectedSurface;
  recipientUserId: string | null;
  recipientEmail: MailAddress;
  invitationSelector: string;
  selector: string;
  verifierDigest: Buffer;
  sealedCredential: Buffer;
  lifetimeSeconds: number;
}): Promise<{ host: string; expiresAt: string } | null> {
  const answer = await answerOf("issue_invitation_link", {
    p_surface: link.surface,
    p_recipient_user_id: link.recipientUserId,
    p_recipient_email: link.recipientEmail,
    p_invitation_selector: link.invitationSelector,
    p_selector: link.selector,
    p_verifier_digest: bytea(link.verifierDigest),
    p_sealed_credential: bytea(link.sealedCredential),
    p_lifetime_seconds: link.lifetimeSeconds,
  });

  if (answer.issued !== true) {
    return null;
  }

  const host = text(answer.host);
  const expiresAt = text(answer.expires_at);

  if (!host || !expiresAt) {
    throw new ProtectedLinksUnavailableError();
  }

  return { host, expiresAt };
}

export async function issueAccountClaimLink(link: {
  site: string;
  userId: string;
  selector: string;
  verifierDigest: Buffer;
  sealedCredential: Buffer;
  tokenSha256: Buffer;
}): Promise<{ host: string; expiresAt: string; email: string } | null> {
  const answer = await answerOf("issue_account_claim_link", {
    p_site_id: link.site,
    p_user_id: link.userId,
    p_selector: link.selector,
    p_verifier_digest: bytea(link.verifierDigest),
    p_sealed_credential: bytea(link.sealedCredential),
    p_token_sha256: bytea(link.tokenSha256),
  });

  if (answer.issued !== true) {
    return null;
  }

  const host = text(answer.host);
  const expiresAt = text(answer.expires_at);
  const email = text(answer.email);

  if (!host || !expiresAt || !email) {
    throw new ProtectedLinksUnavailableError();
  }

  return { host, expiresAt, email };
}

export async function issueAccountClaimAfterLink(
  link: LandingKey & { recipientUserId: string; tokenSha256: Buffer },
): Promise<boolean> {
  const answer = await answerOf("issue_account_claim_after_link", {
    p_selector: link.selector,
    p_landing_digest: bytea(link.landingDigest),
    p_name_generation: link.nameGeneration,
    p_recipient_user_id: link.recipientUserId,
    p_token_sha256: bytea(link.tokenSha256),
  });

  if (
    !isBoolean(answer.issued) ||
    (answer.retry !== undefined && answer.retry !== false)
  ) {
    throw new ProtectedLinksUnavailableError();
  }

  return answer.issued;
}

export async function issueRecurringProofLink(link: {
  tenantId: string;
  userId: string;
  groupId: string;
  selector: string;
  verifierDigest: Buffer;
  sealedCredential: Buffer;
  tokenSha256: Buffer;
}): Promise<{ host: string; expiresAt: string; email: string } | null> {
  const answer = await answerOf("issue_recurring_proof_link", {
    p_group_id: link.groupId,
    p_user_id: link.userId,
    p_selector: link.selector,
    p_verifier_digest: bytea(link.verifierDigest),
    p_sealed_credential: bytea(link.sealedCredential),
    p_token_sha256: bytea(link.tokenSha256),
    p_expected_tenant_id: link.tenantId,
  });

  if (answer.issued !== true) {
    return null;
  }

  const host = text(answer.host);
  const expiresAt = text(answer.expires_at);
  const email = text(answer.email);

  if (!host || !expiresAt || !email) {
    throw new ProtectedLinksUnavailableError();
  }

  return { host, expiresAt, email };
}

export async function endUnsentProtectedLink(
  selector: string,
  verifierDigest: Buffer,
): Promise<boolean> {
  const answer = await answerOf("end_unsent_protected_link", {
    p_selector: selector,
    p_verifier_digest: bytea(verifierDigest),
  });

  return answer.ended === true;
}

export type Redemption =
  | {
      status: "redeemed";
      kind: string;
      surface: string;
      sealed: Buffer;
      landingSeconds: number;
    }
  | { status: "resumed"; kind: string; surface: string; landingSeconds: number }
  | { status: "replayed" }
  | { status: "refused" };

export async function redeemProtectedLink(link: {
  selector: string;
  surface: ProtectedSurface;
  verifierDigest: Buffer;
  nameGeneration: number;
  existingLandingDigest: Buffer | null;
  newLandingDigest: Buffer;
}): Promise<Redemption> {
  const answer = await answerOf("redeem_protected_link", {
    p_selector: link.selector,
    p_surface: link.surface,
    p_verifier_digest: bytea(link.verifierDigest),
    p_name_generation: link.nameGeneration,
    p_existing_landing_digest: link.existingLandingDigest
      ? bytea(link.existingLandingDigest)
      : null,
    p_new_landing_digest: bytea(link.newLandingDigest),
  });

  const kind = text(answer.kind);
  const surface = text(answer.surface);

  const landingSeconds =
    isNumber(answer.landing_seconds) && answer.landing_seconds > 0
      ? answer.landing_seconds
      : null;

  if (answer.status === "redeemed") {
    const sealed = base64Bytes(answer.sealed_credential);

    if (!kind || !surface || !sealed || landingSeconds === null) {
      throw new ProtectedLinksUnavailableError();
    }

    return { status: "redeemed", kind, surface, sealed, landingSeconds };
  }

  if (answer.status === "resumed") {
    if (!kind || !surface || landingSeconds === null) {
      throw new ProtectedLinksUnavailableError();
    }

    return { status: "resumed", kind, surface, landingSeconds };
  }

  if (answer.status === "replayed") {
    return { status: "replayed" };
  }

  return { status: "refused" };
}

export type Press =
  | {
      status: "sealable";
      kind: string;
      surface: string;
      sealed: Buffer;
      recipientUserId: string | null;
    }
  | {
      status: "redeemed";
      kind: string;
      surface: string;
      landingSeconds: number;
    }
  | {
      status: "resumed";
      kind: string;
      surface: string;
      landingSeconds: number;
      recipientUserId: string | null;
    }
  | { status: "replayed" }
  | { status: "refused" };

export async function pressProtectedLink(link: {
  selector: string;
  surface: ProtectedSurface;
  verifierDigest: Buffer;
  nameGeneration: number;
  existingLandingDigest: Buffer | null;
  newLandingDigest: Buffer;
  landingSealed: Buffer | null;
}): Promise<Press> {
  const answer = await answerOf("press_protected_link", {
    p_selector: link.selector,
    p_surface: link.surface,
    p_verifier_digest: bytea(link.verifierDigest),
    p_name_generation: link.nameGeneration,
    p_existing_landing_digest: link.existingLandingDigest
      ? bytea(link.existingLandingDigest)
      : null,
    p_new_landing_digest: bytea(link.newLandingDigest),
    p_landing_sealed: link.landingSealed ? bytea(link.landingSealed) : null,
  });

  const kind = text(answer.kind);
  const surface = text(answer.surface);

  const landingSeconds =
    isNumber(answer.landing_seconds) && answer.landing_seconds > 0
      ? answer.landing_seconds
      : null;

  if (answer.status === "sealable") {
    const sealed = base64Bytes(answer.sealed_credential);

    if (!kind || !surface || !sealed) {
      throw new ProtectedLinksUnavailableError();
    }

    return {
      status: "sealable",
      kind,
      surface,
      sealed,
      recipientUserId: text(answer.recipient_user_id),
    };
  }

  if (answer.status === "redeemed" || answer.status === "resumed") {
    if (!kind || !surface || landingSeconds === null) {
      throw new ProtectedLinksUnavailableError();
    }

    return answer.status === "redeemed"
      ? { status: "redeemed", kind, surface, landingSeconds }
      : {
          status: "resumed",
          kind,
          surface,
          landingSeconds,
          recipientUserId: text(answer.recipient_user_id),
        };
  }

  if (answer.status === "replayed") {
    return { status: "replayed" };
  }

  return { status: "refused" };
}

export interface LandingKey {
  selector: string;
  surface: ProtectedSurface;
  landingDigest: Buffer;
  nameGeneration: number;
  resumingConfirmation?: boolean;
}

const landingArgs = (key: LandingKey) => ({
  p_selector: key.selector,
  p_surface: key.surface,
  p_landing_digest: bytea(key.landingDigest),
  p_name_generation: key.nameGeneration,
});

export async function sealProtectedLanding(
  key: LandingKey,
  sealedCredential: Buffer,
): Promise<boolean> {
  const answer = await answerOf("seal_protected_landing", {
    ...landingArgs(key),
    p_sealed_credential: bytea(sealedCredential),
  });

  return answer.status === "sealed";
}

export type LandingRead =
  | {
      status: "live";
      state: "redeemed" | "opened" | "landed";
      kind: string;
      surface: string;
    }
  | { status: "refused" };

export async function readProtectedLanding(
  key: LandingKey,
): Promise<LandingRead> {
  const answer = await answerOf("read_protected_landing", landingArgs(key));
  const kind = text(answer.kind);
  const surface = text(answer.surface);

  if (
    answer.status === "live" &&
    (answer.state === "redeemed" ||
      answer.state === "opened" ||
      answer.state === "landed") &&
    kind &&
    surface
  ) {
    return { status: "live", state: answer.state, kind, surface };
  }

  return { status: "refused" };
}

export async function beginLoginConfirmation(
  key: LandingKey,
  recipientUserId: string,
  leaseToken: string,
): Promise<boolean> {
  const prepared = await callLinks("begin_login_confirmation", {
    ...landingArgs(key),
    p_recipient_user_id: recipientUserId,
    p_lease_token: leaseToken,
  });

  return z.literal(true).safeParse(prepared).success;
}

export async function openLoginConfirmation(key: LandingKey) {
  const answer = await answerOf("open_login_confirmation", landingArgs(key));

  if (answer.status === "refused") {
    return null;
  }

  const { kind, surface } = answer;

  if (
    (kind !== "registration" && kind !== "invitation") ||
    surface !== key.surface
  ) {
    throw new ProtectedLinksUnavailableError();
  }

  if (answer.status === "busy") {
    return { status: "busy" as const, kind, surface };
  }

  const recipientUserId = text(answer.recipient_user_id);
  const sealed = base64Bytes(answer.sealed_credential);

  if (answer.status !== "retry" || !recipientUserId || !sealed) {
    throw new ProtectedLinksUnavailableError();
  }

  return { status: "retry" as const, recipientUserId, sealed, kind, surface };
}

export type LandingOpening =
  | { status: "busy" }
  | { status: "retry"; recipientUserId: string; sealed: Buffer }
  | {
      status: "sealed";
      recipientUserId: string;
      sealed: Buffer;
      awaitsConfirmation: boolean;
    }
  | { status: "session"; recipientUserId: string; sealed: Buffer }
  | { status: "open"; recipientUserId: string }
  | { status: "refused" };

export async function openProtectedLanding(
  key: LandingKey,
  kind: string,
  press?: "fresh" | "resumed",
): Promise<LandingOpening> {
  if (key.resumingConfirmation) {
    const retry = await openLoginConfirmation(key);

    if (retry) {
      return retry.kind === kind ? retry : { status: "refused" };
    }
  }

  const read = () =>
    answerOf("open_protected_landing", {
      ...landingArgs(key),
      p_kind: kind,
    });

  let answer = await read();

  const confirmationMayHaveFinished =
    (kind === "registration" && answer.status === "refused") ||
    (kind === "invitation" &&
      press !== "fresh" &&
      answer.status === "sealed" &&
      answer.awaits_confirmation === false);

  if (!key.resumingConfirmation && confirmationMayHaveFinished) {
    const retry = await openLoginConfirmation(key);

    if (retry) {
      return retry.kind === kind ? retry : { status: "refused" };
    }

    const current = await read();

    if (current.status !== "sealed") {
      answer = current;
    }
  }

  const recipientUserId = text(answer.recipient_user_id);

  if (key.resumingConfirmation && answer.status === "sealed") {
    return { status: "refused" };
  }

  if (answer.status === "sealed" || answer.status === "session") {
    const sealed = base64Bytes(answer.sealed_credential);

    if (!recipientUserId || !sealed) {
      throw new ProtectedLinksUnavailableError();
    }

    return answer.status === "sealed"
      ? {
          status: "sealed",
          recipientUserId,
          sealed,
          awaitsConfirmation: answer.awaits_confirmation === true,
        }
      : { status: "session", recipientUserId, sealed };
  }

  if (answer.status === "open") {
    if (!recipientUserId) {
      throw new ProtectedLinksUnavailableError();
    }

    return { status: "open", recipientUserId };
  }

  return { status: "refused" };
}

export async function confirmProtectedLanding(
  key: LandingKey,
  kind: string,
  recipientUserId: string,
): Promise<boolean> {
  const answer = await answerOf("confirm_protected_landing", {
    ...landingArgs(key),
    p_kind: kind,
    p_recipient_user_id: recipientUserId,
  });

  return answer.status === "opened";
}

export async function stashProtectedLandingSession(
  key: LandingKey,
  kind: string,
  recipientUserId: string,
  sealedSession: Buffer,
): Promise<boolean> {
  const answer = await answerOf("stash_protected_landing_session", {
    ...landingArgs(key),
    p_kind: kind,
    p_recipient_user_id: recipientUserId,
    p_sealed_session: bytea(sealedSession),
  });

  return answer.status === "stashed";
}

export async function consumeProtectedLanding(
  key: LandingKey,
  kind: string,
  recipientUserId: string,
): Promise<boolean> {
  const answer = await answerOf("consume_protected_landing", {
    ...landingArgs(key),
    p_kind: kind,
    p_recipient_user_id: recipientUserId,
  });

  return answer.status === "landed";
}

export interface AddressChangeLink {
  selector: string;
  verifierDigest: Buffer;
  sealed: Buffer;
}

export async function issueAddressChange(request: {
  membershipId: string;
  surface: ProtectedSurface;
  userId: string;
  currentEmail: string;
  newEmail: string;
  current: AddressChangeLink;
  fresh: AddressChangeLink;
  lifetimeSeconds: number;
  deliverNew: boolean;
  expectedEpoch: number;
}): Promise<{ host: string; expiresAt: string; deliverNew: boolean } | null> {
  const answer = await answerOf("issue_address_change", {
    p_membership_id: request.membershipId,
    p_surface: request.surface,
    p_user_id: request.userId,
    p_current_email: request.currentEmail,
    p_new_email: request.newEmail,
    p_current_selector: request.current.selector,
    p_current_verifier_digest: bytea(request.current.verifierDigest),
    p_current_sealed: bytea(request.current.sealed),
    p_new_selector: request.fresh.selector,
    p_new_verifier_digest: bytea(request.fresh.verifierDigest),
    p_new_sealed: bytea(request.fresh.sealed),
    p_lifetime_seconds: request.lifetimeSeconds,
    p_deliver_new: request.deliverNew,
    p_expected_epoch: request.expectedEpoch,
  });

  if (answer.issued !== true) {
    return null;
  }

  const host = text(answer.host);
  const expiresAt = text(answer.expires_at);

  if (!host || !expiresAt || !isBoolean(answer.deliver_new)) {
    throw new ProtectedLinksUnavailableError();
  }

  return { host, expiresAt, deliverNew: answer.deliver_new };
}

export type AddressChangeKind = "address_change_current" | "address_change_new";

export type AddressChangeRecord =
  | { status: "ready"; requestId: string; newEmail: string; oldEmail: string }
  | { status: "waiting" }
  | { status: "declined" }
  | { status: "refused" };

export async function recordAddressChange(
  key: LandingKey,
  kind: AddressChangeKind,
  recipientUserId: string,
): Promise<AddressChangeRecord> {
  const answer = await answerOf("record_address_change", {
    ...landingArgs(key),
    p_kind: kind,
    p_recipient_user_id: recipientUserId,
  });

  if (answer.status === "ready") {
    const requestId = text(answer.request_id);
    const newEmail = text(answer.new_email);
    const oldEmail = text(answer.old_email);

    if (!requestId || !newEmail || !oldEmail) {
      throw new ProtectedLinksUnavailableError();
    }

    return { status: "ready", requestId, newEmail, oldEmail };
  }

  if (answer.status === "waiting" || answer.status === "declined") {
    return { status: answer.status };
  }

  return { status: "refused" };
}

export async function finishAddressChange(
  key: LandingKey,
  kind: AddressChangeKind,
  recipientUserId: string,
  requestId: string,
  applied: boolean,
): Promise<"applied" | "declined" | "refused"> {
  const answer = await answerOf("finish_address_change", {
    ...landingArgs(key),
    p_kind: kind,
    p_recipient_user_id: recipientUserId,
    p_request_id: requestId,
    p_applied: applied,
  });

  return answer.status === "applied" || answer.status === "declined"
    ? answer.status
    : "refused";
}

export async function admitLinkRecipient(
  anchor: LinkAnchor,
  surface: ProtectedSurface,
  kind: string,
  email: string,
): Promise<boolean> {
  if ("invitation" in anchor) {
    return z.literal(true).safeParse(
      await callLinks("admit_invitation_link_recipient", {
        p_invitation_selector: anchor.invitation,
        p_surface: surface,
        p_email: email,
      }),
    ).success;
  }

  if ("site" in anchor) {
    return z.literal(true).safeParse(
      await callLinks("admit_site_link_recipient", {
        p_site_id: anchor.site,
        p_surface: surface,
        p_kind: kind,
        p_email: email,
      }),
    ).success;
  }

  return z.literal(true).safeParse(
    await callLinks("admit_membership_link_recipient", {
      p_membership_id: anchor.membership,
      p_surface: surface,
      p_kind: kind,
      p_email: email,
    }),
  ).success;
}

function oneRow(data: readonly JsonObject[]): JsonObject | null {
  const parsed = jsonObjectListSchema.safeParse(data);

  if (!parsed.success) {
    throw new ProtectedLinksUnavailableError();
  }

  if (parsed.data.length === 0) {
    return null;
  }

  const [row] = parsed.data;

  if (parsed.data.length !== 1 || !row) {
    throw new ProtectedLinksUnavailableError();
  }

  return row;
}

const canonicalId = (value: Json | undefined): string | null =>
  isString(value) && CANONICAL_ID.test(value) ? value : null;

const loginAddress = (value: Json | undefined): ProviderAddress | null =>
  providerAddressOf({ email: text(value) ?? "" });

export async function readLoginAddress(
  tenantId: string,
  mailbox: MailAddress,
): Promise<ProviderAddress> {
  const address = loginAddress(
    await callLinks("login_address_at", {
      p_tenant_id: tenantId,
      p_mailbox: mailbox,
    }),
  );

  if (!address) {
    throw new ProtectedLinksUnavailableError();
  }

  return address;
}

export type LoginAnchor =
  | { readonly kind: "site"; readonly siteId: string }
  | { readonly kind: "sign_in_link"; readonly selector: string };

export async function reserveDonorLogin(
  anchor: LoginAnchor,
  mailbox: MailAddress,
): Promise<ProviderAddress | null> {
  const row = oneRow(
    await callLinks("reserve_donor_login", {
      p_mailbox: mailbox,
      p_site_id: anchor.kind === "site" ? anchor.siteId : null,
      p_link_selector: anchor.kind === "sign_in_link" ? anchor.selector : null,
    }),
  );

  if (!row) {
    return null;
  }

  const address = loginAddress(row.login_address);

  if (!address) {
    throw new ProtectedLinksUnavailableError();
  }

  return address;
}

export async function readSoleRecoveryAssignment(
  email: string,
): Promise<{ membershipId: string; tenantId: string } | null> {
  const row = oneRow(
    await callLinks("sole_recovery_membership", { p_email: email }),
  );

  if (!row) {
    return null;
  }

  if (row.membership_id === null && row.tenant_id === null) {
    return null;
  }

  const membershipId = canonicalId(row.membership_id);
  const tenantId = canonicalId(row.tenant_id);

  if (!membershipId || !tenantId) {
    throw new ProtectedLinksUnavailableError();
  }

  return { membershipId, tenantId };
}

export async function readOrganizationAccount(
  tenantId: string,
  email: string,
): Promise<string | null> {
  return canonicalId(
    await callLinks("organization_account_membership", {
      p_tenant_id: tenantId,
      p_email: email,
    }),
  );
}

export async function readOrganizationAccountSite(
  tenantId: string,
): Promise<string | null> {
  return canonicalId(
    await callLinks("organization_account_site", { p_tenant_id: tenantId }),
  );
}

const donorAccountPlaces = z.array(
  z
    .object({
      tenant_id: z.guid(),
      membership_id: z.guid(),
      user_id: z.guid(),
      email: z.string().min(1),
      host: z.string().min(1),
    })
    .transform((row) => ({
      tenantId: row.tenant_id,
      membershipId: row.membership_id,
      userId: row.user_id,
      email: row.email,
      host: row.host,
    })),
);

export type DonorAccountPlace = z.infer<typeof donorAccountPlaces>[number];

export async function readDonorAccountAddresses(
  email: string,
): Promise<DonorAccountPlace[]> {
  const parsed = donorAccountPlaces.safeParse(
    await callLinks("donor_account_addresses", { p_email: email }),
  );

  if (!parsed.success) {
    throw new ProtectedLinksUnavailableError();
  }

  return parsed.data;
}

export async function readProtectedLinkOrigin(selector: string): Promise<{
  tenantId: string;
  host: string;
  surface: ProtectedSurface;
} | null> {
  const row = oneRow(
    await callLinks("protected_link_origin", { p_selector: selector }),
  );

  if (!row) {
    return null;
  }

  const tenantId = canonicalId(row.tenant_id);
  const host = text(row.host);
  const surface = SURFACES.find((candidate) => candidate === row.surface);

  if (!tenantId || !host || !surface) {
    throw new ProtectedLinksUnavailableError();
  }

  return { tenantId, host, surface };
}

const LEASE_TOKEN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function takeLinkIssuanceLease(
  account: string,
): Promise<string | null> {
  const token = await callLinks("take_link_issuance_lease", {
    p_account: account,
  });

  const parsed = z.string().nullable().safeParse(token);

  if (!parsed.success) {
    throw new ProtectedLinksUnavailableError();
  }

  if (parsed.data === null) {
    return null;
  }

  if (!LEASE_TOKEN.test(parsed.data)) {
    throw new ProtectedLinksUnavailableError();
  }

  return parsed.data;
}

const loginLeaseSchema = z.strictObject({
  account: z.string().min(1),
  token: z.string().regex(LEASE_TOKEN),
  passwordChosen: z.boolean().nullable(),
});

export async function reserveLoginFinish(
  userId: string,
): Promise<z.infer<typeof loginLeaseSchema> | null> {
  const lease = loginLeaseSchema
    .nullable()
    .safeParse(await callLinks("reserve_login_finish", { p_user_id: userId }));

  if (!lease.success) {
    throw new ProtectedLinksUnavailableError();
  }

  return lease.data;
}

export async function extendLinkIssuanceLease(
  account: string,
  token: string,
  seconds: number,
): Promise<boolean> {
  return z.literal(true).safeParse(
    await callLinks("extend_link_issuance_lease", {
      p_account: account,
      p_token: token,
      p_seconds: seconds,
    }),
  ).success;
}

export async function releaseLinkIssuanceLease(
  account: string,
  token: string,
): Promise<void> {
  await callLinks("release_link_issuance_lease", {
    p_account: account,
    p_token: token,
  });
}

export async function readLoginLinkEpoch(userId: string): Promise<number> {
  const epoch = await callLinks("login_link_epoch", { p_user_id: userId });
  const parsed = z.number().int().nonnegative().safeParse(epoch);

  if (!parsed.success || !Number.isSafeInteger(parsed.data)) {
    throw new ProtectedLinksUnavailableError();
  }

  return parsed.data;
}

export async function advanceLoginLinkEpoch(userId: string): Promise<void> {
  await callLinks("advance_login_link_epoch", { p_user_id: userId });
}

export async function loginRecoveryUnused(
  userId: string,
  startedAt: Date,
): Promise<boolean> {
  return z.literal(true).safeParse(
    await callLinks("login_recovery_unused", {
      p_user_id: userId,
      p_started_at: startedAt.toISOString(),
    }),
  ).success;
}

export async function takeLinkIssuance(
  account: string,
  address: string,
): Promise<boolean> {
  return z.literal(true).safeParse(
    await callLinks("take_link_issuance", {
      p_account: account,
      p_address: address,
    }),
  ).success;
}

export async function takeSignInMail(
  account: string,
  address: string,
): Promise<boolean> {
  return z.literal(true).safeParse(
    await callLinks("take_sign_in_mail", {
      p_account: account,
      p_address: address,
    }),
  ).success;
}

export interface ClosureOwner {
  userId: string;
  sessionId: string;
}

const closureOwnerArgs = ({ userId, sessionId }: ClosureOwner) => ({
  p_user_id: userId,
  p_session_id: sessionId,
});

const closureCodeSchema = z.discriminatedUnion("issued", [
  z.object({ issued: z.literal(true), mailbox: z.string().min(1) }),
  z.object({
    issued: z.literal(false),
    reason: z.enum(["closed", "no_session", "too_many"]),
  }),
]);

export async function issueClosureCode(
  owner: ClosureOwner,
  codeDigest: Buffer,
): Promise<z.infer<typeof closureCodeSchema>> {
  const answer = closureCodeSchema.safeParse(
    await callLinks("issue_closure_code", {
      ...closureOwnerArgs(owner),
      p_code_digest: bytea(codeDigest),
    }),
  );

  if (!answer.success) {
    throw new ProtectedLinksUnavailableError();
  }

  return answer.data;
}

export async function proveClosureCode(
  owner: ClosureOwner,
  codeDigest: Buffer,
): Promise<boolean> {
  const proved = z.boolean().safeParse(
    await callLinks("prove_closure_code", {
      ...closureOwnerArgs(owner),
      p_code_digest: bytea(codeDigest),
    }),
  );

  if (!proved.success) {
    throw new ProtectedLinksUnavailableError();
  }

  return proved.data;
}

const closedAccountSchema = z.object({
  outcome: z.enum(["closed", "already_closed"]),
  gifts_stopping: z.int().nonnegative(),
  gifts_to_stop: z.int().nonnegative(),
  login_obligation_id: z.guid(),
});

export type CloseOutcome =
  | { state: "closed"; stopsMonthlyGifts: boolean; obligationId: string }
  | {
      state:
        | "last_administrator"
        | "operator"
        | "proof_required"
        | "signed_out"
        | "not_closed"
        | "uncertain";
    };

const CLOSE_TRIES = 3;
const LOST_TO_ANOTHER = new Set(["40001", "40P01", "55P03"]);
const SQLSTATE = /^[0-9A-Z]{5}$/;

const CLOSE_REFUSALS = new Map<
  string,
  Exclude<CloseOutcome["state"], "closed">
>([
  ["last_administrator", "last_administrator"],
  ["FRESH_PROOF_REQUIRED", "proof_required"],
  ["SESSION_EXPIRED", "signed_out"],
  ["platform_operator_cannot_close", "operator"],
]);

export async function closeOwnAccount(
  owner: ClosureOwner,
  tries = CLOSE_TRIES,
): Promise<CloseOutcome> {
  const { data, error } = await linksClient().rpc(
    "close_account",
    closureOwnerArgs(owner),
  );

  if (error) {
    if (LOST_TO_ANOTHER.has(error.code) && tries > 1) {
      return await closeOwnAccount(owner, tries - 1);
    }

    const refusal =
      CLOSE_REFUSALS.get(error.hint) ?? CLOSE_REFUSALS.get(error.message);

    return {
      state:
        refusal ?? (SQLSTATE.test(error.code) ? "not_closed" : "uncertain"),
    };
  }

  const closed = closedAccountSchema.safeParse(data);

  return closed.success
    ? {
        state: "closed",
        stopsMonthlyGifts:
          closed.data.gifts_stopping + closed.data.gifts_to_stop > 0,
        obligationId: closed.data.login_obligation_id,
      }
    : { state: "uncertain" };
}

export async function finishAccountClosure(
  obligationId: string,
): Promise<void> {
  await runIdentityWork(
    identityService(linksClient(), z.guid().parse(obligationId)),
  );
}
