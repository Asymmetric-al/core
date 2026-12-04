import { NextResponse } from "next/server";

import {
  adminActivateDomainBodySchema,
  adminAddDomainBodySchema,
  adminCancelAttemptBodySchema,
  adminCheckDomainBodySchema,
  adminDesignateHomeBodySchema,
  decorateDomainView,
  parseJsonBody,
  parseTenantOnboardingPayload,
  withDomainNoStore,
  type DomainRpcClient,
} from "./contract";
import {
  normalizeDomainHost,
  validateDomainHostForOnboarding,
} from "./host-validator";
import {
  verifyAndClaimAttempt,
  verifyAndRecordLiveProofs,
} from "./onboarding-service";
import {
  createDefaultDomainOnboardingPorts,
  type DomainOnboardingPorts,
} from "./ports";
import {
  databaseStaffRefusal,
  isStaffRefusal,
  staffRefusalResponse,
} from "../identity/staff-refusal";
import {
  withOperation,
  type OperationRouteContext,
} from "../shared/with-operation";

import type { DomainWorkerRpcClient } from "../identity/domains";
import type { NextRequest } from "next/server";

const SITES_CAPABILITY = "sites.manage" as const;

type RouteHandler = (
  request: NextRequest,
  routeContext?: OperationRouteContext,
) => Promise<NextResponse>;

export interface AdminDomainRouteHandlers {
  listGET: RouteHandler;
  addPOST: RouteHandler;
  checkPOST: RouteHandler;
  cancelPOST: RouteHandler;
  homePOST: RouteHandler;
  activatePOST: RouteHandler;
}

function mapCommandError(
  error: { code?: string; message?: string },
  requestId: string,
): NextResponse {
  const staffRefusal = databaseStaffRefusal(error);
  if (staffRefusal) return staffRefusal;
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
      {
        error: "You do not have permission for this domain action.",
        code: "FORBIDDEN",
        requestId,
      },
      { status: 403 },
    );
  }
  if (error.code === "P0002") {
    return NextResponse.json(
      {
        error: "Domain or verification attempt not found.",
        code: "NOT_FOUND",
        requestId,
      },
      { status: 404 },
    );
  }
  if (error.code === "22023" || error.code === "22004") {
    return NextResponse.json(
      { error: "Invalid domain settings.", code: "INVALID_INPUT", requestId },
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
        error: "This domain action cannot be completed in the current state.",
        code: "CONFLICT",
        requestId,
      },
      { status: 409 },
    );
  }
  return NextResponse.json(
    { error: "Domain request failed.", code: "INTERNAL_ERROR", requestId },
    { status: 500 },
  );
}

async function readTenantOnboarding(
  client: DomainRpcClient,
  tenantId: string,
  requestId: string,
) {
  const { data, error } = await client.rpc("read_tenant_domain_onboarding", {
    p_tenant_id: tenantId,
  });
  if (error) {
    return { ok: false as const, response: mapCommandError(error, requestId) };
  }
  const parsed = parseTenantOnboardingPayload(data);
  if (!parsed.ok) {
    return {
      ok: false as const,
      response: NextResponse.json(
        {
          error: "Could not read domain onboarding state.",
          code: "INTERNAL_ERROR",
          requestId,
        },
        { status: 500 },
      ),
    };
  }
  return { ok: true as const, data: parsed.data };
}

export async function executeAdminActivateDomain(input: {
  auth: {
    tenantId: string;
    userId: string;
    assignmentId: string | null;
  };
  host: string;
  client: DomainRpcClient;
  ports: DomainOnboardingPorts;
  env: Record<string, string | undefined>;
  requestId: string;
  workerClient?: DomainWorkerRpcClient;
}): Promise<NextResponse> {
  const hostCheck = validateDomainHostForOnboarding(input.host, input.env);
  if (!hostCheck.ok) {
    return NextResponse.json(
      {
        error: hostCheck.message,
        code: hostCheck.code,
        requestId: input.requestId,
      },
      { status: 400 },
    );
  }

  const read = await readTenantOnboarding(
    input.client,
    input.auth.tenantId,
    input.requestId,
  );
  if (!read.ok) return read.response;
  if (!read.data.onboarding_enabled) {
    return NextResponse.json(
      {
        error: "Domain onboarding is not enabled for this organization yet.",
        code: "ONBOARDING_CLOSED",
        requestId: input.requestId,
      },
      { status: 403 },
    );
  }

  const domain = read.data.domains.find((item) => item.host === hostCheck.host);
  if (!domain) {
    return NextResponse.json(
      {
        error: "Claimed domain not found.",
        code: "NOT_FOUND",
        requestId: input.requestId,
      },
      { status: 404 },
    );
  }

  const mailReady = await input.ports.authMail.isTenantMailReady(
    input.auth.tenantId,
  );
  if (!mailReady) {
    return NextResponse.json(
      {
        error:
          "Connect and authenticate this organization's own email sender before activating a domain.",
        code: "MAIL_SENDER_NOT_READY",
        requestId: input.requestId,
      },
      { status: 409 },
    );
  }

  const liveCheck = await verifyAndRecordLiveProofs({
    domain,
    actor: {
      kind: "human",
      userId: input.auth.userId,
      assignmentId: input.auth.assignmentId,
    },
    ports: input.ports,
    recheckControl: true,
    env: input.env,
    workerClient: input.workerClient,
  });
  if (!liveCheck.ok) {
    return NextResponse.json(
      {
        error: liveCheck.message,
        code: liveCheck.code,
        missingProof: liveCheck.missingProof,
        ...(liveCheck.hostingProviderVerification
          ? {
              hostingProviderVerification:
                liveCheck.hostingProviderVerification,
            }
          : {}),
        requestId: input.requestId,
      },
      { status: liveCheck.status === 503 ? 503 : 409 },
    );
  }

  const { data, error } = await input.client.rpc("activate_domain", {
    p_tenant_id: input.auth.tenantId,
    p_host: hostCheck.host,
  });
  if (error) return mapCommandError(error, input.requestId);
  return NextResponse.json(data, { status: 200 });
}

export function createAdminDomainRouteHandlers(options?: {
  ports?: DomainOnboardingPorts;
  env?: Record<string, string | undefined>;
}): AdminDomainRouteHandlers {
  const ports = options?.ports ?? createDefaultDomainOnboardingPorts();
  const getEnv = () => options?.env ?? process.env;

  const listGET = withDomainNoStore(
    withOperation(
      async ({ auth, sessionClient, requestId }) => {
        const client = sessionClient as unknown as DomainRpcClient;
        const read = await readTenantOnboarding(
          client,
          auth.tenantId,
          requestId,
        );
        if (!read.ok) return read.response;
        return NextResponse.json(
          {
            onboarding_enabled: read.data.onboarding_enabled,
            home_primary_domain: read.data.home_primary_domain,
            domains: read.data.domains.map(decorateDomainView),
            attempts: read.data.attempts,
            omitted_rows: read.data.omitted_rows,
          },
          { status: 200 },
        );
      },
      { capability: SITES_CAPABILITY },
    ),
  );

  const addPOST = withDomainNoStore(
    withOperation(
      async ({ auth, request, sessionClient, requestId }) => {
        const body = await parseJsonBody(
          request,
          adminAddDomainBodySchema,
          requestId,
        );
        if (!body.ok) return body.response;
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
        const client = sessionClient as unknown as DomainRpcClient;
        const { data, error } = await client.rpc("start_domain_verification", {
          p_tenant_id: auth.tenantId,
          p_host: hostCheck.host,
          p_site_id: body.data.siteId ?? null,
          p_surfaces: body.data.surfaces,
          p_environment: body.data.environment,
        });
        if (error) return mapCommandError(error, requestId);
        return NextResponse.json(data, { status: 201 });
      },
      { freshProof: true, capability: SITES_CAPABILITY },
    ),
  );

  const checkPOST = withDomainNoStore(
    withOperation(
      async ({ auth, request, sessionClient, requestId }) => {
        const body = await parseJsonBody(
          request,
          adminCheckDomainBodySchema,
          requestId,
        );
        if (!body.ok) return body.response;
        if (!body.data.attemptId && !body.data.host && !body.data.generation) {
          return NextResponse.json(
            {
              error: "Specify a domain or verification attempt to check.",
              code: "INVALID_INPUT",
              requestId,
            },
            { status: 400 },
          );
        }

        const client = sessionClient as unknown as DomainRpcClient;
        const read = await readTenantOnboarding(
          client,
          auth.tenantId,
          requestId,
        );
        if (!read.ok) return read.response;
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

        const attempt = body.data.attemptId
          ? read.data.attempts.find(
              (item) =>
                item.id === body.data.attemptId &&
                (host === null || item.host === host),
            )
          : host
            ? read.data.attempts.find(
                (item) =>
                  item.host === host && item.attempt_status === "pending",
              )
            : undefined;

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
              const { error } = await client.rpc(
                "touch_domain_verification_check",
                {
                  p_tenant_id: auth.tenantId,
                  p_attempt_id: attempt.id,
                },
              );
              if (!error) return { ok: true };
              if (
                error.code === "42501" &&
                "hint" in error &&
                isStaffRefusal(error.hint)
              ) {
                return {
                  ok: false,
                  status: error.hint === "SESSION_EXPIRED" ? 401 : 403,
                  code: error.hint,
                  message: "Staff verification required.",
                };
              }
              return {
                ok: false,
                status: error.code === "42501" ? 403 : 409,
                code: error.code === "42501" ? "FORBIDDEN" : "CONFLICT",
                message: "Domain verification authority check failed.",
              };
            },
          });
          if (!outcome.ok && isStaffRefusal(outcome.code))
            return staffRefusalResponse(outcome.code);
          return NextResponse.json(outcome, {
            status: outcome.ok ? 200 : outcome.status,
          });
        }

        const targetDomain = domain!;
        const outcome = await verifyAndRecordLiveProofs({
          domain: targetDomain,
          actor: {
            kind: "human",
            userId: auth.userId,
            assignmentId: auth.assignment?.assignmentId ?? null,
          },
          ports,
          env: getEnv(),
        });
        return NextResponse.json(outcome, {
          status: outcome.ok ? 200 : outcome.status,
        });
      },
      { freshProof: true, capability: SITES_CAPABILITY },
    ),
  );

  const cancelPOST = withDomainNoStore(
    withOperation(
      async ({ auth, request, sessionClient, requestId }) => {
        const body = await parseJsonBody(
          request,
          adminCancelAttemptBodySchema,
          requestId,
        );
        if (!body.ok) return body.response;
        const client = sessionClient as unknown as DomainRpcClient;
        const { data, error } = await client.rpc("cancel_domain_verification", {
          p_tenant_id: auth.tenantId,
          p_attempt_id: body.data.attemptId,
        });
        if (error) return mapCommandError(error, requestId);
        return NextResponse.json(data, { status: 200 });
      },
      { freshProof: true, capability: SITES_CAPABILITY },
    ),
  );

  const homePOST = withDomainNoStore(
    withOperation(
      async ({ auth, request, sessionClient, requestId }) => {
        const body = await parseJsonBody(
          request,
          adminDesignateHomeBodySchema,
          requestId,
        );
        if (!body.ok) return body.response;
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
        const client = sessionClient as unknown as DomainRpcClient;
        const { data, error } = await client.rpc("designate_home", {
          p_tenant_id: auth.tenantId,
          p_host: hostCheck.host,
        });
        if (error) return mapCommandError(error, requestId);
        return NextResponse.json(data, { status: 200 });
      },
      { freshProof: true, capability: SITES_CAPABILITY },
    ),
  );

  const activatePOST = withDomainNoStore(
    withOperation(
      async ({ auth, request, sessionClient, requestId }) => {
        const body = await parseJsonBody(
          request,
          adminActivateDomainBodySchema,
          requestId,
        );
        if (!body.ok) return body.response;
        const client = sessionClient as unknown as DomainRpcClient;
        return executeAdminActivateDomain({
          auth: {
            tenantId: auth.tenantId,
            userId: auth.userId,
            assignmentId: auth.assignment?.assignmentId ?? null,
          },
          host: body.data.host,
          client,
          ports,
          env: getEnv(),
          requestId,
        });
      },
      { freshProof: true, capability: SITES_CAPABILITY },
    ),
  );

  return {
    listGET,
    addPOST,
    checkPOST,
    cancelPOST,
    homePOST,
    activatePOST,
  };
}

const defaultHandlers = createAdminDomainRouteHandlers();

export const listGET = defaultHandlers.listGET;
export const addPOST = defaultHandlers.addPOST;
export const checkPOST = defaultHandlers.checkPOST;
export const cancelPOST = defaultHandlers.cancelPOST;
export const homePOST = defaultHandlers.homePOST;
export const activatePOST = defaultHandlers.activatePOST;
