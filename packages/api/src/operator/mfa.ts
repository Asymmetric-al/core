import {
  carriesScopeOrFrontHeader,
  isOperationsAddress,
  operationsNamesFromEnv,
} from "@asym/auth/operator-area";
import {
  OPERATOR_MFA_MESSAGES,
  enrolFactor,
  operatorMfaFailure,
  readFactorState,
  removeFactor,
  judgeCode,
} from "@asym/auth/operator-mfa";
import type { OperatorMfaFailure } from "@asym/auth/operator-mfa";
import {
  providerDidNotAnswer,
  rejectedUserRead,
} from "@asym/auth/provider-answer";
import { createClient } from "@asym/database/supabase/server";
import { z } from "zod";

import { visitorForwardingFetch } from "../auth/auth-links";
import {
  noStoreJson,
  signInClientAddress,
  visitorAddress,
} from "../auth/sign-in-answers";
import {
  operatorCodesLeft,
  recordRefusedCode,
} from "../identity/operator-code-ledger";
import {
  releaseLinkIssuanceLease,
  takeLinkIssuanceLease,
} from "../identity/protected-links";
import {
  settleSignInAttempt,
  takeSignInAttempt,
} from "../identity/sign-in-limits";
import type {
  SignInOutcome,
  SignInReservation,
} from "../identity/sign-in-limits";

import type { RequestSessionClient } from "../shared/request-session-client";

const FACTOR_ID = /^[0-9a-z-]{1,64}$/i;
const CODE = /^\d{6}$/;
const TOTP_BUCKET = "operator-totp:";
const PROVIDER_DEADLINE_MS = 30_000;
const MOST_PENDING_FACTORS = 10;

const factorIdBodySchema = z.object({
  factorId: z.string().regex(FACTOR_ID),
});

const verifyFactorBodySchema = z.object({
  factorId: z.string().regex(FACTOR_ID),
  code: z.string().regex(CODE),
});

export interface OperatorSession {
  client: RequestSessionClient;
  user: { id: string; email?: string | null };
}

function withDeadline(
  send: typeof fetch | undefined,
  deadline: AbortSignal,
): typeof fetch {
  return (input: RequestInfo | URL, init?: RequestInit) =>
    (send ?? globalThis.fetch)(input, {
      ...init,
      signal: init?.signal
        ? AbortSignal.any([init.signal, deadline])
        : deadline,
    });
}

function providerDeadline(): AbortSignal {
  const controller = new AbortController();

  const timer = setTimeout(
    () => controller.abort(new Error("operator_provider_deadline")),
    PROVIDER_DEADLINE_MS,
  );

  (timer as { unref?: () => void }).unref?.();

  return controller.signal;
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
      fetch: withDeadline(
        visitorForwardingFetch(visitorAddress(request)),
        providerDeadline(),
      ),
    });

    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser().catch(rejectedUserRead);

    if (!user && providerDidNotAnswer(userError)) {
      console.error("[operator] the operator's session read failed.");

      return noStoreJson({ error: "Unavailable" }, 503);
    }

    if (!user) {
      return noStoreJson({ error: "Unauthorized" }, 401);
    }

    const { data, error } = await supabase.rpc("caller_is_platform_operator");
    const isOperator = z.boolean().safeParse(data);

    if (error || !isOperator.success) {
      console.error("[operator] the operator list read failed.");

      return noStoreJson({ error: "Unavailable" }, 503);
    }

    if (!isOperator.data) {
      return noStoreJson({ error: "Not found" }, 404);
    }

    return { client: supabase, user };
  } catch {
    console.error("[operator] the operator's session read failed.");

    return noStoreJson({ error: "Unavailable" }, 503);
  }
}

async function readFactorIdBody(
  request: Request,
): Promise<{ factorId: string } | null> {
  try {
    const parsed = factorIdBodySchema.safeParse(await request.json());

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function readVerifyFactorBody(
  request: Request,
): Promise<{ factorId: string; code: string } | null> {
  try {
    const parsed = verifyFactorBodySchema.safeParse(await request.json());

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function settle(
  reservation: SignInReservation,
  outcome: SignInOutcome,
): Promise<void> {
  try {
    await settleSignInAttempt(reservation, outcome);
  } catch {
    console.error("[operator] mfa_release_failed");
  }
}

interface FactorList {
  factors: { id: string; verified: boolean }[];
  level: string | null;
}

async function readFactors(
  client: RequestSessionClient,
): Promise<FactorList | null> {
  try {
    const listed = await client.auth.mfa.listFactors();

    if (listed.error) {
      return null;
    }

    const level = await client.auth.mfa.getAuthenticatorAssuranceLevel();

    if (level.error) {
      return null;
    }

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
const sectionBusy = () => refusal(409, OPERATOR_MFA_MESSAGES.generic);
const factorsUnavailable = () => noStoreJson(operatorMfaFailure(null), 503);

async function inFactorSection(
  operator: OperatorSession,
  work: () => Promise<Response>,
): Promise<Response> {
  const account = operator.user.email;

  if (!account) {
    return factorsUnavailable();
  }

  let lease: string | null;

  try {
    lease = await takeLinkIssuanceLease(account);
  } catch {
    console.error("[operator] mfa_lease_unavailable");

    return factorsUnavailable();
  }

  if (!lease) {
    return sectionBusy();
  }

  try {
    return await work();
  } finally {
    await releaseLinkIssuanceLease(account, lease).catch(() => {
      console.error("[operator] mfa_lease_release_failed");
    });
  }
}

async function unenrolPending(
  client: RequestSessionClient,
  factorId: string,
): Promise<Response | null> {
  try {
    const removed = await client.auth.mfa.unenroll({ factorId });

    return removed.error
      ? noStoreJson(operatorMfaFailure(removed.error))
      : null;
  } catch {
    return noStoreJson(operatorMfaFailure(null));
  }
}

async function dropPendingBesides(
  client: RequestSessionClient,
  keep: string,
): Promise<void> {
  for (let round = 0; round < MOST_PENDING_FACTORS; round += 1) {
    const current = await readFactors(client);

    if (!current) {
      break;
    }

    const pending = current.factors.find(
      (factor) => !factor.verified && factor.id !== keep,
    );

    if (!pending) {
      return;
    }

    if (await unenrolPending(client, pending.id)) {
      break;
    }
  }

  console.error("[operator] mfa_pending_cleanup_failed");
}

function enrolRefusal(current: FactorList): Response | null {
  return needsHigherLevel(current) ? higherLevelRequired() : null;
}

function verifyRefusal(current: FactorList, factorId: string): Response | null {
  const target = current.factors.find((factor) => factor.id === factorId);

  if (!target) {
    return unknownFactor();
  }

  if (!target.verified && needsHigherLevel(current)) {
    return higherLevelRequired();
  }

  return null;
}

function removeRefusal(current: FactorList, factorId: string): Response | null {
  const target = current.factors.find((factor) => factor.id === factorId);

  if (!target) {
    return unknownFactor();
  }

  if (needsHigherLevel(current)) {
    return higherLevelRequired();
  }

  if (target.verified && verifiedCount(current) < 2) {
    return keepOneFactor();
  }

  return null;
}

async function precheck(
  operator: OperatorSession,
  refusalOf: (current: FactorList) => Response | null,
): Promise<Response | null> {
  const current = await readFactors(operator.client);

  return current ? refusalOf(current) : factorsUnavailable();
}

export async function GET(request: Request) {
  const operator = await operatorSession(request);

  if (operator instanceof Response) {
    return operator;
  }

  return noStoreJson(await readFactorState(operator.client));
}

export async function enrolPOST(request: Request) {
  const operator = await operatorSession(request);

  if (operator instanceof Response) {
    return operator;
  }

  const early = await precheck(operator, enrolRefusal);

  if (early) {
    return early;
  }

  return await inFactorSection(operator, async () => {
    for (let round = 0; round < MOST_PENDING_FACTORS; round += 1) {
      const current = await readFactors(operator.client);

      if (!current) {
        return factorsUnavailable();
      }

      const refused = enrolRefusal(current);

      if (refused) {
        return refused;
      }

      const pending = current.factors.find((factor) => !factor.verified);

      if (!pending) {
        return noStoreJson(await enrolFactor(operator.client));
      }

      const failed = await unenrolPending(operator.client, pending.id);

      if (failed) {
        return failed;
      }
    }

    return factorsUnavailable();
  });
}

export async function verifyPOST(request: Request) {
  const operator = await operatorSession(request);

  if (operator instanceof Response) {
    return operator;
  }

  const body = await readVerifyFactorBody(request);

  if (!body) {
    return noStoreJson(operatorMfaFailure(null), 400);
  }

  const code = body.code;
  const address = signInClientAddress(request);

  if (!address) {
    return noStoreJson(operatorMfaFailure(null), 503);
  }

  const early = await precheck(operator, (current) =>
    verifyRefusal(current, body.factorId),
  );

  if (early) {
    return early;
  }

  return await inFactorSection(operator, async () => {
    const current = await readFactors(operator.client);

    if (!current) {
      return factorsUnavailable();
    }

    const refused = verifyRefusal(current, body.factorId);

    if (refused) {
      return refused;
    }

    const wasPending = !current.factors.some(
      (factor) => factor.id === body.factorId && factor.verified,
    );

    let room: boolean;

    try {
      room = await operatorCodesLeft(operator.user.id);
    } catch {
      console.error("[operator] mfa_ledger_unavailable");

      return noStoreJson(operatorMfaFailure(null), 503);
    }

    if (!room) {
      return noStoreJson(operatorMfaFailure({ status: 429 }), 429);
    }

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

    if (!reservation) {
      return noStoreJson(operatorMfaFailure({ status: 429 }), 429);
    }

    const { outcome, judged } = await judgeCode(
      body.factorId,
      code,
      operator.client,
    );

    if (outcome.ok) {
      await settle(reservation, "accepted");

      if (wasPending) {
        await dropPendingBesides(operator.client, body.factorId);
      }

      return noStoreJson(outcome);
    }

    if (judged) {
      await settle(reservation, "refused");
      await recordRefusedCode(operator.user.id, address).catch(() => {
        console.error("[operator] mfa_ledger_write_failed");
      });
    } else {
      await settle(reservation, "provider_failed");
    }

    return noStoreJson(outcome);
  });
}

export async function removePOST(request: Request) {
  const operator = await operatorSession(request);

  if (operator instanceof Response) {
    return operator;
  }

  const body = await readFactorIdBody(request);

  if (!body) {
    return noStoreJson(operatorMfaFailure(null), 400);
  }

  const early = await precheck(operator, (current) =>
    removeRefusal(current, body.factorId),
  );

  if (early) {
    return early;
  }

  return await inFactorSection(operator, async () => {
    const current = await readFactors(operator.client);

    if (!current) {
      return factorsUnavailable();
    }

    const refused = removeRefusal(current, body.factorId);

    if (refused) {
      return refused;
    }

    return noStoreJson(await removeFactor(body.factorId, operator.client));
  });
}
