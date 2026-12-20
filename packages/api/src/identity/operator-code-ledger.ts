import { getAdminClient } from "@asym/database/supabase/admin";

const REFUSED_CODE = "operator_mfa_code_refused";
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const OPERATOR_CODES_PER_HOUR = 10;
export const OPERATOR_CODES_PER_DAY = 30;

export class OperatorCodeLedgerUnavailableError extends Error {
  constructor() {
    super("The operator's code ledger is unavailable.");
    this.name = "OperatorCodeLedgerUnavailableError";
  }
}

function ledger() {
  const { client } = getAdminClient();

  if (!client) {
    throw new OperatorCodeLedgerUnavailableError();
  }

  return client;
}

export async function operatorCodesLeft(
  operatorId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const since = new Date(now.getTime() - DAY_MS).toISOString();

  try {
    const { data, error } = await ledger()
      .from("audit_logs")
      .select("created_at")
      .is("tenant_id", null)
      .eq("user_id", operatorId)
      .eq("action", REFUSED_CODE)
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(OPERATOR_CODES_PER_DAY);

    if (error || !Array.isArray(data)) {
      throw new OperatorCodeLedgerUnavailableError();
    }

    const hourAgo = now.getTime() - HOUR_MS;

    const inHour = data.filter(
      (row) => Date.parse(String(row.created_at)) >= hourAgo,
    ).length;

    return (
      inHour < OPERATOR_CODES_PER_HOUR && data.length < OPERATOR_CODES_PER_DAY
    );
  } catch {
    throw new OperatorCodeLedgerUnavailableError();
  }
}

export async function recordRefusedCode(
  operatorId: string,
  addressBlock: string,
): Promise<void> {
  try {
    const { error } = await ledger().from("audit_logs").insert({
      tenant_id: null,
      user_id: operatorId,
      action: REFUSED_CODE,
      resource_type: "operator_mfa",
      details: {},
      ip_address: addressBlock,
    });

    if (error) {
      throw new OperatorCodeLedgerUnavailableError();
    }
  } catch {
    throw new OperatorCodeLedgerUnavailableError();
  }
}
