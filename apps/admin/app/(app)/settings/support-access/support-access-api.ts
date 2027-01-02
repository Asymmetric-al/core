import {
  supportAccessEndedSchema,
  tenantSupportAccessSchema,
} from "@asym/api/admin/operator-support/contract";
import type {
  SupportResource,
  SupportVisit,
} from "@asym/api/admin/operator-support/contract";
import { ownApiFetch } from "@asym/database/own-api";

import {
  readRoute,
  unreadAnswer,
  writeRoute,
} from "@/features/mission-control/route-answer";

export const SUPPORT_ACCESS_QUERY_KEY = ["admin", "support-access"] as const;

const PATH = "/api/admin/support-access";
const LONGEST_WAIT = 30_000;

export const loadSupportAccess = (signal?: AbortSignal) =>
  readRoute(() => ownApiFetch(PATH, { signal }), tenantSupportAccessSchema, {
    refused: "Support access couldn’t be read.",
    unread: unreadAnswer("Support access"),
  });

export const endSupportAccess = (grantId: string) =>
  writeRoute(
    () =>
      ownApiFetch(`${PATH}/${encodeURIComponent(grantId)}/end`, {
        method: "POST",
      }),
    supportAccessEndedSchema,
    { refused: "Support access couldn’t be ended." },
  );

export function nextReadIn(
  visits: readonly SupportVisit[] | undefined,
  now = Date.now(),
) {
  const ends = (visits ?? [])
    .filter(({ state }) => state === "open")
    .map(({ expiresAt }) => Date.parse(expiresAt) - now + 1000);

  return Math.max(1000, Math.min(LONGEST_WAIT, ...ends));
}

export const SCOPE_WORDS: Readonly<Record<SupportResource, string>> = {
  "approval-settings": "Your approval settings for refunds and corrections",
  funds: "Your organization’s own funds, never a missionary’s",
  "giving-source-codes": "Giving source codes",
  "legal-entities": "Legal entities",
  "posted-gifts": "Posted gifts, without who gave them",
  "receipt-deliveries":
    "Whether receipt emails were sent, without who they went to",
  "receipt-settings": "Your receipt delivery settings",
};

export const operatorName = ({ operatorName: name }: SupportVisit) =>
  name ?? "An Asym operator";
