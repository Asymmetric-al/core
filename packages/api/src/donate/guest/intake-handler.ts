import { z } from "zod";

import { quoteGiftProcessingFee } from "../fee-policy";
import {
  normalizeRequestHost,
  verifyGuestChallenge,
  type ChallengeVerdict,
  type VerifyChallengeInput,
} from "./challenge";

export type GuestRpcError = {
  code?: string;
  message: string;
  details?: string | null;
};

export type GuestIntakeRpc = (
  fn: "take_intake_attempt" | "begin_line_gift",
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: GuestRpcError | null }>;

export type GuestActor = {
  user_id: string;
  email: string | null;
  email_confirmed: boolean;
};

export type GuestIntakeDeps = {
  enabled: () => boolean;
  challengeSecret: () => string | undefined;
  verifyChallenge?: (input: VerifyChallengeInput) => Promise<ChallengeVerdict>;
  testingChallengeAllowed?: () => boolean;
  rpc: () => GuestIntakeRpc | null;
  isHomeHost: (host: string) => Promise<boolean>;
  resolveActor?: (request: Request) => Promise<GuestActor | null>;
  sendFirst: (
    operationId: string,
  ) => Promise<{ paymentIntentId: string } | null>;
  clientSecret: (input: {
    account: string;
    paymentIntentId: string;
  }) => Promise<string | null>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const lineSchema = z
  .object({
    fundId: z.string().regex(UUID).optional(),
    missionaryId: z.string().regex(UUID).optional(),
    amountCents: z.number().int().positive().max(100_000_000_000),
  })
  .refine(
    (line) => (line.fundId === undefined) !== (line.missionaryId === undefined),
  );

const bodySchema = z.object({
  key: z.string().min(1).max(200),
  surface: z.enum(["website", "donor_account"]).default("website"),
  mode: z.enum(["guest", "signed_in"]).default("guest"),
  lines: z.array(lineSchema).min(1).max(99),
  coverFees: z.boolean(),
  paymentMethod: z.literal("card"),
  isAnonymous: z.boolean(),
  sourceCode: z.string().max(200).nullish(),
  contact: z.object({
    email: z.string().min(3).max(254),
    firstName: z.string().max(200).nullish(),
    lastName: z.string().max(200).nullish(),
    address: z.record(z.string(), z.string().max(500)).nullish(),
  }),
  challengeToken: z.string().nullish(),
  sourceSiteId: z.string().max(100).nullish(),
});

const attemptSchema = z.union([
  z.object({ admitted: z.literal(true) }),
  z.object({
    admitted: z.literal(false),
    retry_after_seconds: z.number().int().min(1).max(600),
    bucket: z.enum(["address", "person"]),
  }),
]);

const intakeSchema = z.object({
  outcome: z.enum(["created", "replayed"]),
  donation_id: z.string().regex(UUID),
  operation_id: z.string().regex(UUID),
  amount: z.number().int().positive(),
  provider_account: z.string().regex(/^acct_[A-Za-z0-9]+$/),
  payment_intent: z
    .string()
    .regex(/^pi_[A-Za-z0-9]+$/)
    .nullable(),
  gift_state: z.enum(["open", "closed", "unconfirmed", "paid"]),
});

const INPUT_REFUSALS = new Set([
  "lines_span_entities",
  "reserved_fund_line",
  "target_not_found",
  "lines_invalid",
  "payment_method_refused",
  "anonymity_required",
  "contact_required",
  "actor_not_admitted",
  "actor_required",
  "client_key_invalid",
  "amount_out_of_range",
  "fee_cover_out_of_range",
  "source_site_not_admitted",
]);

const json = (status: number, body: unknown) => Response.json(body, { status });
const unavailable = () => json(503, { error: "giving_unavailable" });
const notStarted = () =>
  json(503, { error: "payment_not_started", retry: true });
const invalid = () => json(400, { error: "invalid_request" });
const challengeFailed = () => json(400, { error: "challenge_failed" });

function clientAddress(request: Request): string | null {
  const first = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return first ? first : null;
}

function refusal(error: GuestRpcError): Response {
  if (error.code === "23505" && error.message === "idempotency_key_reused")
    return json(409, { error: "idempotency_key_reused" });
  if (error.code === "22023" && error.message === "amount_out_of_range") {
    const bounds = /between ([\d,]+) and ([\d,]+) cents/.exec(
      error.details ?? "",
    );
    return bounds
      ? json(400, {
          error: "amount_out_of_range",
          minCents: Number(bounds[1]!.replaceAll(",", "")),
          maxCents: Number(bounds[2]!.replaceAll(",", "")),
          currency: "usd",
        })
      : json(400, { error: "amount_out_of_range" });
  }
  if (error.code === "22023")
    return INPUT_REFUSALS.has(error.message)
      ? json(400, { error: error.message })
      : invalid();
  if (error.code === "42501" || error.code === "55000") return unavailable();
  return notStarted();
}

function testingAllowed(deps: GuestIntakeDeps): boolean {
  try {
    return deps.testingChallengeAllowed?.() === true;
  } catch {
    return false;
  }
}

async function settled<T>(work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch {
    return null;
  }
}

async function signedInActor(
  deps: GuestIntakeDeps,
  request: Request,
  host: string,
  surface: "website" | "donor_account",
): Promise<GuestActor | Response> {
  let home: boolean;
  try {
    home = await deps.isHomeHost(host);
  } catch {
    return notStarted();
  }
  if (!home)
    return surface === "donor_account"
      ? unavailable()
      : json(401, { error: "sign_in_required" });
  let actor: GuestActor | null;
  try {
    actor = (await deps.resolveActor?.(request)) ?? null;
  } catch {
    return notStarted();
  }
  return actor ?? json(401, { error: "sign_in_required" });
}

async function call(
  rpc: GuestIntakeRpc,
  fn: "take_intake_attempt" | "begin_line_gift",
  args: Record<string, unknown>,
) {
  try {
    return await rpc(fn, args);
  } catch {
    return { data: null, error: { message: "rpc_failed" } };
  }
}

export function createGuestIntakeHandler(deps: GuestIntakeDeps) {
  const verify = deps.verifyChallenge ?? verifyGuestChallenge;

  return async function POST(request: Request): Promise<Response> {
    const enabled = await settled(async () => deps.enabled());
    if (!enabled) return unavailable();
    const ready = await settled(async () => ({
      secret: deps.challengeSecret()?.trim(),
      rpc: deps.rpc(),
    }));
    if (!ready?.secret || !ready.rpc) return unavailable();
    const { secret, rpc } = ready;
    const rawHost = request.headers.get("host");
    const expectedHost = normalizeRequestHost(rawHost);
    if (!rawHost || !expectedHost) return challengeFailed();
    const host = rawHost.trim();
    const address = clientAddress(request);
    if (!address) return unavailable();

    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      return invalid();
    }
    const parsed = bodySchema.safeParse(raw);
    if (!parsed.success) return invalid();
    const body = parsed.data;

    if (body.mode === "guest" && body.surface === "donor_account")
      return invalid();

    if (!body.challengeToken?.trim())
      return json(400, { error: "challenge_required" });
    const verdict = (await settled(() =>
      verify({
        token: body.challengeToken,
        remoteIp: address,
        secret,
        expectedHost: host,
        allowTestingSecret: testingAllowed(deps),
      }),
    )) ?? { ok: false as const, reason: "unavailable" as const };
    if (!verdict.ok)
      return verdict.reason === "unavailable"
        ? notStarted()
        : challengeFailed();

    let actor: GuestActor | null = null;
    if (body.mode === "signed_in") {
      const found = await signedInActor(deps, request, host, body.surface);
      if (found instanceof Response) return found;
      actor = found;
    }

    const attempted = await call(rpc, "take_intake_attempt", {
      p_host: host,
      p_surface: body.surface,
      p_address: address,
      p_client_key: body.key,
      p_user_id: actor?.user_id ?? null,
    });
    if (attempted.error) {
      if (attempted.error.code === "42501") return unavailable();
      if (attempted.error.code === "22023") return refusal(attempted.error);
      return notStarted();
    }
    const limit = attemptSchema.safeParse(attempted.data);
    if (!limit.success) return notStarted();
    if (!limit.data.admitted)
      return Response.json(
        {
          error: "too_many_requests",
          retryAfterSeconds: limit.data.retry_after_seconds,
          bucket: limit.data.bucket,
        },
        {
          status: 429,
          headers: { "Retry-After": String(limit.data.retry_after_seconds) },
        },
      );

    const giftCents = body.lines.reduce(
      (sum, line) => sum + line.amountCents,
      0,
    );
    const fee = body.coverFees
      ? quoteGiftProcessingFee({
          giftAmountCents: giftCents,
          coverFees: true,
          paymentMethod: body.paymentMethod,
        }).coverAmountCents
      : 0;

    const begun = await call(rpc, "begin_line_gift", {
      p_host: host,
      p_entry_surface: body.surface,
      p_client_key: body.key,
      p_lines: body.lines.map((line) =>
        line.fundId
          ? { fund_id: line.fundId, amount: line.amountCents }
          : { missionary_id: line.missionaryId, amount: line.amountCents },
      ),
      p_fee_cover: fee,
      p_payment_method: body.paymentMethod,
      p_is_anonymous: body.isAnonymous,
      p_source_code: body.sourceCode ?? null,
      p_contact: {
        email: body.contact.email,
        first_name: body.contact.firstName ?? null,
        last_name: body.contact.lastName ?? null,
        address: body.contact.address ?? null,
      },
      p_actor: actor,
      p_site_id:
        body.sourceSiteId && UUID.test(body.sourceSiteId)
          ? body.sourceSiteId
          : null,
    });
    if (begun.error) return refusal(begun.error);
    const intake = intakeSchema.safeParse(begun.data);
    if (!intake.success) return notStarted();
    if (intake.data.gift_state === "paid")
      return json(409, { error: "gift_already_completed" });
    if (intake.data.gift_state === "closed")
      return json(409, { error: "gift_closed" });
    if (intake.data.gift_state === "unconfirmed")
      return json(409, { error: "payment_unconfirmed" });

    let paymentIntentId = intake.data.payment_intent;
    if (!paymentIntentId) {
      const sent = await settled(() =>
        deps.sendFirst(intake.data.operation_id),
      );
      paymentIntentId = sent?.paymentIntentId ?? null;
    }
    if (!paymentIntentId) return notStarted();
    const account = intake.data.provider_account;
    const intentId = paymentIntentId;
    const clientSecret = await settled(() =>
      deps.clientSecret({ account, paymentIntentId: intentId }),
    );
    if (!clientSecret) return notStarted();

    return json(200, {
      intakeId: intake.data.donation_id,
      clientSecret,
      connectedAccountId: intake.data.provider_account,
      amountCents: intake.data.amount,
    });
  };
}
