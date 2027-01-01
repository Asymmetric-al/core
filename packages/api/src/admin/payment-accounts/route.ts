import { serverEnv } from "@asym/env";
import { NextResponse } from "next/server";
import { z } from "zod";

import { mapPaymentAndSourceCodeErrorStatus } from "../shared/database-error-status";
import {
  PAYMENT_BINDING_STATUSES,
  paymentOnboardingIntentSchema,
} from "./answer";
import type {
  PaymentAccountsAnswer,
  PaymentOnboardingAnswer,
  PaymentOnboardingIntent,
} from "./answer";
import { cardFeeSettingOf } from "./card-fee";
import { requireFreshProof } from "../../identity/require-fresh-proof";
import { databaseStaffRefusal } from "../../identity/staff-refusal";
import {
  ApiHttpError,
  ensureJsonBody,
  logApiError,
  toErrorResponse,
} from "../../shared/http-errors";
import { READ_ALL_PAGE_SIZE } from "../../shared/read-all-pages";
import type { RequestSessionClient } from "../../shared/request-session-client";
import { withOperation } from "../../shared/with-operation";
import type { OperationContext } from "../../shared/with-operation";
import { createStripeClient } from "../../stripe/client";
import {
  ConnectedAccountMismatchError,
  ONBOARDING_INTENT_PROVIDER_WINDOW_DAYS,
  StripeLiveModeRefusedError,
  assertStripeTestModeKey,
  ensureConnectedAccountForIntent,
  issueConnectedAccountLink,
  requireConnectOrigin,
  resolveAdminConfiguredOrigin,
  verifyConnectedAccountForIntent,
} from "../../stripe/connect";
import type { StripeConnectClient } from "../../stripe/connect";

const legalEntityRowSchema = z.object({
  id: z.string(),
  tenant_id: z.string(),
  name: z.string(),
  legal_name: z.string(),
  country_code: z.string(),
  currency: z.string(),
  tax_id: z.string().nullable(),
  tax_time_zone: z.string().nullable().default(null),
  missionary_statement: z.string().nullable().default(null),
  missionary_statement_version: z.int().min(0).default(0),
  missionary_statement_withheld: z.boolean().default(false),
  created_at: z.string(),
});

const paymentAccountBindingRowSchema = z.object({
  id: z.string(),
  tenant_id: z.string(),
  legal_entity_id: z.string(),
  version: z.number(),
  status: z.enum(PAYMENT_BINDING_STATUSES),
  provider_account_ref: z.string(),
  livemode: z.boolean(),
  activated_at: z.string().nullable(),
  restricted_at: z.string().nullable(),
  disconnected_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

const providerAccountRowSchema = z.object({
  id: z.string(),
  provider_account_id: z.string(),
  livemode: z.boolean(),
  payments_compared_at: z.string().nullable(),
});

const onboardingIntentRowSchema = z.object({
  id: z.string(),
  legal_entity_id: z.string(),
  livemode: z.boolean(),
  version: z.number(),
  status: z.enum(["open", "confirmed"]),
  created_at: z.string(),
});

type PaymentAccountBindingRow = z.infer<typeof paymentAccountBindingRowSchema>;

type ProviderAccountRow = z.infer<typeof providerAccountRowSchema>;

type OnboardingIntentRow = z.infer<typeof onboardingIntentRowSchema>;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const legalEntityId = z
  .string()
  .regex(UUID_PATTERN, "Valid legal_entity_id is required.");

const reason = z
  .string()
  .trim()
  .min(1, "A non-blank reason is required.")
  .max(500);

const onboardingTarget = z.object({
  id: z.string().regex(UUID_PATTERN),
  legal_entity_id: legalEntityId,
});

const beginOnboardingBodySchema = z.union([
  z
    .strictObject({ restricted_binding: onboardingTarget, reason })
    .transform(({ restricted_binding: target }) => ({
      target,
      status: "restricted" as const,
    })),
  z
    .strictObject({ pending_binding: onboardingTarget, reason })
    .transform(({ pending_binding: target }) => ({
      target,
      status: "pending" as const,
    })),
  z
    .strictObject({ open_intent: onboardingTarget, reason })
    .transform(({ open_intent: target }) => ({
      target,
      status: "open" as const,
    })),
  z.object({
    legal_entity_id: legalEntityId,
    reason,
    restricted_binding: z.never().optional(),
    pending_binding: z.never().optional(),
    open_intent: z.never().optional(),
  }),
]);

const PROGRAM_LIVEMODE = false;

const BINDING_COLUMNS =
  "id, tenant_id, legal_entity_id, version, status, provider_account_ref, livemode, activated_at, restricted_at, disconnected_at, created_at, updated_at";

function withComparison(
  binding: PaymentAccountBindingRow,
  bindings: readonly PaymentAccountBindingRow[],
  accounts: readonly ProviderAccountRow[],
) {
  const account = accounts.find(
    ({ provider_account_id, livemode }) =>
      provider_account_id === binding.provider_account_ref &&
      livemode === binding.livemode,
  );

  if (!account) {
    return binding;
  }

  return {
    ...binding,
    payments_compared_at: account.payments_compared_at,
    comparable: !bindings.some(
      ({ id, provider_account_ref, livemode }) =>
        id !== binding.id &&
        provider_account_ref === binding.provider_account_ref &&
        livemode === binding.livemode,
    ),
  };
}

type PaymentTable =
  | "payment_account_bindings"
  | "payment_onboarding_intents"
  | "payment_provider_accounts";

function selectPaymentRows(
  client: RequestSessionClient,
  table: PaymentTable,
  options: { count?: "exact" },
) {
  if (table === "payment_account_bindings") {
    return client
      .from("payment_account_bindings")
      .select(BINDING_COLUMNS, options);
  }

  if (table === "payment_onboarding_intents") {
    return client
      .from("payment_onboarding_intents")
      .select(
        "id, legal_entity_id, livemode, version, status, created_at",
        options,
      )
      .eq("status", "open");
  }

  return client
    .from("payment_provider_accounts")
    .select("id, provider_account_id, livemode, payments_compared_at", options);
}

async function readPaymentRows(
  client: RequestSessionClient,
  tenantId: string,
  table: PaymentTable,
) {
  const rows = [];
  let after: string | undefined;
  let expectedCount: number | null = null;

  for (;;) {
    const options = after ? {} : { count: "exact" as const };

    const query = selectPaymentRows(client, table, options)
      .eq("tenant_id", tenantId)
      .eq("livemode", PROGRAM_LIVEMODE)
      .order("id")
      .limit(READ_ALL_PAGE_SIZE);

    const { data, count, error } = await (after
      ? query.gt("id", after)
      : query);

    if (error) {
      return { data: null, error };
    }

    if (!after) {
      expectedCount = count;
    }

    const last = data.at(-1);

    if (!last) {
      break;
    }

    if (!UUID_PATTERN.test(last.id) || (after && last.id <= after)) {
      throw new Error("Payment account page did not advance.");
    }

    rows.push(...data);

    if (
      expectedCount !== null &&
      rows.length >= expectedCount &&
      data.length < READ_ALL_PAGE_SIZE
    ) {
      break;
    }

    after = last.id;
  }

  const incomplete = expectedCount !== null && rows.length !== expectedCount;

  return { data: incomplete ? null : rows, error: null, incomplete };
}

function safePaymentAccountErrorMessage(
  status: number,
  fallback: string,
): string {
  if (status === 403) {
    return "You do not have permission to manage payment accounts.";
  }

  if (status === 404) {
    return "Payment account record not found.";
  }

  if (status === 400) {
    return "Invalid payment account request.";
  }

  if (status === 409) {
    return "Conflict with an existing payment account state.";
  }

  return fallback;
}

function intentOutsideProviderWindow(createdAt: string | null): boolean {
  if (!createdAt) {
    return false;
  }

  const ageMs = Date.now() - new Date(createdAt).getTime();

  return ageMs > ONBOARDING_INTENT_PROVIDER_WINDOW_DAYS * 24 * 60 * 60 * 1000;
}

type KeyState =
  | { kind: "missing" }
  | { kind: "live_refused" }
  | { kind: "invalid"; message: string }
  | { kind: "test"; key: string };

function readKeyState(raw: string | undefined): KeyState {
  const trimmed = raw?.trim() ?? "";

  if (!trimmed) {
    return { kind: "missing" };
  }

  try {
    return { kind: "test", key: assertStripeTestModeKey(trimmed) };
  } catch (error) {
    if (error instanceof StripeLiveModeRefusedError) {
      return { kind: "live_refused" };
    }

    return {
      kind: "invalid",
      message: error instanceof Error ? error.message : "Invalid Stripe key.",
    };
  }
}

function keyStateUnavailableMessage(
  keyState: Exclude<KeyState, { kind: "test" }>,
): string {
  if (keyState.kind === "live_refused") {
    return "Live Stripe keys are refused: Stripe Connect onboarding runs in test mode only.";
  }

  if (keyState.kind === "missing") {
    return "Stripe Connect is not configured for this environment.";
  }

  return keyState.message;
}

type OnboardingTarget = z.infer<typeof onboardingTarget>;

function staleTarget() {
  return new ApiHttpError(
    409,
    "The payment account changed. Refresh payment accounts before continuing.",
  );
}

async function existingOpenIntent(
  client: OperationContext["sessionClient"],
  tenantId: string,
  expected: OnboardingTarget,
) {
  const { data: intent, error } = await client
    .from("payment_onboarding_intents")
    .select("id, version, created_at")
    .eq("tenant_id", tenantId)
    .eq("legal_entity_id", expected.legal_entity_id)
    .eq("livemode", PROGRAM_LIVEMODE)
    .eq("id", expected.id)
    .eq("status", "open")
    .maybeSingle();

  if (error) {
    return { data: null, error };
  }

  if (!intent || !Number.isFinite(Date.parse(intent.created_at))) {
    throw staleTarget();
  }

  return {
    data: {
      intent_id: intent.id,
      tenant_id: tenantId,
      legal_entity_id: expected.legal_entity_id,
      livemode: PROGRAM_LIVEMODE,
      version: intent.version,
      status: "open",
      provider_account_id: null,
      binding_id: null,
      binding_status: null,
      created_at: intent.created_at,
      replayed: true,
    } satisfies PaymentOnboardingIntent,
    error: null,
  };
}

async function existingBindingIntent(
  client: OperationContext["sessionClient"],
  tenantId: string,
  expected: OnboardingTarget,
  status: "pending" | "restricted",
) {
  const { data: binding, error } = await client
    .from("payment_account_bindings")
    .select("status, version, provider_account_ref, onboarding_intent_id")
    .eq("tenant_id", tenantId)
    .eq("legal_entity_id", expected.legal_entity_id)
    .eq("livemode", PROGRAM_LIVEMODE)
    .eq("id", expected.id)
    .maybeSingle();

  if (error) {
    return { data: null, error };
  }

  if (
    binding?.status !== status ||
    !binding.onboarding_intent_id ||
    !binding.provider_account_ref
  ) {
    throw staleTarget();
  }

  return {
    data: {
      intent_id: binding.onboarding_intent_id,
      tenant_id: tenantId,
      legal_entity_id: expected.legal_entity_id,
      livemode: PROGRAM_LIVEMODE,
      version: binding.version,
      status: "confirmed",
      provider_account_id: binding.provider_account_ref,
      binding_id: expected.id,
      binding_status: binding.status,
      created_at: null,
      replayed: true,
    } satisfies PaymentOnboardingIntent,
    error: null,
  };
}

async function paymentEntity(
  client: OperationContext["sessionClient"],
  tenantId: string,
  entityId: string,
  requestId: string,
) {
  const entitiesRes = await client.rpc("list_payment_legal_entities", {
    p_tenant_id: tenantId,
  });

  const parsedEntities = legalEntityRowSchema
    .array()
    .safeParse(entitiesRes.data ?? []);

  const entity = parsedEntities.success
    ? parsedEntities.data.find((row) => row.id === entityId)
    : undefined;

  if (entitiesRes.error || !entity) {
    const staffRefusal = databaseStaffRefusal(entitiesRes.error);

    if (staffRefusal) {
      return staffRefusal;
    }

    if (entitiesRes.error?.code === "42501") {
      throw entitiesRes.error;
    }

    return NextResponse.json(
      {
        error: "No legal entity with that id in this organization.",
        requestId,
      },
      { status: entitiesRes.error ? 500 : 404 },
    );
  }

  return entity;
}

export interface PaymentAccountsHandlerDeps {
  getSecretKey?: () => string | undefined;
  getConfiguredOrigin?: () => string;
  createStripe?: (secretKey: string) => StripeConnectClient;
}

export function createPaymentAccountsHandlers(
  deps: PaymentAccountsHandlerDeps = {},
) {
  const getSecretKey = deps.getSecretKey ?? (() => serverEnv.STRIPE_SECRET_KEY);

  const createStripe =
    deps.createStripe ?? ((key: string) => createStripeClient(key));

  const GET = withOperation(
    async ({ auth, sessionClient, requestId }) => {
      try {
        const keyState = readKeyState(getSecretKey());

        const readEntities = () =>
          sessionClient.rpc("list_payment_legal_entities", {
            p_tenant_id: auth.tenantId,
          });

        const [entitiesRes, cardFeeRes, bindingsRes, intentsRes, accountsRes] =
          await Promise.all([
            readEntities(),
            sessionClient.rpc("read_card_fee_setting", {
              p_tenant_id: auth.tenantId,
            }),
            readPaymentRows(
              sessionClient,
              auth.tenantId,
              "payment_account_bindings",
            ),
            readPaymentRows(
              sessionClient,
              auth.tenantId,
              "payment_onboarding_intents",
            ),
            readPaymentRows(
              sessionClient,
              auth.tenantId,
              "payment_provider_accounts",
            ),
          ]);

        const incomplete =
          bindingsRes.incomplete ||
          intentsRes.incomplete ||
          accountsRes.incomplete;

        const readError =
          entitiesRes.error ??
          cardFeeRes.error ??
          bindingsRes.error ??
          intentsRes.error ??
          accountsRes.error;

        const error =
          readError ?? (incomplete ? (await readEntities()).error : null);

        if (error) {
          const staffRefusal = databaseStaffRefusal(error);

          if (staffRefusal) {
            return staffRefusal;
          }

          const status = mapPaymentAndSourceCodeErrorStatus(error.code);

          if (status >= 500) {
            logApiError("admin.payment_accounts.list", error);
          }

          return NextResponse.json(
            {
              error: safePaymentAccountErrorMessage(
                status,
                "Failed to load payment accounts.",
              ),
              requestId,
            },
            { status },
          );
        }

        if (incomplete) {
          return NextResponse.json(
            {
              error:
                "Unable to load all payment accounts. Refresh and try again.",
              requestId,
            },
            { status: 503 },
          );
        }

        const parsedEntities = legalEntityRowSchema
          .array()
          .safeParse(entitiesRes.data ?? []);

        const parsedBindings = paymentAccountBindingRowSchema
          .array()
          .safeParse(bindingsRes.data ?? []);

        const parsedIntents = onboardingIntentRowSchema
          .array()
          .safeParse(intentsRes.data ?? []);

        const parsedAccounts = providerAccountRowSchema
          .array()
          .safeParse(accountsRes.data ?? []);

        const cardFee = cardFeeSettingOf(cardFeeRes.data, auth.tenantId);

        if (
          !cardFee ||
          !parsedEntities.success ||
          !parsedBindings.success ||
          !parsedIntents.success ||
          !parsedAccounts.success
        ) {
          return NextResponse.json(
            {
              error: "Failed to load payment accounts.",
              requestId,
            },
            { status: 500 },
          );
        }

        const bindingsByEntity = new Map<string, PaymentAccountBindingRow[]>();

        for (const binding of parsedBindings.data) {
          const list = bindingsByEntity.get(binding.legal_entity_id) ?? [];
          list.push(binding);
          bindingsByEntity.set(binding.legal_entity_id, list);
        }

        const openIntentByEntity = new Map<string, OnboardingIntentRow>();

        for (const intent of parsedIntents.data) {
          openIntentByEntity.set(intent.legal_entity_id, intent);
        }

        const legalEntities = parsedEntities.data.map((entity) => {
          const bindings = bindingsByEntity.get(entity.id) ?? [];
          bindings.sort((a, b) => b.version - a.version);

          const currentBinding =
            bindings.find((b) => b.status !== "disconnected") ??
            bindings[0] ??
            null;

          return {
            ...entity,
            currentBinding:
              currentBinding &&
              withComparison(
                currentBinding,
                parsedBindings.data,
                parsedAccounts.data,
              ),
            bindings,
            openIntent: openIntentByEntity.get(entity.id) ?? null,
          };
        });

        return NextResponse.json({
          tenantId: auth.tenantId,
          livemode: PROGRAM_LIVEMODE,
          configured: keyState.kind === "test",
          liveModeRefused: keyState.kind === "live_refused",
          cardFee,
          legalEntities,
          requestId,
        } satisfies PaymentAccountsAnswer);
      } catch (error) {
        return toErrorResponse(
          error,
          "Failed to load payment accounts.",
          requestId,
        );
      }
    },
    { capability: "payments.manage_account" },
  );

  const POST = withOperation(
    async ({ auth, request, sessionClient, requestId }) => {
      try {
        const rawBody = await ensureJsonBody(request);
        const parsed = beginOnboardingBodySchema.safeParse(rawBody);

        if (!parsed.success) {
          return NextResponse.json(
            {
              error: parsed.error.issues[0]?.message ?? "Invalid request body.",
              requestId,
            },
            { status: 400 },
          );
        }

        const keyState = readKeyState(getSecretKey());

        if (keyState.kind !== "test") {
          return NextResponse.json(
            {
              error: keyStateUnavailableMessage(keyState),
              requestId,
            },
            { status: 503 },
          );
        }

        let origin: string;

        try {
          origin = deps.getConfiguredOrigin
            ? requireConnectOrigin(deps.getConfiguredOrigin())
            : resolveAdminConfiguredOrigin();
        } catch (originError) {
          logApiError("admin.payment_accounts.origin", originError);

          return NextResponse.json(
            {
              error: "Admin origin is not configured.",
              requestId,
            },
            { status: 503 },
          );
        }

        const command = parsed.data;

        let entity;
        let intentRes;

        if ("legal_entity_id" in command) {
          intentRes = await sessionClient.rpc(
            "begin_payment_account_onboarding",
            {
              p_tenant_id: auth.tenantId,
              p_legal_entity_id: command.legal_entity_id,
              p_livemode: PROGRAM_LIVEMODE,
              p_reason: command.reason,
            },
          );
        } else {
          const { target, status } = command;

          entity = await paymentEntity(
            sessionClient,
            auth.tenantId,
            target.legal_entity_id,
            requestId,
          );

          if (entity instanceof NextResponse) {
            return entity;
          }

          const refusal = await requireFreshProof(request, auth, sessionClient);

          if (refusal) {
            return refusal;
          }

          intentRes =
            status === "open"
              ? await existingOpenIntent(sessionClient, auth.tenantId, target)
              : await existingBindingIntent(
                  sessionClient,
                  auth.tenantId,
                  target,
                  status,
                );
        }

        if (intentRes.error || intentRes.data === null) {
          const staffRefusal = databaseStaffRefusal(intentRes.error);

          if (staffRefusal) {
            return staffRefusal;
          }

          const status = mapPaymentAndSourceCodeErrorStatus(
            intentRes.error?.code,
          );

          if (status >= 500 && intentRes.error) {
            logApiError("admin.payment_accounts.onboarding", intentRes.error);
          }

          return NextResponse.json(
            {
              error: safePaymentAccountErrorMessage(
                status,
                "Failed to record the payment account onboarding intent.",
              ),
              requestId,
            },
            { status },
          );
        }

        const parsedIntent = paymentOnboardingIntentSchema.safeParse(
          intentRes.data,
        );

        if (!parsedIntent.success) {
          return NextResponse.json(
            {
              error: "Failed to record the payment account onboarding intent.",
              requestId,
            },
            { status: 500 },
          );
        }

        const intent = parsedIntent.data;

        if (
          intent.status === "confirmed" &&
          intent.binding_status === "active"
        ) {
          return NextResponse.json(
            {
              error:
                "This legal entity already holds an active payment account binding in this mode.",
              intent,
              requestId,
            },
            { status: 409 },
          );
        }

        if (
          intent.status === "open" &&
          intentOutsideProviderWindow(intent.created_at)
        ) {
          return NextResponse.json(
            {
              error:
                "This onboarding intent is older than the provider's idempotency window and was never confirmed. Ask support to reconcile it before starting again.",
              intent,
              requestId,
            },
            { status: 409 },
          );
        }

        entity ??= await paymentEntity(
          sessionClient,
          auth.tenantId,
          intent.legal_entity_id,
          requestId,
        );

        if (entity instanceof NextResponse) {
          return entity;
        }

        const stripe = createStripe(keyState.key);

        const intentRef = {
          intentId: intent.intent_id,
          livemode: intent.livemode,
        };

        const account =
          intent.status === "confirmed" && intent.provider_account_id
            ? await verifyConnectedAccountForIntent(
                stripe,
                intent.provider_account_id,
                intentRef,
              )
            : await ensureConnectedAccountForIntent(stripe, {
                ...intentRef,
                countryCode: entity.country_code,
                currency: entity.currency,
                legalName: entity.legal_name,
              });

        const link = await issueConnectedAccountLink(stripe, {
          accountId: account.id,
          origin,
        });

        return NextResponse.json(
          {
            intent,
            providerAccountId: account.id,
            onboardingUrl: link.url,
            expiresAt: link.expiresAt,
            requestId,
          } satisfies PaymentOnboardingAnswer,
          { status: intent.replayed ? 200 : 201 },
        );
      } catch (error) {
        if (error instanceof ConnectedAccountMismatchError) {
          return NextResponse.json(
            { error: error.message, requestId },
            { status: 409 },
          );
        }

        return toErrorResponse(
          error,
          "Failed to begin payment account onboarding.",
          requestId,
        );
      }
    },
    { freshProof: true, capability: "payments.manage_account" },
  );

  return { GET, POST };
}

const defaultHandlers = createPaymentAccountsHandlers();

export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
