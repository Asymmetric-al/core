import { donorAccountOrigin } from "@asym/auth/donor-account-zone";
import { withinPublicReadDeadline } from "@asym/auth/release-admission";
import { runtimeEnvFlags } from "@asym/env";

import { readDonorAccountLabel } from "../identity/protected-links";

function unavailable(reason: "missing_key" | "timeout" | "refused"): null {
  console.error(`[auth] donor_account_origin_${reason}`);

  return null;
}

export async function ownDonorOrigin(tenantId: string): Promise<string | null> {
  try {
    const answer = await withinPublicReadDeadline(async () => ({
      label: await readDonorAccountLabel(tenantId),
    }));

    if (answer === null) {
      return unavailable("timeout");
    }

    return (
      (answer.label && donorAccountOrigin(answer.label)) ||
      unavailable("refused")
    );
  } catch {
    return unavailable(
      runtimeEnvFlags.hasSupabaseServiceKey ? "refused" : "missing_key",
    );
  }
}
