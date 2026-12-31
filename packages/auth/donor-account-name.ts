import type { SiteFunctions } from "@asym/database/types";

import { donorAccountAddress, isDonorAccountLabel } from "./donor-account-zone";
import { isObjectValue, isText } from "./guards";
import {
  createVerifiedNameClient,
  VERIFIED_NAME_TIMEOUT_MS,
} from "./verified-name";

type LookupAnswer = { data: unknown; error: unknown };

export interface DonorAccountNameClient {
  rpc: (
    fn: "resolve_donor_account_name",
    args: SiteFunctions["resolve_donor_account_name"]["Args"],
  ) => { abortSignal: (signal: AbortSignal) => PromiseLike<LookupAnswer> };
}

export type DonorAccountName =
  | { readonly kind: "none" }
  | {
      readonly kind: "named";
      readonly tenantId: string;
      readonly displayName: string;
      readonly movedTo: string | null;
    }
  | { readonly kind: "unknown" }
  | { readonly kind: "unavailable" };

const UNAVAILABLE = { kind: "unavailable" } as const;

const CANONICAL_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type AnswerRow = {
  readonly tenant_id?: unknown;
  readonly display_name?: unknown;
  readonly current_label?: unknown;
};

function isAnswerRow(value: unknown): value is AnswerRow {
  return isObjectValue(value);
}

async function askWithin(
  client: DonorAccountNameClient,
  label: string,
): Promise<LookupAnswer | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, VERIFIED_NAME_TIMEOUT_MS);
  });

  try {
    const call = Promise.resolve(
      client
        .rpc("resolve_donor_account_name", { p_label: label })
        .abortSignal(controller.signal),
    );

    return await Promise.race([call, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

function namedBy(answer: LookupAnswer | null, asked: string): DonorAccountName {
  if (!answer || Boolean(answer.error) || !Array.isArray(answer.data)) {
    return UNAVAILABLE;
  }

  if (answer.data.length === 0) {
    return { kind: "unknown" };
  }

  const row: unknown = answer.data[0];

  if (answer.data.length > 1 || !isAnswerRow(row)) {
    return UNAVAILABLE;
  }

  const {
    tenant_id: tenantId,
    display_name: displayName,
    current_label: current,
  } = row;

  if (
    !isText(tenantId) ||
    !CANONICAL_ID.test(tenantId) ||
    !isText(displayName)
  ) {
    return UNAVAILABLE;
  }

  const movedTo =
    isText(current) && current !== asked && isDonorAccountLabel(current)
      ? current
      : null;

  return { kind: "named", tenantId, displayName, movedTo };
}

export async function lookUpDonorAccountName(
  host: string,
  client?: DonorAccountNameClient,
): Promise<DonorAccountName> {
  const address = donorAccountAddress(host);

  if (address.kind === "outside") {
    return { kind: "none" };
  }

  if (address.kind === "invalid") {
    return { kind: "unknown" };
  }

  try {
    const lookupClient = client ?? createVerifiedNameClient();

    return lookupClient
      ? namedBy(await askWithin(lookupClient, address.label), address.label)
      : UNAVAILABLE;
  } catch {
    return UNAVAILABLE;
  }
}
