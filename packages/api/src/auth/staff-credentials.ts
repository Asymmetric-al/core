import { getAuthContext, requestScopeOf } from "@asym/auth/context";
import { admitApiMutation } from "@asym/auth/mutation-admission";
import { enrolFactor, judgeCode, removeFactor } from "@asym/auth/operator-mfa";
import { isCoreSessionHost, readStaffSession } from "@asym/auth/staff-session";
import { sessionCookiePolicyForRequest } from "@asym/database/session-cookie";
import { createClient } from "@asym/database/supabase/server";

import { visitorForwardingFetch } from "./auth-links";
import { checkCurrentPassword } from "./password";
import {
  noStoreJson,
  signInClientAddress,
  SIGN_IN_PASSWORD_MAX_LENGTH,
  visitorAddress,
} from "./sign-in-answers";
import {
  operatorCodesLeft,
  recordRefusedCode,
} from "../identity/operator-code-ledger";
import {
  takeLinkIssuanceLease,
  releaseLinkIssuanceLease,
} from "../identity/protected-links";
import { recordStaffProof } from "../identity/record-staff-proof";
import {
  takeSignInAttempt,
  releaseSignInAttempt,
} from "../identity/sign-in-limits";

import type { NextRequest } from "next/server";

const unavailable = () =>
  noStoreJson({ error: "Identity verification is unavailable." }, 503);
const proofRequired = () =>
  noStoreJson(
    {
      code: "FRESH_PROOF_REQUIRED",
      error: "Confirm your identity to continue.",
    },
    403,
  );
const badRequest = () => noStoreJson({ error: "Invalid request." }, 400);
const busy = () =>
  noStoreJson(
    { error: "Another authenticator change is in progress. Try again." },
    409,
  );

async function subject(request: NextRequest) {
  if (!isCoreSessionHost(request.headers.get("host") ?? request.nextUrl.host))
    return noStoreJson({ error: "Not found." }, 404);
  const refused = await admitApiMutation(
    request,
    "/api/admin/staff-session",
    "staff",
  );
  if (refused) return refused;
  if (request.headers.has("authorization"))
    return noStoreJson({ error: "A browser session is required." }, 401);
  const auth = await getAuthContext(request, { roleClass: "staff" });
  if (!auth.isAuthenticated || !auth.userId || !auth.email)
    return noStoreJson({ error: "Sign in again." }, 401);
  if (
    !auth.tenantId ||
    auth.assignment?.membershipRole !== "staff" ||
    !requestScopeOf(auth)
  )
    return noStoreJson({ error: "Staff access required." }, 403);
  const send = visitorForwardingFetch(visitorAddress(request)) ?? fetch;
  const deadline = AbortSignal.timeout(30_000);
  const client = await createClient(
    requestScopeOf(auth),
    {
      fetch: (input, init) =>
        send(input, {
          ...init,
          signal: init?.signal
            ? AbortSignal.any([deadline, init.signal])
            : deadline,
        }),
    },
    sessionCookiePolicyForRequest(request),
  );
  const state = await readStaffSession(client, auth.tenantId);
  if (state.state === "unavailable") return unavailable();
  if (state.state === "expired")
    return noStoreJson({ error: "Sign in again." }, 401);
  if (state.state !== "active" || state.userId !== auth.userId)
    return noStoreJson({ error: "Staff access required." }, 403);
  return { client, state, tenantId: auth.tenantId, email: auth.email };
}

type Subject = Exclude<Awaited<ReturnType<typeof subject>>, Response>;
type Operation = "list" | "password" | "enrol" | "verify" | "remove";

async function record(person: Subject, method: "password" | "totp") {
  return (await recordStaffProof(
    person.state.userId,
    person.state.sessionId,
    person.tenantId,
    method,
  ))
    ? noStoreJson({ ok: true })
    : proofRequired();
}

async function withFactors(person: Subject) {
  const { data, error } = await person.client.auth.mfa.listFactors();
  if (error || !data) throw new Error("Authenticator list unavailable");
  return data.all
    .filter((factor) => factor.factor_type === "totp")
    .map((factor) => ({
      id: factor.id,
      verified: factor.status === "verified",
    }));
}

async function factorWork(
  person: Subject,
  request: NextRequest,
  operation: "enrol" | "verify" | "remove",
  body: Record<string, unknown>,
) {
  const { client } = person;
  const factorId = typeof body.factorId === "string" ? body.factorId : "";
  if (operation !== "enrol" && !/^[a-z0-9-]{1,64}$/i.test(factorId))
    return badRequest();
  if (
    operation === "verify" &&
    (typeof body.code !== "string" || !/^\d{6}$/.test(body.code))
  )
    return badRequest();
  if (operation !== "verify" && !person.state.proof) return proofRequired();
  const lease = await takeLinkIssuanceLease(person.email);
  if (!lease) return busy();
  try {
    const current = await readStaffSession(client, person.tenantId);
    if (current.state === "unavailable") return unavailable();
    if (
      current.state !== "active" ||
      current.sessionId !== person.state.sessionId
    )
      return proofRequired();
    const factors = await withFactors(person);
    const selected = factors.find((f) => f.id === factorId);
    if (operation !== "enrol" && !selected)
      return noStoreJson({ error: "Authenticator not found." }, 404);
    const changesFactor = operation !== "verify" || !selected?.verified;
    if (
      changesFactor &&
      (!current.proof ||
        (factors.some((f) => f.verified) && current.proof !== "totp"))
    )
      return proofRequired();
    const operator = await client.rpc("caller_is_platform_operator");
    if (operator.error || typeof operator.data !== "boolean")
      return unavailable();
    if (changesFactor && operator.data)
      return noStoreJson(
        { error: "Manage operator authenticators in the operator area." },
        403,
      );

    if (operation === "enrol") {
      for (const pending of factors.filter((f) => !f.verified)) {
        if ((await client.auth.mfa.unenroll({ factorId: pending.id })).error)
          return unavailable();
      }
      const result = await enrolFactor(client);
      return noStoreJson(result, result.ok ? 200 : 409);
    }
    if (operation === "remove") {
      const result = await removeFactor(factorId, client);
      return noStoreJson(result, result.ok ? 200 : 409);
    }
    const address = signInClientAddress(request);
    if (!address) return unavailable();
    if (operator.data && !(await operatorCodesLeft(current.userId)))
      return noStoreJson({ error: "Try again later." }, 429);
    const bucket = operator.data ? "operator-totp:" : "staff-totp:";
    const reservation = await takeSignInAttempt({
      account: bucket + current.userId,
      address: bucket + address,
    });
    if (!reservation) return noStoreJson({ error: "Try again later." }, 429);
    const result = await judgeCode(factorId, body.code as string, client);
    if (!result.outcome.ok) {
      if (!result.judged)
        await releaseSignInAttempt(reservation, { cleared: false });
      else if (operator.data) await recordRefusedCode(current.userId, address);
      return noStoreJson(result.outcome, 403);
    }
    await releaseSignInAttempt(reservation, { cleared: true });
    return record(person, "totp");
  } finally {
    await releaseLinkIssuanceLease(person.email, lease);
  }
}

function handle(operation: Operation) {
  return async (request: NextRequest) => {
    try {
      const person = await subject(request);
      if (person instanceof Response) return person;
      if (operation === "list")
        return noStoreJson({ factors: await withFactors(person) });
      const body: unknown = await request.json().catch(() => null);
      if (!body || typeof body !== "object" || Array.isArray(body))
        return badRequest();
      if (operation === "password") {
        if (
          !("password" in body) ||
          typeof body.password !== "string" ||
          !body.password ||
          body.password.length > SIGN_IN_PASSWORD_MAX_LENGTH
        )
          return badRequest();
        const refused = await checkCurrentPassword(
          request,
          person.state.userId,
          person.email,
          body.password,
        );
        return refused
          ? noStoreJson(
              { code: refused.code, error: refused.error },
              refused.status,
            )
          : await record(person, "password");
      }
      return await factorWork(
        person,
        request,
        operation,
        body as Record<string, unknown>,
      );
    } catch {
      return unavailable();
    }
  };
}

export const factorsGET = handle("list");
export const passwordPOST = handle("password");
export const enrolPOST = handle("enrol");
export const verifyPOST = handle("verify");
export const removePOST = handle("remove");
