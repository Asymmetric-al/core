import { rpcArgs } from "@asym/database/types";
import type { Database } from "@asym/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";

import {
  decorateDomainView,
  findMatchingAttempt,
  homeDesignationClosed,
  operatorAttachBodySchema,
  operatorCheckBodySchema,
  operatorFenceBodySchema,
  operatorReleaseBodySchema,
  operatorReplacePrimaryBodySchema,
  operatorStartFirstBodySchema,
  parseJsonBody,
  parseOperatorOnboardingPayload,
  uuidSchema,
} from "./contract";
import {
  isBlankDomainReason,
  normalizeDomainHost,
  validateDomainHostForOnboarding,
} from "./host-validator";
import { releaseFencedDomain } from "./lifecycle-service";
import {
  verifyAndClaimAttempt,
  verifyAndRecordLiveProofs,
} from "./onboarding-service";
import {
  operatorAttachmentAnswerSchema,
  operatorFirstChallengeAnswerSchema,
} from "./operator-answers";
import { createDefaultDomainOnboardingPorts } from "./ports";
import type { DomainOnboardingPorts } from "./ports";
import { replaceSitePrimary } from "./primary-replacement";
import { withOperatorOperation } from "../shared/with-operator-operation";

import type {
  DomainCheckAnswer,
  OperatorAttachmentAnswer,
  OperatorDomainsAnswer,
  OperatorFirstChallengeAnswer,
} from "./operator-answers";
import type { NextRequest } from "next/server";

type OperatorRouteHandler = (request: NextRequest) => Promise<NextResponse>;

export interface OperatorDomainRouteHandlers {
  readGET: OperatorRouteHandler;
  startFirstPOST: OperatorRouteHandler;
  attachPOST: OperatorRouteHandler;
  checkPOST: OperatorRouteHandler;
  designateFirstHomePOST: OperatorRouteHandler;
  fencePOST: OperatorRouteHandler;
  replacePOST: OperatorRouteHandler;
  releasePOST: OperatorRouteHandler;
}

function mapOperatorCommandError(
  error: { code?: string; message?: string },
  requestId: string,
): NextResponse {
  if (error.code === "42501") {
    if (error.message?.includes("domain onboarding is not enabled")) {
      return NextResponse.json(
        {
          error: "Domain onboarding is not enabled for this organization yet.",
          code: "ONBOARDING_CLOSED",
          requestId,
        },
        { status: 403 },
      );
    }

    return NextResponse.json(
      { error: "Operator permission denied.", code: "FORBIDDEN", requestId },
      { status: 403 },
    );
  }

  if (error.code === "P0002") {
    return NextResponse.json(
      {
        error: "Organization or domain not found.",
        code: "NOT_FOUND",
        requestId,
      },
      { status: 404 },
    );
  }

  if (error.code === "22023" || error.code === "22004") {
    return NextResponse.json(
      { error: "Invalid domain request.", code: "INVALID_INPUT", requestId },
      { status: 400 },
    );
  }

  if (
    error.code === "23505" ||
    error.code === "23514" ||
    error.code === "55000"
  ) {
    return NextResponse.json(
      {
        error:
          "This operator domain action cannot be completed in the current state.",
        code: "CONFLICT",
        requestId,
      },
      { status: 409 },
    );
  }

  return NextResponse.json(
    {
      error: "Operator domain request failed.",
      code: "INTERNAL_ERROR",
      requestId,
    },
    { status: 500 },
  );
}

async function readOperatorOnboarding(
  client: SupabaseClient<Database>,
  tenantId: string,
  requestId: string,
) {
  const { data, error } = await client.rpc("read_operator_domain_onboarding", {
    p_tenant_id: tenantId,
  });

  if (error) {
    return {
      ok: false as const,
      response: mapOperatorCommandError(error, requestId),
    };
  }

  const parsed = parseOperatorOnboardingPayload(data);

  if (!parsed.ok) {
    return {
      ok: false as const,
      response: NextResponse.json(
        {
          error: "Could not read operator domain onboarding state.",
          code: "INTERNAL_ERROR",
          requestId,
        },
        { status: 500 },
      ),
    };
  }

  return { ok: true as const, data: parsed.data };
}

export function createOperatorDomainRouteHandlers(options?: {
  ports?: DomainOnboardingPorts;
  env?: Record<string, string | undefined>;
}): OperatorDomainRouteHandlers {
  const ports = options?.ports ?? createDefaultDomainOnboardingPorts();
  const getEnv = () => options?.env ?? process.env;

  const readGET = withOperatorOperation(
    async ({ request, sessionClient, requestId }) => {
      const tenantId = request.nextUrl.searchParams.get("tenantId") ?? "";
      const parsedId = uuidSchema.safeParse(tenantId);

      if (!parsedId.success) {
        return NextResponse.json(
          {
            error: "A valid tenantId query parameter is required.",
            code: "INVALID_INPUT",
            requestId,
          },
          { status: 400 },
        );
      }

      const read = await readOperatorOnboarding(
        sessionClient,
        parsedId.data,
        requestId,
      );

      if (!read.ok) {
        return read.response;
      }

      return NextResponse.json(
        {
          onboarding_enabled: read.data.onboarding_enabled,
          tenant_status: read.data.tenant_status,
          home_primary_domain: read.data.home_primary_domain,
          sites: read.data.sites,
          domains: read.data.domains.map(decorateDomainView),
          attempts: read.data.attempts,
          omitted_rows: read.data.omitted_rows,
        } satisfies OperatorDomainsAnswer,
        { status: 200 },
      );
    },
    { getEnv },
  );

  const startFirstPOST = withOperatorOperation(
    async ({ request, sessionClient, requestId }) => {
      const body = await parseJsonBody(
        request,
        operatorStartFirstBodySchema,
        requestId,
      );

      if (!body.ok) {
        return body.response;
      }

      if (isBlankDomainReason(body.data.reason)) {
        return NextResponse.json(
          {
            error: "A non-blank reason is required.",
            code: "INVALID_REASON",
            requestId,
          },
          { status: 400 },
        );
      }

      const hostCheck = validateDomainHostForOnboarding(
        body.data.host,
        getEnv(),
      );

      if (!hostCheck.ok) {
        return NextResponse.json(
          { error: hostCheck.message, code: hostCheck.code, requestId },
          { status: 400 },
        );
      }

      const { data, error } = await sessionClient.rpc(
        "start_first_domain_verification",
        rpcArgs("start_first_domain_verification", {
          p_tenant_id: body.data.tenantId,
          p_host: hostCheck.host,
          p_site_id: body.data.siteId ?? null,
          p_surfaces: [...body.data.surfaces],
          p_environment: body.data.environment,
          p_reason: body.data.reason,
        }),
      );

      if (error) {
        return mapOperatorCommandError(error, requestId);
      }

      const parsed = operatorFirstChallengeAnswerSchema.safeParse(data);

      if (!parsed.success) {
        return NextResponse.json(
          {
            error: "Operator domain request failed.",
            code: "INTERNAL_ERROR",
            requestId,
          },
          { status: 500 },
        );
      }

      return NextResponse.json(
        parsed.data satisfies OperatorFirstChallengeAnswer,
        { status: 201 },
      );
    },
    { getEnv },
  );

  const attachPOST = withOperatorOperation(
    async ({ request, sessionClient, requestId }) => {
      const body = await parseJsonBody(
        request,
        operatorAttachBodySchema,
        requestId,
      );

      if (!body.ok) {
        return body.response;
      }

      if (isBlankDomainReason(body.data.reason)) {
        return NextResponse.json(
          {
            error: "A non-blank reason is required.",
            code: "INVALID_REASON",
            requestId,
          },
          { status: 400 },
        );
      }

      const hostCheck = validateDomainHostForOnboarding(
        body.data.host,
        getEnv(),
      );

      if (!hostCheck.ok) {
        return NextResponse.json(
          { error: hostCheck.message, code: hostCheck.code, requestId },
          { status: 400 },
        );
      }

      const { data, error } = await sessionClient.rpc(
        "record_domain_attachment",
        {
          p_tenant_id: body.data.tenantId,
          p_host: hostCheck.host,
          p_reason: body.data.reason,
        },
      );

      if (error) {
        return mapOperatorCommandError(error, requestId);
      }

      const parsed = operatorAttachmentAnswerSchema.safeParse({ domain: data });

      if (!parsed.success) {
        return NextResponse.json(
          {
            error: "Operator domain request failed.",
            code: "INTERNAL_ERROR",
            requestId,
          },
          { status: 500 },
        );
      }

      return NextResponse.json(parsed.data satisfies OperatorAttachmentAnswer, {
        status: 200,
      });
    },
    { getEnv },
  );

  const checkPOST = withOperatorOperation(
    async ({ operatorId, request, sessionClient, requestId }) => {
      const body = await parseJsonBody(
        request,
        operatorCheckBodySchema,
        requestId,
      );

      if (!body.ok) {
        return body.response;
      }

      if (
        !body.data.attemptId &&
        !body.data.host &&
        body.data.generation === undefined
      ) {
        return NextResponse.json(
          {
            error: "Specify a domain or verification attempt to check.",
            code: "INVALID_INPUT",
            requestId,
          },
          { status: 400 },
        );
      }

      const read = await readOperatorOnboarding(
        sessionClient,
        body.data.tenantId,
        requestId,
      );

      if (!read.ok) {
        return read.response;
      }

      if (!read.data.onboarding_enabled) {
        return NextResponse.json(
          {
            error:
              "Domain onboarding is not enabled for this organization yet.",
            code: "ONBOARDING_CLOSED",
            requestId,
          },
          { status: 403 },
        );
      }

      const normalizedHost = body.data.host
        ? normalizeDomainHost(body.data.host)
        : null;

      if (normalizedHost && !normalizedHost.ok) {
        return NextResponse.json(
          {
            error: normalizedHost.message,
            code: normalizedHost.code,
            requestId,
          },
          { status: 400 },
        );
      }

      const host = normalizedHost?.ok ? normalizedHost.host : null;

      const attempt = findMatchingAttempt(
        read.data.attempts,
        body.data.attemptId,
        host,
      );

      const domain = read.data.domains.find((item) => {
        if (
          body.data.generation !== undefined &&
          item.generation !== body.data.generation
        ) {
          return false;
        }

        if (host !== null && item.host !== host) {
          return false;
        }

        return host !== null || body.data.generation !== undefined;
      });

      if (!attempt && !domain) {
        return NextResponse.json(
          {
            error: "Domain or verification attempt not found.",
            code: "NOT_FOUND",
            requestId,
          },
          { status: 404 },
        );
      }

      if (attempt && !domain) {
        const attemptHostCheck = validateDomainHostForOnboarding(
          attempt.host,
          getEnv(),
        );

        if (!attemptHostCheck.ok) {
          return NextResponse.json(
            {
              error: attemptHostCheck.message,
              code: attemptHostCheck.code,
              requestId,
            },
            { status: 400 },
          );
        }

        const outcome = await verifyAndClaimAttempt({
          attempt,
          ports,
          touchCheck: async () => {
            const { error } = await sessionClient.rpc(
              "touch_operator_domain_verification_check",
              {
                p_tenant_id: body.data.tenantId,
                p_attempt_id: attempt.id,
              },
            );

            if (!error) {
              return { ok: true };
            }

            return {
              ok: false,
              status: error.code === "42501" ? 403 : 409,
              code: error.code === "42501" ? "FORBIDDEN" : "CONFLICT",
              message: "Operator verification authority check failed.",
            };
          },
        });

        return NextResponse.json(outcome satisfies DomainCheckAnswer, {
          status: outcome.ok ? 200 : outcome.status,
        });
      }

      if (!domain) {
        return NextResponse.json(
          {
            error: "Domain or verification attempt not found.",
            code: "NOT_FOUND",
            requestId,
          },
          { status: 404 },
        );
      }

      const outcome = await verifyAndRecordLiveProofs({
        domain,
        actor: {
          kind: "operator",
          userId: operatorId,
          assignmentId: null,
        },
        ports,
        env: getEnv(),
      });

      return NextResponse.json(outcome satisfies DomainCheckAnswer, {
        status: outcome.ok ? 200 : outcome.status,
      });
    },
    { getEnv },
  );

  const designateFirstHomePOST = withOperatorOperation(
    async ({ requestId }) => homeDesignationClosed(requestId),
    { getEnv },
  );

  const fencePOST = withOperatorOperation(
    async ({ request, sessionClient, requestId }) => {
      const body = await parseJsonBody(
        request,
        operatorFenceBodySchema,
        requestId,
      );

      if (!body.ok) {
        return body.response;
      }

      const host = normalizeDomainHost(body.data.host);

      if (!host.ok) {
        return NextResponse.json(
          { error: host.message, code: host.code, requestId },
          { status: 400 },
        );
      }

      const { data, error } = await sessionClient.rpc(
        "operator_fence_site_domain",
        {
          p_tenant_id: body.data.tenantId,
          p_host: host.host,
          p_generation: body.data.generation,
          p_kind: body.data.kind,
          p_reason: body.data.reason,
        },
      );

      return error
        ? mapOperatorCommandError(error, requestId)
        : NextResponse.json(data, { status: 200 });
    },
    { getEnv },
  );

  const replacePOST = withOperatorOperation(
    async ({ operatorId, request, sessionClient, requestId }) => {
      const body = await parseJsonBody(
        request,
        operatorReplacePrimaryBodySchema,
        requestId,
      );

      if (!body.ok) {
        return body.response;
      }

      const read = await readOperatorOnboarding(
        sessionClient,
        body.data.tenantId,
        requestId,
      );

      if (!read.ok) {
        return read.response;
      }

      return await replaceSitePrimary({
        tenantId: body.data.tenantId,
        onboarding: read.data,
        body: body.data,
        actor: { kind: "operator", userId: operatorId, assignmentId: null },
        ports,
        env: getEnv(),
        requestId,
        command: (args) =>
          sessionClient.rpc("operator_replace_site_primary_domain", args),
        mapError: mapOperatorCommandError,
      });
    },
    { getEnv },
  );

  const releasePOST = withOperatorOperation(
    async ({ request, sessionClient, requestId }) => {
      const body = await parseJsonBody(
        request,
        operatorReleaseBodySchema,
        requestId,
      );

      if (!body.ok) {
        return body.response;
      }

      const host = normalizeDomainHost(body.data.host);

      if (!host.ok) {
        return NextResponse.json(
          { error: host.message, code: host.code, requestId },
          { status: 400 },
        );
      }

      const read = await readOperatorOnboarding(
        sessionClient,
        body.data.tenantId,
        requestId,
      );

      if (!read.ok) {
        return read.response;
      }

      const domain = read.data.domains.find(
        (item) =>
          item.host === host.host && item.generation === body.data.generation,
      );

      if (!domain) {
        return mapOperatorCommandError({ code: "P0002" }, requestId);
      }

      const outcome = await releaseFencedDomain({
        client: sessionClient,
        tenantId: body.data.tenantId,
        domain,
        reason: body.data.reason,
        ports,
        env: getEnv(),
      });

      if (outcome.ok) {
        return NextResponse.json(
          { released: outcome.released },
          { status: 200 },
        );
      }

      if ("commandError" in outcome) {
        return mapOperatorCommandError(outcome.commandError, requestId);
      }

      return NextResponse.json(
        { error: outcome.message, code: outcome.code, requestId },
        { status: outcome.status },
      );
    },
    { getEnv },
  );

  return {
    readGET,
    startFirstPOST,
    attachPOST,
    checkPOST,
    designateFirstHomePOST,
    fencePOST,
    replacePOST,
    releasePOST,
  };
}

const defaultHandlers = createOperatorDomainRouteHandlers();

export const readGET = defaultHandlers.readGET;
export const startFirstPOST = defaultHandlers.startFirstPOST;
export const attachPOST = defaultHandlers.attachPOST;
export const checkPOST = defaultHandlers.checkPOST;
export const designateFirstHomePOST = defaultHandlers.designateFirstHomePOST;
export const fencePOST = defaultHandlers.fencePOST;
export const replacePOST = defaultHandlers.replacePOST;
export const releasePOST = defaultHandlers.releasePOST;
