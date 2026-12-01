import {
  carriesScopeOrFrontHeader,
  isOperationsAddress,
  operationsNamesFromEnv,
} from "@asym/auth/operator-area";
import {
  OPERATOR_MFA_MESSAGES,
  operatorMfaFailure,
  readFactorState,
  removeFactor,
  startEnrolment,
  judgeCode,
  type OperatorMfaClient,
  type OperatorMfaFailure,
} from "@asym/auth/operator-mfa";
import { createClient } from "@asym/database/supabase/server";

import { visitorForwardingFetch } from "../auth/auth-links";
import {
  noStoreJson,
  signInClientAddress,
  visitorAddress,
} from "../auth/sign-in-answers";
import {
  releaseLinkIssuanceLease,
  takeLinkIssuanceLease,
} from "../identity/protected-links";
import {
  releaseSignInAttempt,
  takeSignInAttempt,
  type SignInReservation,
} from "../identity/sign-in-limits";

const FACTOR_ID = /^[0-9a-z-]{1,64}$/i;
const CODE = /^\d{6}$/;
const TOTP_BUCKET = "operator-totp:";

export interface OperatorSession {
  client: OperatorMfaClient;
  user: { id: string; email?: string | null };
}

export async function operatorSession(
  request: Request,
): Promise<OperatorSession | Response> {
  if (
    carriesScopeOrFrontHeader(request.headers) ||
    !isOperationsAddress(request.headers, operationsNamesFromEnv(process.env))
  ) {
    return noStoreJson({ error: "Not found" }, 404);
  }
  try {
    const supabase = await createClient(null, {
      fetch: visitorForwardingFetch(visitorAddress(request)),
    });
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return noStoreJson({ error: "Unauthorized" }, 401);
    const { data, error } = await supabase.rpc("caller_is_platform_operator");
    if (error || typeof data !== "boolean") {
      console.error("[operator] the operator list read failed.");
      return noStoreJson({ error: "Unavailable" }, 503);
    }
    if (!data) return noStoreJson({ error: "Not found" }, 404);
    return { client: supabase as unknown as OperatorMfaClient, user };
  } catch {
    console.error("[operator] the operator's session read failed.");
    return noStoreJson({ error: "Unavailable" }, 503);
  }
}

async function readFactorBody(
  request: Request,
): Promise<{ factorId: string; code?: unknown } | null> {
  try {
    const body = (await request.json()) as {
      factorId?: unknown;
      code?: unknown;
    } | null;
    const factorId = body?.factorId;
    if (typeof factorId !== "string" || !FACTOR_ID.test(factorId)) return null;
    return { factorId, code: body?.code };
  } catch {
    return null;
  }
}

async function giveBack(
  reservation: SignInReservation,
  outcome: { cleared: boolean },
): Promise<void> {
  try {
    await releaseSignInAttempt(reservation, outcome);
  } catch {
    console.error("[operator] mfa_release_failed");
  }
}

interface FactorList {
  factors: { id: string; verified: boolean }[];
  level: string | null;
}

async function readFactors(
  client: OperatorMfaClient,
): Promise<FactorList | null> {
  try {
    const listed = await client.auth.mfa.listFactors();
    if (listed.error || !listed.data) return null;
    const level = await client.auth.mfa.getAuthenticatorAssuranceLevel();
    if (level.error || !level.data) return null;
    return {
      factors: listed.data.all
        .filter((factor) => factor.factor_type === "totp")
        .map((factor) => ({
          id: factor.id,
          verified: factor.status === "verified",
        })),
      level: level.data.currentLevel,
    };
  } catch {
    return null;
  }
}

const verifiedCount = (list: FactorList) =>
  list.factors.filter((factor) => factor.verified).length;

const needsHigherLevel = (list: FactorList) =>
  verifiedCount(list) > 0 && list.level !== "aal2";

function refusal(status: number, message: string): Response {
  const body: OperatorMfaFailure = {
    ok: false,
    message,
    reread: true,
    mismatch: false,
  };
  return noStoreJson(body, status);
}

const higherLevelRequired = () =>
  noStoreJson(operatorMfaFailure({ code: "insufficient_aal" }), 403);
const unknownFactor = () => refusal(404, OPERATOR_MFA_MESSAGES.generic);
const keepOneFactor = () => refusal(409, OPERATOR_MFA_MESSAGES.generic);
const factorsUnavailable = () => noStoreJson(operatorMfaFailure(null), 503);

async function removeVerifiedFactor(
  operator: OperatorSession,
  factorId: string,
): Promise<Response> {
  const account = operator.user.email;
  if (!account) return factorsUnavailable();
  let lease: string | null;
  try {
    lease = await takeLinkIssuanceLease(account);
  } catch {
    console.error("[operator] mfa_lease_unavailable");
    return factorsUnavailable();
  }
  if (!lease) return keepOneFactor();
  try {
    const current = await readFactors(operator.client);
    if (!current) return factorsUnavailable();
    if (!current.factors.some((one) => one.id === factorId && one.verified))
      return unknownFactor();
    if (needsHigherLevel(current)) return higherLevelRequired();
    if (verifiedCount(current) < 2) return keepOneFactor();
    return noStoreJson(await removeFactor(factorId, operator.client));
  } finally {
    await releaseLinkIssuanceLease(account, lease).catch(() => {
      console.error("[operator] mfa_lease_release_failed");
    });
  }
}

export async function GET(request: Request) {
  const operator = await operatorSession(request);
  if (operator instanceof Response) return operator;
  return noStoreJson(await readFactorState(operator.client));
}

export async function enrolPOST(request: Request) {
  const operator = await operatorSession(request);
  if (operator instanceof Response) return operator;
  const current = await readFactors(operator.client);
  if (!current) return factorsUnavailable();
  if (needsHigherLevel(current)) return higherLevelRequired();
  return noStoreJson(await startEnrolment(operator.client));
}

export async function verifyPOST(request: Request) {
  const operator = await operatorSession(request);
  if (operator instanceof Response) return operator;
  const body = await readFactorBody(request);
  if (!body || typeof body.code !== "string" || !CODE.test(body.code))
    return noStoreJson(operatorMfaFailure(null), 400);
  const address = signInClientAddress(request);
  if (!address) return noStoreJson(operatorMfaFailure(null), 503);

  let reservation: SignInReservation | null;
  try {
    reservation = await takeSignInAttempt({
      account: `${TOTP_BUCKET}${operator.user.id}`,
      address: `${TOTP_BUCKET}${address}`,
    });
  } catch {
    console.error("[operator] Core's sign-in limits are unavailable.");
    return noStoreJson(operatorMfaFailure(null), 503);
  }
  if (!reservation)
    return noStoreJson(operatorMfaFailure({ status: 429 }), 429);

  const { outcome, judged } = await judgeCode(
    body.factorId,
    body.code,
    operator.client,
  );
  if (outcome.ok) {
    await giveBack(reservation, { cleared: true });
    return noStoreJson(outcome);
  }
  if (!judged) await giveBack(reservation, { cleared: false });
  return noStoreJson(outcome);
}

export async function removePOST(request: Request) {
  const operator = await operatorSession(request);
  if (operator instanceof Response) return operator;
  const body = await readFactorBody(request);
  if (!body) return noStoreJson(operatorMfaFailure(null), 400);
  const current = await readFactors(operator.client);
  if (!current) return factorsUnavailable();
  const target = current.factors.find((one) => one.id === body.factorId);
  if (!target) return unknownFactor();
  if (needsHigherLevel(current)) return higherLevelRequired();
  if (target.verified) return removeVerifiedFactor(operator, body.factorId);
  return noStoreJson(await removeFactor(body.factorId, operator.client));
}
