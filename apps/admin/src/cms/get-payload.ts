import config from "@payload-config";
import { getPayload } from "payload";

import { isObjectValue, isString } from "../../lib/value-guards";
import {
  assertPayloadDatabaseConfiguration,
  isDirectSupabaseDatabaseHost,
  PayloadDatabaseConfigurationError,
  resolvePayloadDatabaseConfig,
} from "./payload-database-config";

let payloadPromise: ReturnType<typeof getPayload> | null = null;

export class PayloadClientInitializationError extends Error {
  readonly statusCode: number;

  constructor(
    message: string,
    options?: { cause?: unknown; statusCode?: number },
  ) {
    super(message, { cause: options?.cause });
    this.name = "PayloadClientInitializationError";
    this.statusCode = options?.statusCode ?? 503;
  }
}

function isDnsLookupFailure(cause: unknown) {
  if (!isObjectValue(cause)) {
    return false;
  }

  const code = "code" in cause && isString(cause.code) ? cause.code : null;
  const message = cause instanceof Error ? cause.message : "";

  return code === "ENOTFOUND" || message.includes("ENOTFOUND");
}

function normalizePayloadInitializationError(cause: unknown) {
  if (cause instanceof PayloadClientInitializationError) {
    return cause;
  }

  if (cause instanceof PayloadDatabaseConfigurationError) {
    return new PayloadClientInitializationError(cause.message, {
      cause,
      statusCode: cause.statusCode,
    });
  }

  const { host } = resolvePayloadDatabaseConfig();

  if (isDnsLookupFailure(cause) && isDirectSupabaseDatabaseHost(host)) {
    return new PayloadClientInitializationError(
      "Payload CMS could not initialize because this environment cannot resolve the Supabase direct database host. Supabase direct connections are IPv6-only; configure PAYLOAD_DATABASE_URI with the Supavisor session pooler connection string for IPv4-only environments.",
      { cause },
    );
  }

  return new PayloadClientInitializationError(
    "Payload CMS could not initialize its database client.",
    { cause },
  );
}

export function isPayloadClientInitializationError(
  error: unknown,
): error is PayloadClientInitializationError {
  return error instanceof PayloadClientInitializationError;
}

async function initializePayloadClient() {
  try {
    return await getPayload({ config });
  } catch (error) {
    payloadPromise = null;
    throw normalizePayloadInitializationError(error);
  }
}

export function getPayloadClient() {
  if (!payloadPromise) {
    try {
      assertPayloadDatabaseConfiguration();
    } catch (error) {
      return Promise.reject(normalizePayloadInitializationError(error));
    }

    payloadPromise = initializePayloadClient();
  }

  return payloadPromise;
}
