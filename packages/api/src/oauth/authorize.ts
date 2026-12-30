import "server-only";

import { randomUUID } from "node:crypto";

import { getSignedInAssignments } from "@asym/auth/context";
import {
  buildTenantPrefix,
  withTenantAddress,
} from "@asym/auth/tenant-address";
import { lookUpVerifiedName } from "@asym/auth/verified-name";

import { parseAuthorizeRequest } from "../agent-access";
import { agentConnectionsIssuer } from "../agent-access/connections-open";
import { refuseUnlessCoreName } from "../auth/core-name-only";
import { doorwayResponse } from "../auth/doorway-page";
import { logApiError } from "../shared/http-errors";

const OFF = {
  title: "Programs can't be connected here",
  message: "Connecting programs is switched off.",
} as const;

const INCOMPLETE = {
  title: "This link isn't complete",
  message:
    "Core can't tell which program sent you here. Go back to the program and start again there.",
} as const;

const REFUSED = {
  title: "This address can't be connected with your account",
  message:
    "Check the organization's address in the program. If it is right, ask an administrator of that organization to connect the program.",
} as const;

const UNAVAILABLE = {
  title: "Core can't check this right now",
  message: "Wait a moment, then load this page again.",
} as const;

export const CONNECT_PAGE = "/settings/agents/connect";

export const REQUEST_FIELD = "core_request";

type Destination =
  | { readonly kind: "organization"; readonly tenantId: string }
  | { readonly kind: "refused" }
  | { readonly kind: "unavailable" };

export interface AuthorizePorts {
  readonly lookUpName: typeof lookUpVerifiedName;
  readonly readPerson: typeof getSignedInAssignments;
}

const PORTS: AuthorizePorts = {
  lookUpName: lookUpVerifiedName,
  readPerson: getSignedInAssignments,
};

async function destinationFor(
  host: string,
  { lookUpName, readPerson }: AuthorizePorts,
): Promise<Destination> {
  const [name, person] = await Promise.all([
    lookUpName(host, "website"),
    readPerson(),
  ]);

  if (name.kind === "unavailable" || person.kind === "unavailable") {
    return { kind: "unavailable" };
  }

  return name.kind === "admitted" &&
    person.kind === "signed_in" &&
    person.assignments.some(
      ({ tenantId, membershipRole }) =>
        tenantId === name.tenantId && membershipRole === "staff",
    )
    ? { kind: "organization", tenantId: name.tenantId }
    : { kind: "refused" };
}

async function answer(
  search: string,
  ports: AuthorizePorts,
): Promise<Response> {
  const query = new URLSearchParams(search);
  query.delete(REQUEST_FIELD);
  const parsed = parseAuthorizeRequest(query.toString());

  if (!parsed.ok) {
    return doorwayResponse(INCOMPLETE, { status: 400 });
  }

  const destination = await destinationFor(parsed.asked.host, ports);

  if (destination.kind !== "organization") {
    return destination.kind === "unavailable"
      ? doorwayResponse(UNAVAILABLE, { status: 503 })
      : doorwayResponse(REFUSED, { status: 403 });
  }

  query.set(REQUEST_FIELD, randomUUID());

  return new Response(null, {
    status: 303,
    headers: {
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      Location: withTenantAddress(
        buildTenantPrefix(destination.tenantId, null),
        `${CONNECT_PAGE}?${query.toString()}`,
      ),
    },
  });
}

export async function answerAuthorizeRequest(
  request: Request,
  ports = PORTS,
): Promise<Response> {
  const refused = refuseUnlessCoreName(request);

  if (refused) {
    return refused;
  }

  if (agentConnectionsIssuer() === null) {
    return doorwayResponse(OFF, { status: 404 });
  }

  try {
    return await answer(new URL(request.url).search, ports);
  } catch (error) {
    logApiError("oauth.authorize", error);

    return doorwayResponse(UNAVAILABLE, { status: 503 });
  }
}

export function GET(request: Request): Promise<Response> {
  return answerAuthorizeRequest(request);
}
