import { isObjectValue } from "../../lib/value-guards";
import {
  payloadSessionRoleIssueCodeOf,
  requirePayloadRuntimeSession,
} from "./payload-database-config";

import type {
  PayloadDatabaseSessionClient,
  PayloadSessionRoleIssueCode,
} from "./payload-database-config";

export type PayloadPoolVerdict =
  | "runtime"
  | "refused"
  | "unchecked"
  | "unavailable";

type PooledSession = PayloadDatabaseSessionClient & {
  release: (destroy?: boolean) => void;
};

export type PayloadSessionPool = {
  connect: () => Promise<PooledSession>;
};

const VERDICT_OF_ISSUE: Record<
  PayloadSessionRoleIssueCode,
  PayloadPoolVerdict
> = {
  "non-runtime-session-role": "refused",
  "session-role-query-failed": "unchecked",
  "session-role-query-timeout": "unchecked",
};

function verdictOf(cause: unknown, otherwise: PayloadPoolVerdict) {
  const code = payloadSessionRoleIssueCodeOf(cause);

  return code ? VERDICT_OF_ISSUE[code] : otherwise;
}

function isPayloadSessionPool(value: unknown): value is PayloadSessionPool {
  return (
    typeof value === "object" &&
    value !== null &&
    "connect" in value &&
    typeof value.connect === "function"
  );
}

interface PoolClient {
  readonly db: object;
}

function readDbPool(db: PoolClient["db"]): PayloadSessionPool | undefined {
  if (!isObjectValue(db) || !("pool" in db)) {
    return undefined;
  }

  return isPayloadSessionPool(db.pool) ? db.pool : undefined;
}

export async function readPayloadPoolVerdict(
  pool: PayloadSessionPool,
): Promise<PayloadPoolVerdict> {
  let session: PooledSession;

  try {
    session = await pool.connect();
  } catch (error) {
    return verdictOf(error, "unavailable");
  }

  try {
    await requirePayloadRuntimeSession(session);
  } catch (error) {
    session.release(true);

    return verdictOf(error, "unchecked");
  }

  session.release();

  return "runtime";
}

export function createAdminPayloadPoolVerdict(
  getPayloadClient: () => Promise<PoolClient>,
) {
  return async (): Promise<PayloadPoolVerdict> => {
    let pool: PayloadSessionPool | undefined;

    try {
      const payload = await getPayloadClient();
      pool = readDbPool(payload.db);
    } catch (error) {
      return verdictOf(error, "unavailable");
    }

    return pool ? await readPayloadPoolVerdict(pool) : "unavailable";
  };
}

export const readAdminPayloadPoolVerdict = createAdminPayloadPoolVerdict(
  async () => {
    const { getPayloadClient } = await import("./get-payload");

    return await getPayloadClient();
  },
);
