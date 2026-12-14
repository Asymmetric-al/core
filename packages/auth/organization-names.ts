import type { Database } from "@asym/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";

import { isObjectValue, isText } from "./guards";

export interface OrganizationNamesRpcClient {
  rpc: (
    fn: "current_user_organizations",
  ) => PromiseLike<{ data: unknown; error: unknown }>;
}

export class OrganizationNamesReadError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "OrganizationNamesReadError";
  }
}

const CANONICAL_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type OrganizationNameRow = {
  readonly tenant_id?: unknown;
  readonly name?: unknown;
};

function isOrganizationNameRow(value: unknown): value is OrganizationNameRow {
  return isObjectValue(value) && !Array.isArray(value);
}

export function parseOrganizationNameRow(
  value: unknown,
): { tenantId: string; name: string } | null {
  if (!isOrganizationNameRow(value)) {
    return null;
  }

  const tenantId = value.tenant_id;
  const name = value.name;

  if (!isText(tenantId) || !CANONICAL_UUID.test(tenantId) || !isText(name)) {
    return null;
  }

  return { tenantId, name };
}

export async function readOrganizationNames(
  client: SupabaseClient<Database> | OrganizationNamesRpcClient,
): Promise<ReadonlyMap<string, string>> {
  const { data, error } =
    "from" in client
      ? await client.rpc("current_user_organizations")
      : await client.rpc("current_user_organizations");

  const failed = Boolean(error);

  if (failed) {
    throw new OrganizationNamesReadError("current_user_organizations failed", {
      cause: error,
    });
  }

  if (!Array.isArray(data)) {
    throw new OrganizationNamesReadError(
      "current_user_organizations returned a non-array result",
    );
  }

  const names = new Map<string, string>();

  for (const row of data) {
    const parsed = parseOrganizationNameRow(row);

    if (!parsed) {
      throw new OrganizationNamesReadError(
        "current_user_organizations returned a malformed row",
      );
    }

    names.set(parsed.tenantId, parsed.name);
  }

  return names;
}
