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

function verdictOf(error: unknown, otherwise: PayloadPoolVerdict) {
  const code = payloadSessionRoleIssueCodeOf(error);

  return code ? VERDICT_OF_ISSUE[code] : otherwise;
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

export async function readAdminPayloadPoolVerdict(): Promise<PayloadPoolVerdict> {
  let pool: PayloadSessionPool | undefined;

  try {
    const { getPayloadClient } = await import("./get-payload");
    const payload = await getPayloadClient();
    pool = (payload.db as unknown as { pool?: PayloadSessionPool }).pool;
  } catch (error) {
    return verdictOf(error, "unavailable");
  }

  return pool ? await readPayloadPoolVerdict(pool) : "unavailable";
}
