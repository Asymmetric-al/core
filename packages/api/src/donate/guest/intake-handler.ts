import { isOrganizationNameRequest } from "@asym/auth/organization-name";
import { visitorAddress } from "@asym/auth/visitor-address";
import type { JsonObject } from "@asym/database/types";
import { isDonorLoginAddress } from "@asym/env/donor-login-address";
import { z } from "zod";

import { quoteGiftProcessingFee } from "../fee-policy";
import { accountOrganizationOf } from "./account-organization";
import {
  cardFeeChanged,
  cardRateBpsSchema,
  shownCardRateContact,
} from "./card-fee";
import { normalizeRequestHost, verifyGuestChallenge } from "./challenge";
import type { ChallengeVerdict, VerifyChallengeInput } from "./challenge";
import {
  shownTermsContact,
  shownTermsFields,
  termsChanged,
} from "./fund-terms";

export type GuestRpcError = {
  code?: string;
  message: string;
  details?: string | null;
};

export type GuestIntakeCommand =
  | "take_intake_attempt"
  | "begin_line_gift"
  | "signed_in_gift_for_fund"
  | "signed_in_gift_for_worker";

export type GuestIntakeRpc = (
  fn: GuestIntakeCommand,
  args: JsonObject,
) => Promise<{ data: unknown; error: GuestRpcError | null }>;

export type ProviderPaymentReading = {
  id: string;
  status: string;
  amount: number;
  currency: string;
  livemode: boolean;
};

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
  resolveActor?: (request: Request) => Promise<GuestActor | null>;
  sendFirst: (
    operationId: string,
  ) => Promise<{ paymentIntentId: string } | null>;
  clientSecret: (input: {
    account: string;
    paymentIntentId: string;
  }) => Promise<string | null>;
  readPayment?: (input: {
    account: string;
    paymentIntentId: string;
  }) => Promise<ProviderPaymentReading>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const UNSHOWABLE = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u;

const contactNameSchema = z
  .string()
  .max(200)
  .refine((value) => !UNSHOWABLE.test(value.trim()))
  .nullish();

const cleanContactName = (value: string | null | undefined) => {
  const trimmed = value?.trim();

  return trimmed || null;
};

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
  cardRateBps: cardRateBpsSchema.optional(),
  paymentMethod: z.literal("card"),
  isAnonymous: z.boolean(),
  sourceCode: z.string().max(200).nullish(),
  contact: z.object({
    email: z
      .string()
      .min(3)
      .max(254)
      .refine((email) => !isDonorLoginAddress(email)),
    firstName: contactNameSchema,
    lastName: contactNameSchema,
    address: z.record(z.string(), z.string().max(500)).nullish(),
  }),
  challengeToken: z.string().nullish(),
  repeatDecision: z
    .enum(["confirmed_repeat", "confirmed_unchecked"])
    .optional(),
  sourceSiteId: z.string().max(100).nullish(),
  ...shownTermsFields,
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

const json = (status: number, body: JsonObject) =>
  Response.json(body, { status });

const unavailable = () => json(503, { error: "giving_unavailable" });

const notStarted = () =>
  json(503, { error: "payment_not_started", retry: true });

const invalid = () => json(400, { error: "invalid_request" });
const challengeFailed = () => json(400, { error: "challenge_failed" });

function refusal(error: GuestRpcError): Response {
  if (error.code === "23505" && error.message === "idempotency_key_reused") {
    return json(409, { error: "idempotency_key_reused" });
  }

  if (error.code === "22023" && error.message === "amount_out_of_range") {
    const bounds = /between ([\d,]+) and ([\d,]+) cents/.exec(
      error.details ?? "",
    );

    const minRaw = bounds?.[1];
    const maxRaw = bounds?.[2];

    return minRaw && maxRaw
      ? json(400, {
          error: "amount_out_of_range",
          minCents: Number(minRaw.replaceAll(",", "")),
          maxCents: Number(maxRaw.replaceAll(",", "")),
          currency: "usd",
        })
      : json(400, { error: "amount_out_of_range" });
  }

  if (error.code === "22023" && error.message === "terms_changed") {
    return termsChanged(error.details);
  }

  if (error.code === "22023" && error.message === "fee_changed") {
    return cardFeeChanged(error.details);
  }

  if (error.code === "22023") {
    return INPUT_REFUSALS.has(error.message)
      ? json(400, { error: error.message })
      : invalid();
  }

  if (error.code === "42501" || error.code === "55000") {
    return unavailable();
  }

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

async function sessionActor(
  deps: GuestIntakeDeps,
  request: Request,
): Promise<GuestActor | Response> {
  let actor: GuestActor | null;

  try {
    actor = (await deps.resolveActor?.(request)) ?? null;
  } catch {
    return notStarted();
  }

  return actor ?? json(401, { error: "sign_in_required" });
}

export const isNoDonorAccount = (error: GuestRpcError | null | undefined) =>
  error?.code === "42501" && error.message === "donor_assignment_required";

const guestWaySchema = z.object({
  way_back_host: z.string().min(1).max(300).nullable(),
});

export function noDonorAccount(
  answer: {
    data: unknown;
    error: GuestRpcError | null;
  },
  reason: "no_donor_account" | "monthly_account_required" = "no_donor_account",
): Response {
  const way = answer.error ? null : guestWaySchema.safeParse(answer.data);

  return json(403, {
    error: reason,
    guestGivingHost: way?.success ? way.data.way_back_host : null,
  });
}

const repeatSchema = z.union([
  z.object({ state: z.enum(["existing", "clear"]) }),
  z.object({
    state: z.literal("needs_provider"),
    reads: z
      .array(
        z.object({
          payment_intent: z.string().regex(/^pi_[A-Za-z0-9]+$/),
          account: z.string().regex(/^acct_[A-Za-z0-9]+$/),
        }),
      )
      .min(1)
      .max(3),
  }),
  z.object({
    state: z.literal("paused"),
    outcome: z.literal("match_found"),
    prior_state: z.enum(["paid", "processing"]),
    prior_amount: z.number().int().positive(),
    minutes_ago: z.number().int().min(0),
  }),
  z.object({
    state: z.literal("paused"),
    outcome: z.literal("check_unavailable"),
  }),
]);

const RECHECK = new Set([
  "repeat_check_missing",
  "repeat_check_expired",
  "repeat_check_mismatch",
  "repeat_check_stale",
]);

async function readings(
  deps: GuestIntakeDeps,
  reads: { payment_intent: string; account: string }[],
): Promise<Record<string, ProviderPaymentReading | { fault: true }>> {
  const answers = await Promise.all(
    reads.map(async (read) => {
      try {
        if (!deps.readPayment) {
          throw new Error("no provider reader");
        }

        const reading = await deps.readPayment({
          account: read.account,
          paymentIntentId: read.payment_intent,
        });

        return [read.payment_intent, reading] as const;
      } catch {
        return [read.payment_intent, { fault: true as const }] as const;
      }
    }),
  );

  const result: Record<string, ProviderPaymentReading | { fault: true }> = {};

  for (const [key, value] of answers) {
    result[key] = value;
  }

  return result;
}

async function call(
  rpc: GuestIntakeRpc,
  fn: GuestIntakeCommand,
  args: JsonObject,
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

    if (!enabled) {
      return unavailable();
    }

    const ready = await settled(async () => ({
      secret: deps.challengeSecret()?.trim(),
      invoke: deps.rpc(),
    }));

    if (!ready?.secret || !ready.invoke) {
      return unavailable();
    }

    const { secret, invoke: rpc } = ready;
    const rawHost = request.headers.get("host");
    const expectedHost = normalizeRequestHost(rawHost);

    if (!rawHost || !expectedHost) {
      return challengeFailed();
    }

    const host = rawHost.trim();
    const address = visitorAddress(request);

    if (!address) {
      return unavailable();
    }

    let raw: unknown;

    try {
      raw = await request.json();
    } catch {
      return invalid();
    }

    const parsed = bodySchema.safeParse(raw);

    if (!parsed.success) {
      return invalid();
    }

    const body = parsed.data;

    const onOrganizationName = isOrganizationNameRequest(request);

    if (
      onOrganizationName
        ? body.mode !== "guest" || body.surface !== "website"
        : body.mode !== "signed_in" || body.surface !== "donor_account"
    ) {
      return invalid();
    }

    if (!body.challengeToken?.trim()) {
      return json(400, { error: "challenge_required" });
    }

    const verdict = (await settled(() =>
      verify({
        token: body.challengeToken,
        remoteIp: address,
        secret,
        expectedHost: host,
        allowTestingSecret: testingAllowed(deps),
      }),
    )) ?? { ok: false as const, reason: "unavailable" as const };

    if (!verdict.ok) {
      return verdict.reason === "unavailable"
        ? notStarted()
        : challengeFailed();
    }

    let actor: GuestActor | null = null;

    if (!onOrganizationName) {
      const found = await sessionActor(deps, request);

      if (found instanceof Response) {
        return found;
      }

      actor = found;
    }

    const giftCents = body.lines.reduce(
      (sum, line) => sum + line.amountCents,
      0,
    );

    const fee = body.coverFees
      ? quoteGiftProcessingFee({
          giftAmountCents: giftCents,
          coverFees: true,
          paymentMethod: body.paymentMethod,
          cardRateBps: body.cardRateBps,
        }).coverAmountCents
      : 0;

    const lines = body.lines.map((line) =>
      line.fundId
        ? { fund_id: line.fundId, amount: line.amountCents }
        : { missionary_id: line.missionaryId, amount: line.amountCents },
    );

    const contact = {
      email: body.contact.email,
      first_name: cleanContactName(body.contact.firstName),
      last_name: cleanContactName(body.contact.lastName),
      address: body.contact.address ?? null,
      ...shownTermsContact(body),
      ...shownCardRateContact(body),
    };

    const siteId =
      body.sourceSiteId && UUID.test(body.sourceSiteId)
        ? body.sourceSiteId
        : null;

    const limited = (attempted: Awaited<ReturnType<typeof call>>) => {
      if (attempted.error) {
        if (attempted.error.code === "42501") {
          return unavailable();
        }

        if (attempted.error.code === "22023") {
          return refusal(attempted.error);
        }

        return notStarted();
      }

      const limit = attemptSchema.safeParse(attempted.data);

      if (!limit.success) {
        return notStarted();
      }

      if (limit.data.admitted) {
        return null;
      }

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
    };

    const guestGift = async () => {
      const attempted = await call(rpc, "take_intake_attempt", {
        p_host: host,
        p_surface: "website",
        p_address: address,
        p_client_key: body.key,
        p_user_id: null,
      });

      const limit = limited(attempted);

      if (limit) {
        return limit;
      }

      return await call(rpc, "begin_line_gift", {
        p_host: host,
        p_entry_surface: "website",
        p_client_key: body.key,
        p_lines: lines,
        p_fee_cover: fee,
        p_payment_method: body.paymentMethod,
        p_is_anonymous: body.isAnonymous,
        p_source_code: body.sourceCode ?? null,
        p_contact: contact,
        p_actor: null,
        p_site_id: siteId,
      });
    };

    const signedInGift = async (who: GuestActor) => {
      const first = body.lines.at(0);

      if (!first) {
        return invalid();
      }

      const wrapper: GuestIntakeCommand = first.fundId
        ? "signed_in_gift_for_fund"
        : "signed_in_gift_for_worker";

      const anchor: JsonObject = first.fundId
        ? { p_fund_id: first.fundId }
        : { p_missionary_id: first.missionaryId ?? null };

      const giftRequest: JsonObject = {
        host,
        key: body.key,
        lines,
        fee_cover: fee,
        payment_method: body.paymentMethod,
        is_anonymous: body.isAnonymous,
        source_code: body.sourceCode ?? null,
        contact,
        actor: who,
        source_site: siteId,
        address,
        ...accountOrganizationOf(request),
      };

      const step = (name: string, extra: JsonObject = {}) =>
        call(rpc, wrapper, {
          ...anchor,
          p_step: name,
          p_request: { ...giftRequest, ...extra },
        });

      const noAccount = async () => noDonorAccount(await step("guest_way"));

      const begin = async (name: string, extra: JsonObject = {}) => {
        const answer = await step(name, extra);

        return isNoDonorAccount(answer.error) ? await noAccount() : answer;
      };

      const attempted = await step("limit");

      if (isNoDonorAccount(attempted.error)) {
        return await noAccount();
      }

      const limit = limited(attempted);

      if (limit) {
        return limit;
      }

      const checkRepeat = async (): Promise<
        Response | "existing" | "clear"
      > => {
        let asked = await step("check", { provider: {} });

        let repeatParsed = asked.error
          ? null
          : repeatSchema.safeParse(asked.data);

        if (
          repeatParsed?.success &&
          repeatParsed.data.state === "needs_provider"
        ) {
          asked = await step("check", {
            provider: await readings(deps, repeatParsed.data.reads),
          });
          repeatParsed = asked.error
            ? null
            : repeatSchema.safeParse(asked.data);
        }

        if (isNoDonorAccount(asked.error)) {
          return await noAccount();
        }

        if (
          asked.error?.code === "42501" ||
          asked.error?.code === "22023" ||
          asked.error?.code === "55000"
        ) {
          return refusal(asked.error);
        }

        if (
          !repeatParsed?.success ||
          repeatParsed.data.state === "needs_provider"
        ) {
          return notStarted();
        }

        const checked = repeatParsed.data;

        if (checked.state !== "paused") {
          return checked.state;
        }

        const amountCents = giftCents + fee;

        return json(200, {
          repeatCheck:
            checked.outcome === "match_found"
              ? {
                  state: checked.prior_state,
                  priorAmountCents: checked.prior_amount,
                  minutesAgo: checked.minutes_ago,
                  amountCents,
                }
              : { state: "unavailable", amountCents },
        });
      };

      if (body.repeatDecision) {
        const decided = await begin("checked_begin", {
          repeat_check: body.repeatDecision,
        });

        if (decided instanceof Response) {
          return decided;
        }

        if (!(decided.error && RECHECK.has(decided.error.message))) {
          return decided;
        }
      }

      const checked = await checkRepeat();

      if (checked instanceof Response) {
        return checked;
      }

      if (checked === "existing") {
        return await begin("begin");
      }

      const cleared = await begin("checked_begin", { repeat_check: "clear" });

      if (cleared instanceof Response) {
        return cleared;
      }

      if (!(cleared.error && RECHECK.has(cleared.error.message))) {
        return cleared;
      }

      const again = await checkRepeat();

      return again instanceof Response ? again : notStarted();
    };

    const begunOrRefused = actor
      ? await signedInGift(actor)
      : await guestGift();

    if (begunOrRefused instanceof Response) {
      return begunOrRefused;
    }

    const begun = begunOrRefused;

    if (begun.error) {
      return refusal(begun.error);
    }

    const intake = intakeSchema.safeParse(begun.data);

    if (!intake.success) {
      return notStarted();
    }

    if (intake.data.gift_state === "paid") {
      return json(409, { error: "gift_already_completed" });
    }

    if (intake.data.gift_state === "closed") {
      return json(409, { error: "gift_closed" });
    }

    if (intake.data.gift_state === "unconfirmed") {
      return json(409, { error: "payment_unconfirmed" });
    }

    let paymentIntentId = intake.data.payment_intent;

    if (!paymentIntentId) {
      const sent = await settled(() =>
        deps.sendFirst(intake.data.operation_id),
      );

      paymentIntentId = sent?.paymentIntentId ?? null;
    }

    if (!paymentIntentId) {
      return notStarted();
    }

    const account = intake.data.provider_account;
    const intentId = paymentIntentId;

    const clientSecret = await settled(() =>
      deps.clientSecret({ account, paymentIntentId: intentId }),
    );

    if (!clientSecret) {
      return notStarted();
    }

    return json(200, {
      intakeId: intake.data.donation_id,
      clientSecret,
      connectedAccountId: intake.data.provider_account,
      amountCents: intake.data.amount,
    });
  };
}
