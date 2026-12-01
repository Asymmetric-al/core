import {
  operatorMfaFailure,
  readFactorState,
  removeFactor,
  startEnrolment,
  verifyCode,
  type OperatorMfaClient,
} from "@asym/auth/operator-mfa";
import { createClient } from "@asym/database/supabase/server";

import { visitorForwardingFetch } from "../auth/auth-links";
import {
  noStoreJson,
  signInAccountKey,
  signInClientAddress,
  visitorAddress,
} from "../auth/sign-in-answers";
import {
  releaseSignInAttempt,
  takeSignInAttempt,
  type SignInReservation,
} from "../identity/sign-in-limits";

const FACTOR_ID = /^[0-9a-z-]{1,64}$/i;
const CODE = /^\d{6}$/;

export interface OperatorSession {
  client: OperatorMfaClient;
  user: { id: string; email?: string | null };
}

export async function operatorSession(
  request: Request,
): Promise<OperatorSession | Response> {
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

export async function GET(request: Request) {
  const operator = await operatorSession(request);
  if (operator instanceof Response) return operator;
  return noStoreJson(await readFactorState(operator.client));
}

export async function enrolPOST(request: Request) {
  const operator = await operatorSession(request);
  if (operator instanceof Response) return operator;
  return noStoreJson(await startEnrolment(operator.client));
}

export async function verifyPOST(request: Request) {
  const body = await readFactorBody(request);
  if (!body || typeof body.code !== "string" || !CODE.test(body.code))
    return noStoreJson(operatorMfaFailure(null), 400);
  const address = signInClientAddress(request);
  if (!address) return noStoreJson(operatorMfaFailure(null), 503);
  const operator = await operatorSession(request);
  if (operator instanceof Response) return operator;

  let reservation: SignInReservation | null;
  try {
    reservation = await takeSignInAttempt({
      account: signInAccountKey(operator.user.email ?? operator.user.id),
      address,
    });
  } catch {
    console.error("[operator] Core's sign-in limits are unavailable.");
    return noStoreJson(operatorMfaFailure(null), 503);
  }
  if (!reservation)
    return noStoreJson(operatorMfaFailure({ status: 429 }), 429);

  const result = await verifyCode(body.factorId, body.code, operator.client);
  if (result.ok) {
    await giveBack(reservation, { cleared: true });
    return noStoreJson(result);
  }
  if (
    !result.mismatch &&
    !result.reread &&
    result.message === operatorMfaFailure(null).message
  )
    await giveBack(reservation, { cleared: false });
  return noStoreJson(result);
}

export async function removePOST(request: Request) {
  const body = await readFactorBody(request);
  if (!body) return noStoreJson(operatorMfaFailure(null), 400);
  const operator = await operatorSession(request);
  if (operator instanceof Response) return operator;
  return noStoreJson(await removeFactor(body.factorId, operator.client));
}
