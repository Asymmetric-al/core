import type { Json } from "@asym/database/types";

export const WORKER_NAMES_SELECT =
  "id,party:parties!missionaries_party_same_tenant_fk(display_name,public_alias,security_level)";

export type WorkerParty = {
  display_name: Json;
  public_alias: Json;
  security_level: Json;
};

export type WorkerRow = {
  id: string;
  tenant_id: string;
  party: WorkerParty | null;
};

export function standardWorker(
  id: string,
  tenantId: string,
  displayName: string,
): WorkerRow {
  return {
    id,
    tenant_id: tenantId,
    party: {
      display_name: displayName,
      public_alias: null,
      security_level: "standard",
    },
  };
}

export function workerNamesResponse(
  url: URL,
  workers: readonly WorkerRow[],
): Response {
  const { searchParams } = url;
  const select = searchParams.get("select");

  if (select !== WORKER_NAMES_SELECT) {
    throw new Error(`Unexpected worker read ${select}`);
  }

  const ids = /^in\.\((.*)\)$/.exec(searchParams.get("id") ?? "")?.[1];

  if (ids === undefined) {
    throw new Error("The worker-name read names no workers");
  }

  const wanted = new Set(ids.split(","));
  const tenant = searchParams.get("tenant_id");

  return Response.json(
    workers.flatMap(({ id, tenant_id, party }) =>
      wanted.has(id) && (tenant === null || tenant === `eq.${tenant_id}`)
        ? [{ id, party }]
        : [],
    ),
  );
}
