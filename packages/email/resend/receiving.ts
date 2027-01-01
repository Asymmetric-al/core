import { z } from "zod";

import { HTTP_STATUS, RESEND_LIMITS } from "../constants";
import { normalizeDomain } from "../mailbox";
import { extractResendErrorDetails } from "./errors";
import { asIdString, asString, extractRows } from "./json";
import type { JsonRecord } from "./json";
import { collectResendPages } from "./pagination";
import { createResendClientInstance } from "./sdk";

import type { GetDomainResponse, Resend } from "resend";

export type ReceivingReadFailure =
  | "key_refused"
  | "key_sends_only"
  | "unavailable";

export interface ReceivingRecord {
  type: "MX";
  name: string;
  value: string;
  priority: number | null;
  status: string;
}

export interface ReceivingDomain {
  name: string;
  state: "ready" | "pending" | "failed";
  server: string | null;
  records: ReceivingRecord[];
}

export type ReceivingDomainAnswer =
  | { outcome: "read"; domain: ReceivingDomain }
  | { outcome: "missing" | "not_receiving" | ReceivingReadFailure };

const RECEIVING_LABEL = /^receiving(?: mx)?$/iu;
const LOST = new Set(["failed", "temporary_failure"]);

export const providerId: z.ZodString = z.string().regex(/^[\w-]{1,128}$/);

const receivingRecord = z.object({
  type: z.literal("MX"),
  name: z.string().max(253),
  value: z.string().min(1).max(254),
  priority: z.number().int().min(0).max(65_535).nullable().default(null),
  status: z.string().min(1).max(64),
});

const domainList = z.object({
  has_more: z.boolean(),
  data: z.array(z.looseObject({ id: z.string(), name: z.string() })),
});

const domainDetails = z.object({
  id: z.string(),
  name: z.string(),
  capabilities: z.object({ receiving: z.enum(["enabled", "disabled"]) }),
  records: z.array(z.looseObject({ record: z.string() })).max(100),
});

export function failureOf(cause: unknown): ReceivingReadFailure {
  const { name, statusCode } = extractResendErrorDetails(cause);

  if (!name || name === "application_error") {
    return "unavailable";
  }

  if (statusCode === HTTP_STATUS.UNAUTHORIZED) {
    return name === "restricted_api_key" ? "key_sends_only" : "key_refused";
  }

  return statusCode === HTTP_STATUS.FORBIDDEN ? "key_refused" : "unavailable";
}

export const providerMoment: z.ZodType<string, string> = z
  .string()
  .transform((value) => Date.parse(value))
  .pipe(z.number().nonnegative())
  .transform((at) => new Date(Math.min(at, Date.now())).toISOString());

const nameOf = (row: JsonRecord) => normalizeDomain(asString(row.name) ?? "");

function stateOf(records: ReceivingRecord[]) {
  if (records.every(({ status }) => status === "verified")) {
    return "ready";
  }

  return records.some(({ status }) => LOST.has(status)) ? "failed" : "pending";
}

function serverOf(records: ReceivingRecord[]) {
  const [server = null, ...others] = new Set(
    records.map(({ value }) => normalizeDomain(value.replace(/\.$/u, ""))),
  );

  return others.length === 0 ? server : null;
}

function describeDomain(
  answer: GetDomainResponse["data"],
  id: string,
  name: string,
): ReceivingDomainAnswer {
  const details = domainDetails.safeParse(answer);

  if (
    !details.success ||
    details.data.id !== id ||
    normalizeDomain(details.data.name) !== name
  ) {
    return { outcome: "unavailable" };
  }

  if (details.data.capabilities.receiving === "disabled") {
    return { outcome: "not_receiving" };
  }

  const records = z
    .array(receivingRecord)
    .min(1)
    .safeParse(
      details.data.records.filter(({ record }) => RECEIVING_LABEL.test(record)),
    );

  return records.success
    ? {
        outcome: "read",
        domain: {
          name,
          state: stateOf(records.data),
          server: serverOf(records.data),
          records: records.data,
        },
      }
    : { outcome: "unavailable" };
}

export async function readListedDomain(
  domains: Resend["domains"],
  id: string,
  name: string,
  signal: AbortSignal,
): Promise<ReceivingDomainAnswer> {
  const answer = await domains.get(id, { signal });

  if (answer.error) {
    return {
      outcome:
        answer.error.name === "not_found" ? "missing" : failureOf(answer.error),
    };
  }

  return describeDomain(answer.data, id, name);
}

export async function readReceivingDomain(
  apiKey: string,
  name: string,
): Promise<ReceivingDomainAnswer> {
  const { domains } = createResendClientInstance(apiKey);
  const signal = AbortSignal.timeout(RESEND_LIMITS.requestTimeoutMs);
  const isWanted = (row: JsonRecord) => nameOf(row) === name;

  const listed = await collectResendPages({
    fetchPage: async (cursor) => {
      const page = await domains.list(cursor, { signal });

      return domainList.safeParse(page.data).success
        ? page
        : { data: null, error: page.error };
    },
    rowsOf: (data) => extractRows(data),
    idOf: (row) => asIdString(row.id),
    maxPages: RESEND_LIMITS.maxDomainListPages,
    reachedEnd: (rows) => rows.some(isWanted),
  });

  if (listed.error) {
    return { outcome: failureOf(listed.error) };
  }

  const row = listed.rows.find(isWanted);

  if (!row) {
    return { outcome: listed.complete ? "missing" : "unavailable" };
  }

  const id = providerId.safeParse(row.id);

  return id.success
    ? await readListedDomain(domains, id.data, name, signal)
    : { outcome: "unavailable" };
}
