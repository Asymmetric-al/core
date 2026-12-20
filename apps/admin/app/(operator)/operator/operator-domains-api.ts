"use client";

import {
  domainCheckAnswerSchema,
  domainCheckRefusalSchema,
  operatorAttachmentAnswerSchema,
  operatorDomainRefusalSchema,
  operatorDomainsAnswerSchema,
  operatorFirstChallengeAnswerSchema,
} from "@asym/api/domains/operator-answers";
import { ownApiFetch } from "@asym/database/own-api";

import {
  readRoute,
  writeRouteWithRefusal,
} from "@/features/mission-control/route-answer";
import type { JsonValue } from "@/lib/value-guards";

export const ACTION_REFUSED = "Operator action failed.";

const CHECK_UNCONFIRMED =
  "Whether the check’s record was saved couldn’t be confirmed. What is stored is being read again: check it before you check again.";

export function operatorDomainsKey(tenantId: string | null) {
  return ["operator", "domains", tenantId] as const;
}

export function readOperatorDomains(tenantId: string) {
  return readRoute(
    () =>
      ownApiFetch(
        `/api/operator/domains?tenantId=${encodeURIComponent(tenantId)}`,
        {
          method: "GET",
          credentials: "same-origin",
          headers: { Accept: "application/json" },
        },
      ),
    operatorDomainsAnswerSchema,
    {
      refused: "Could not load organization domains.",
      unread:
        "The organization’s domains couldn’t be read. Select Load domains to try again.",
    },
  );
}

function post(path: string, body: JsonValue) {
  return () =>
    ownApiFetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
}

export function startFirstChallenge(body: {
  tenantId: string;
  host: string;
  siteId: string | null;
  reason: string;
}) {
  return writeRouteWithRefusal(
    post("/api/operator/domains", { ...body, surfaces: ["website"] }),
    operatorFirstChallengeAnswerSchema,
    operatorDomainRefusalSchema,
    { refused: ACTION_REFUSED },
  );
}

export function recordAttachment(body: {
  tenantId: string;
  host: string;
  reason: string;
}) {
  return writeRouteWithRefusal(
    post("/api/operator/domains/attach", body),
    operatorAttachmentAnswerSchema,
    operatorDomainRefusalSchema,
    { refused: ACTION_REFUSED },
  );
}

export function checkDomain(
  body:
    | { tenantId: string; attemptId: string; host: string }
    | { tenantId: string; host: string; generation: number },
) {
  return writeRouteWithRefusal(
    post("/api/operator/domains/check", body),
    domainCheckAnswerSchema,
    domainCheckRefusalSchema,
    { refused: ACTION_REFUSED, unknown: CHECK_UNCONFIRMED },
  );
}
