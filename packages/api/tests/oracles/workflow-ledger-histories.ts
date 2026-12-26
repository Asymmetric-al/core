import { isDeepStrictEqual } from "node:util";

import * as fc from "fast-check";

import type { InboxFault } from "./workflow-ledger-table";

export type TenantIndex = 0 | 1;

export const payloads = [
  "empty",
  "routing",
  "emailBody",
  "renderedHtml",
  "clientSecret",
  "bankAccount",
  "attachmentBytes",
  "document",
  "rawPayload",
  "accessToken",
  "password",
  "credential",
  "signature",
  "raw",
  "iban",
  "routingNumber",
  "accountNumber",
  "card",
  "ssn",
  "nestedRecord",
  "crmList",
  "longValue",
  "manyKeys",
  "longKey",
  "emptyKey",
  "signedAttachment",
  "signedUrl",
  "presignedLink",
  "signedDownloadUrl",
  "paymentInternals",
  "fullRecordArray",
] as const;

export type Payload = (typeof payloads)[number];

export type Send = "accept" | "refuse" | "throw";

export type Under = "refuse" | "park";

export type Request = {
  kind: "request";
  rivalDelivers?: boolean;
  preexisting?: boolean;
  resumeMessageId?: string;
  receiptBinding?: {
    giftId: string;
    decision: { intent: string; receiptReason: string };
  };
  storedOnly?: "disabled" | "future";
  fault?: "insert" | "read" | "update";
  area?: "donations";
  tenant: number;
  key: number;
  payload: Payload;
  variant: number;
  send: Send;
  rival?: { refusals: number; parks: boolean; under?: Under[] };
};

export type RetryFault = "list" | "lookup" | "claim" | "end" | "reschedule";

export type RetryArrival = "exhausted" | "stranded" | "held" | "delivered";

export type Scan = {
  limit?: 1;
  rivalDeliveryTenant?: number;
  when: "current" | "due";
  fault?: "read" | "deadLetter";
  omitDeadLetterCount?: boolean;
  kind: "scan";
  budget: number;
  held: number;
  delay: number;
  send: Send;
  releaseRefused?: TenantIndex[];
  claimsTakenOver?: TenantIndex[];
  messages?: number;
  deferred?: number;
  inboxFault?: InboxFault;
  retries?: RetryArrival[];
  retryFault?: RetryFault;
};

export type Command = Request | Scan;

export type History = Command[];

export const request = (
  tenant = 0,
  key = 0,
  send: Send = "accept",
  payload: Payload = "routing",
  variant = 0,
): Request => ({ kind: "request", tenant, key, send, payload, variant });

export const scan = (
  budget = 3,
  send: Send = "accept",
  held = -1,
  delay = 0,
): Scan => ({ kind: "scan", when: "due", budget, send, held, delay });

export const sendChoice = fc.constantFrom<Send>("accept", "refuse", "throw");

const requestFields = {
  kind: fc.constant("request" as const),
  tenant: fc.integer({ min: 0, max: 1 }),
  key: fc.integer({ min: 0, max: 2 }),
  send: sendChoice,
  payload: fc.constantFrom(...payloads),
  variant: fc.integer({ min: 0, max: 2 }),
} as const;

const faults = fc.constantFrom<NonNullable<Request["fault"]>>(
  "insert",
  "read",
  "update",
);

const rivals = fc.record(
  {
    refusals: fc.integer({ min: 1, max: 4 }),
    parks: fc.boolean(),
    under: fc.array(fc.constantFrom<Under>("refuse", "park"), {
      minLength: 1,
      maxLength: 6,
    }),
  },
  { requiredKeys: ["refusals", "parks"] },
);

const requests: fc.Arbitrary<Request> = fc.oneof(
  fc.record(requestFields),
  fc.record({
    ...requestFields,
    send: fc.constant("refuse" as const),
    rivalDelivers: fc.constant(true),
  }),
  fc.record({ ...requestFields, fault: faults }),
  fc.record({ ...requestFields, rival: rivals }),
  fc.record({ ...requestFields, fault: faults, rival: rivals }),
);

export const scans: fc.Arbitrary<Scan> = fc.record({
  when: fc.constantFrom("current", "due"),
  kind: fc.constant("scan"),
  budget: fc.integer({ min: 1, max: 4 }),
  send: sendChoice,
  held: fc.integer({ min: -1, max: 1 }),
  delay: fc.integer({ min: 0, max: 60_000 }),
});

const retries = (base: Request): History => [
  { ...base, payload: "routing", send: "refuse" },
  scan(1),
  { ...base, payload: "empty", send: "accept" },
];

function retrySource(history: unknown): Request {
  const first: unknown = Array.isArray(history) ? history[0] : undefined;

  if (
    !requests.canShrinkWithoutContext(first) ||
    !isDeepStrictEqual(retries(first), history)
  ) {
    throw new TypeError("Expected the exact refusal, scan and retry history");
  }

  return first;
}

export const histories: fc.Arbitrary<History> = fc.oneof(
  fc.array(fc.oneof(requests, scans), { minLength: 1, maxLength: 12 }),
  // oxlint-disable-next-line unicorn/no-array-method-this-argument -- fast-check needs the inverse mapping to shrink a saved retry history AL-2728
  requests.map(retries, retrySource),
  requests.map((base) => [
    request(base.tenant, base.key, "accept", "routing", base.variant),
    request(base.tenant, base.key, "refuse", "emailBody"),
  ]),
);
