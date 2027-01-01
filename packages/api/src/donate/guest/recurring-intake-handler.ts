import { isOrganizationNameRequest } from "@asym/auth/organization-name";
import { visitorAddress } from "@asym/auth/visitor-address";
import type { Json } from "@asym/database/types";
import { isDonorLoginAddress } from "@asym/env/donor-login-address";
import { z } from "zod";

import { accountOrganizationOf } from "./account-organization";
import type { AccountOrganization } from "./account-organization";
import {
  cardFeeChanged,
  cardRateBpsSchema,
  shownCardRateContact,
} from "./card-fee";
import { normalizeRequestHost, verifyGuestChallenge } from "./challenge";
import { signedInGiftStep } from "./command-call";
import type { CommandAnswer, CommandCall } from "./command-call";
import {
  shownTermsContact,
  shownTermsFields,
  termsChanged,
} from "./fund-terms";
import { isNoDonorAccount, noDonorAccount } from "./intake-handler";
import type {
  GuestActor,
  GuestIntakeCommand,
  GuestIntakeDeps,
  GuestRpcError,
} from "./intake-handler";
import { quoteGiftProcessingFee, USD_GIFT_BOUNDS_CENTS } from "../fee-policy";
import type {
  RecurringDispatchPort,
  RecurringInvoiceReader,
} from "../recurring-contract";

export type RecurringCommand =
  | GuestIntakeCommand
  | "begin_recurring_gift"
  | "checkout_payment_state"
  | "checkout_shown_terms"
  | "checkout_card_fee"
  | "recurring_restart_terms"
  | "signed_in_giver_starts_unnamed"
  | "signed_in_recurring_gift_for_fund"
  | "signed_in_recurring_gift_for_worker";

export type RecurringRpcArgs = {
  readonly [name: string]: Json | readonly Json[] | undefined;
};

export type RecurringRpc = (
  ...call: CommandCall<RecurringCommand>
) => CommandAnswer<GuestRpcError>;

type Dependencies = Pick<
  GuestIntakeDeps,
  | "enabled"
  | "challengeSecret"
  | "verifyChallenge"
  | "testingChallengeAllowed"
  | "resolveActor"
> & {
  rpc: () => RecurringRpc | null;
  dispatch: RecurringDispatchPort;
  invoices: Pick<RecurringInvoiceReader, "retrieveInvoiceClientSecret">;
};

const uuid = z.string().regex(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i);

const name = z
  .string()
  .trim()
  .max(200)
  .refine((value) => !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(value))
  .nullish();

const amountCents = z.int().positive().max(USD_GIFT_BOUNDS_CENTS.max);

const destination = z.union([
  z.object({ fundId: uuid, missionaryId: z.never().optional(), amountCents }),
  z.object({ missionaryId: uuid, fundId: z.never().optional(), amountCents }),
]);

const schema = z
  .object({
    key: z.string().min(1).max(200),
    mode: z.enum(["guest", "signed_in"]),
    surface: z.enum(["website", "donor_account"]),
    cadence: z.literal("monthly"),
    anchorDate: z.iso.date(),
    lines: z.tuple([destination], destination),
    paymentMethod: z.literal("card"),
    coverFees: z.boolean(),
    cardRateBps: cardRateBpsSchema.optional(),
    isAnonymous: z.boolean(),
    contact: z.object({
      email: z
        .string()
        .trim()
        .min(3)
        .max(254)
        .refine((email) => !isDonorLoginAddress(email)),
      firstName: name,
      lastName: name,
      address: z.record(z.string(), z.string().max(500)).nullish(),
    }),
    sourceCode: z.string().max(200).nullish(),
    sourceSiteId: uuid.nullish(),
    challengeToken: z.string().trim().min(1),
    ...shownTermsFields,
    restart: z
      .object({ groupId: uuid, known: z.array(uuid).max(100) })
      .optional(),
  })
  .refine((body) => body.lines.length + Number(body.coverFees) <= 20);

const intake = z.object({
  outcome: z.enum(["created", "replayed"]),
  group_id: uuid,
  cohort_id: uuid,
  op_id: uuid,
  amount_cents: z.int().positive(),
  currency: z.literal("usd"),
  provider_account_id: z.string().regex(/^acct_[a-zA-Z0-9]+$/),
  sub_id: z
    .string()
    .regex(/^sub_[a-zA-Z0-9]+$/)
    .nullable(),
  latest_invoice_id: z
    .string()
    .regex(/^in_[a-zA-Z0-9]+$/)
    .nullable(),
  first_invoice_paid: z.boolean().default(false),
  status: z.enum([
    "pending",
    "not_started",
    "active",
    "past_due",
    "cancelled",
    "stop_pending",
  ]),
  anchor_date: z.iso.date(),
  giving_tz: z.literal("UTC"),
});

const limit = z.union([
  z.object({ admitted: z.literal(true) }),
  z.object({
    admitted: z.literal(false),
    retry_after_seconds: z.int().min(1).max(600),
    bucket: z.enum(["address", "person"]),
  }),
]);

function intakeLine(line: z.infer<typeof destination>) {
  if (line.fundId !== undefined) {
    return { fund_id: line.fundId.toLowerCase(), amount: line.amountCents };
  }

  return {
    missionary_id: line.missionaryId.toLowerCase(),
    amount: line.amountCents,
  };
}

function restartContact(restart: z.infer<typeof schema>["restart"]) {
  return restart
    ? {
        restart: {
          group_id: restart.groupId.toLowerCase(),
          known: restart.known.map((id) => id.toLowerCase()),
        },
      }
    : {};
}

export function recurringCommand(
  host: string,
  body: z.infer<typeof schema>,
  actor: GuestActor | null,
  organization: AccountOrganization = {},
) {
  const [head, ...rest] = body.lines;
  const first = intakeLine(head);
  const lines = [first, ...rest.map(intakeLine)];

  const quote = quoteGiftProcessingFee({
    giftAmountCents: lines.reduce((sum, line) => sum + line.amount, 0),
    coverFees: body.coverFees,
    paymentMethod: "card",
    cardRateBps: body.cardRateBps,
  });

  const fee = body.coverFees ? quote.coverAmountCents : 0;

  const contact = {
    anchor_date: body.anchorDate,
    email: actor ? actor.email : body.contact.email,
    first_name: body.contact.firstName || null,
    last_name: body.contact.lastName || null,
    address: body.contact.address ?? null,
    ...shownTermsContact(body),
    ...shownCardRateContact(body),
    ...restartContact(body.restart),
  };

  const amount = quote.chargedAmountCents;

  if (!actor) {
    return {
      amount,
      fn: "begin_recurring_gift",
      args: {
        p_host: host,
        p_surface: "website",
        p_key: body.key,
        p_lines: lines,
        p_fee: fee,
        p_pm: "card",
        p_anon: body.isAnonymous,
        p_source: body.sourceCode ?? null,
        p_contact: contact,
        p_actor: null,
        p_site_id: null,
        p_cadence: "monthly",
      },
    } as const;
  }

  const request = {
    host,
    key: body.key,
    actor,
    lines,
    fee_cover: fee,
    payment_method: "card",
    is_anonymous: body.isAnonymous,
    source_code: body.sourceCode ?? null,
    contact,
    source_site: body.sourceSiteId ?? null,
    cadence: "monthly",
    ...organization,
  };

  if (first.fund_id !== undefined) {
    const anchor = { p_fund_id: first.fund_id };

    return {
      amount,
      fn: "signed_in_recurring_gift_for_fund",
      args: { ...anchor, p_req: request },
      anchor,
    } as const;
  }

  const anchor = { p_missionary_id: first.missionary_id };

  return {
    amount,
    fn: "signed_in_recurring_gift_for_worker",
    args: { ...anchor, p_req: request },
    anchor,
  } as const;
}

async function beginGift(
  rpc: RecurringRpc,
  gift: ReturnType<typeof recurringCommand>,
) {
  if (gift.fn === "begin_recurring_gift") {
    return await rpc(gift.fn, gift.args);
  }

  return gift.fn === "signed_in_recurring_gift_for_fund"
    ? await rpc(gift.fn, gift.args)
    : await rpc(gift.fn, gift.args);
}

const failure = (status: number, error: string) =>
  Response.json({ error }, { status });

const RESTART_REFUSALS = new Map([
  ["restart_unavailable", 404],
  ["restart_not_ready", 409],
  ["restart_exists", 409],
]);

const REFUSED_HERE = new Set(["target_not_found", "donor_assignment_required"]);

const monthlyAccountRequired = () => failure(403, "monthly_account_required");
const unavailable = () => failure(503, "giving_unavailable");
const unknown = () => failure(409, "payment_unconfirmed");

export function createRecurringIntakeHandler(deps: Dependencies) {
  return async function POST(request: Request): Promise<Response> {
    try {
      if (!deps.enabled()) {
        return unavailable();
      }

      const host = request.headers.get("host")?.trim();
      const address = visitorAddress(request);
      const secret = deps.challengeSecret()?.trim();
      const rpc = deps.rpc();

      if (!host || !normalizeRequestHost(host) || !address || !rpc || !secret) {
        return unavailable();
      }

      const raw: unknown = await request.json().catch(() => null);

      const parsed = schema.safeParse(
        new URL(request.url).searchParams.get("cadence") === "monthly"
          ? z.object({ monthlyGift: schema }).safeParse(raw).data?.monthlyGift
          : raw,
      );

      if (!parsed.success) {
        return failure(400, "invalid_request");
      }

      const body = parsed.data;
      const guest = isOrganizationNameRequest(request);

      if (
        guest
          ? body.mode !== "guest" ||
            body.surface !== "website" ||
            Boolean(body.sourceSiteId) ||
            body.restart !== undefined
          : body.mode !== "signed_in" || body.surface !== "donor_account"
      ) {
        return failure(400, "invalid_request");
      }

      const challenge = await (deps.verifyChallenge ?? verifyGuestChallenge)({
        token: body.challengeToken,
        remoteIp: address,
        secret,
        expectedHost: host,
        allowTestingSecret: deps.testingChallengeAllowed?.() === true,
      });

      if (!challenge.ok) {
        return failure(400, "challenge_failed");
      }

      const actor = guest
        ? null
        : ((await deps.resolveActor?.(request)) ?? null);

      if (!guest && !actor?.email) {
        return failure(401, "sign_in_required");
      }

      const organization = accountOrganizationOf(request);
      const gift = recurringCommand(host, body, actor, organization);

      if (
        gift.amount < USD_GIFT_BOUNDS_CENTS.min ||
        gift.amount > USD_GIFT_BOUNDS_CENTS.max
      ) {
        return failure(400, "amount_out_of_range");
      }

      const refusedForAccount = async (
        reason: "no_donor_account" | "monthly_account_required",
      ) => {
        if (
          gift.fn === "begin_recurring_gift" ||
          body.restart ||
          organization.account_organization === null ||
          (organization.account_organization !== undefined &&
            reason === "monthly_account_required")
        ) {
          return monthlyAccountRequired();
        }

        const guestWay = await rpc(
          ...signedInGiftStep(gift.anchor, "guest_way", {
            source_site: body.sourceSiteId ?? null,
            ...organization,
          }),
        ).catch(() => ({ data: null, error: { message: "rpc_failed" } }));

        return noDonorAccount(guestWay, reason);
      };

      const attempt =
        gift.fn === "begin_recurring_gift"
          ? await rpc("take_intake_attempt", {
              p_host: host,
              p_surface: "website",
              p_address: address,
              p_client_key: body.key,
              p_user_id: null,
            })
          : await rpc(
              ...signedInGiftStep(gift.anchor, "limit", {
                host,
                key: body.key,
                actor,
                address,
                ...organization,
              }),
            );

      if (
        organization.account_organization !== undefined &&
        REFUSED_HERE.has(attempt.error?.message ?? "") &&
        !isNoDonorAccount(attempt.error)
      ) {
        return monthlyAccountRequired();
      }

      if (!guest && isNoDonorAccount(attempt.error)) {
        return await refusedForAccount("no_donor_account");
      }

      const admission = limit.safeParse(attempt.data);

      if (attempt.error || !admission.success) {
        return unavailable();
      }

      if (!admission.data.admitted) {
        const { retry_after_seconds: seconds, bucket } = admission.data;

        return Response.json(
          { error: "too_many_requests", retryAfterSeconds: seconds, bucket },
          { status: 429, headers: { "Retry-After": String(seconds) } },
        );
      }

      const begin = () => beginGift(rpc, gift);
      const answer = await begin();

      if (answer.error) {
        if (!guest && isNoDonorAccount(answer.error)) {
          return await refusedForAccount("monthly_account_required");
        }

        if (
          answer.error.code === "23505" &&
          answer.error.message === "idempotency_key_reused"
        ) {
          return failure(409, "idempotency_key_reused");
        }

        const restartRefusal = RESTART_REFUSALS.get(answer.error.message);

        if (restartRefusal !== undefined) {
          return failure(restartRefusal, answer.error.message);
        }

        if (answer.error.code === "22023") {
          if (answer.error.message === "schedule_changed") {
            const date = z.iso.date().safeParse(answer.error.details);

            return date.success
              ? Response.json(
                  { error: "schedule_changed", anchorDate: date.data },
                  { status: 409 },
                )
              : unavailable();
          }

          if (answer.error.message === "terms_changed") {
            return termsChanged(answer.error.details);
          }

          if (answer.error.message === "fee_changed") {
            return cardFeeChanged(answer.error.details);
          }

          return failure(
            400,
            [
              "lines_span_entities",
              "target_not_found",
              "contact_required",
              "amount_out_of_range",
            ].includes(answer.error.message)
              ? answer.error.message
              : "invalid_request",
          );
        }

        return unavailable();
      }

      const first = intake.parse(answer.data);

      if (
        first.amount_cents !== gift.amount ||
        first.anchor_date !== body.anchorDate
      ) {
        return unknown();
      }

      if (first.first_invoice_paid) {
        return failure(409, "gift_already_completed");
      }

      if (first.status === "not_started") {
        return failure(409, "gift_closed");
      }

      if (first.status !== "pending") {
        return unknown();
      }

      let linked = first;

      if (!first.latest_invoice_id) {
        await deps.dispatch.sendOperation(first.op_id);
        const replay = await begin();

        if (replay.error) {
          return unknown();
        }

        linked = intake.parse(replay.data);
      }

      if (
        linked.group_id !== first.group_id ||
        linked.op_id !== first.op_id ||
        linked.provider_account_id !== first.provider_account_id ||
        linked.anchor_date !== first.anchor_date ||
        linked.amount_cents !== gift.amount
      ) {
        return unknown();
      }

      if (linked.first_invoice_paid) {
        return failure(409, "gift_already_completed");
      }

      if (
        linked.status === "not_started" &&
        linked.cohort_id === first.cohort_id
      ) {
        return failure(409, "gift_closed");
      }

      if (
        linked.status !== "pending" ||
        !linked.sub_id ||
        !linked.latest_invoice_id
      ) {
        return unknown();
      }

      const account = linked.provider_account_id;

      const clientSecret = await deps.invoices.retrieveInvoiceClientSecret({
        account,
        invoiceId: linked.latest_invoice_id,
        timeoutMs: 5000,
      });

      if (!clientSecret) {
        return unknown();
      }

      return Response.json({
        intakeId: linked.group_id,
        clientSecret,
        connectedAccountId: account,
        amountCents: linked.amount_cents,
        anchorDate: linked.anchor_date,
      });
    } catch {
      return unknown();
    }
  };
}
