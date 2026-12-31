import { donorAccountOrigin } from "@asym/auth/donor-account-zone";
import { VERIFIED_NAME_TIMEOUT_MS } from "@asym/auth/verified-name";
import { runtimeEnvFlags } from "@asym/env";

import { readDonorAccountLabel } from "../identity/protected-links";

function unavailable(reason: "missing_key" | "timeout" | "refused"): null {
  console.error(`[auth] donor_account_origin_${reason}`);

  return null;
}

export async function ownDonorOrigin(tenantId: string): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timedOut = new Promise<undefined>((resolve) => {
    timer = setTimeout(resolve, VERIFIED_NAME_TIMEOUT_MS, undefined);
  });

  try {
    const label = await Promise.race([
      readDonorAccountLabel(tenantId),
      timedOut,
    ]);

    if (label === undefined) {
      return unavailable("timeout");
    }

    return (label && donorAccountOrigin(label)) || unavailable("refused");
  } catch {
    return unavailable(
      runtimeEnvFlags.hasSupabaseServiceKey ? "refused" : "missing_key",
    );
  } finally {
    clearTimeout(timer);
  }
}
