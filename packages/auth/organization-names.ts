import type { Database } from "@asym/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";

export interface OrganizationNamesRpcClient {
  rpc(
    fn: "current_user_organizations",
  ): PromiseLike<{ data: unknown; error: unknown }>;
}

export class OrganizationNamesReadError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "OrganizationNamesReadError";
  }
}

const CANONICAL_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseOrganizationNameRow(
  value: unknown,
): { tenantId: string; name: string } | null {
  if (!isPlainObject(value)) {
    return null;
  }

  const tenantId = value.tenant_id;
  const name = value.name;

  if (
    typeof tenantId !== "string" ||
    !CANONICAL_UUID.test(tenantId) ||
    typeof name !== "string"
  ) {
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

  if (error) {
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
