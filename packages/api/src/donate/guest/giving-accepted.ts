import { withinPublicReadDeadline } from "@asym/auth/release-admission";

import { listPublicOrganizationFundsForHost } from "../public-organization-funds";
import type {
  PublicOrganizationFund,
  PublicOrganizationFundsRpc,
} from "../public-organization-funds";
import { givingConfigDeps } from "./config-deps";
import { askGivingConfig, openGiving } from "./config-handler";
import type {
  GivingConfigDeps,
  GivingConfigRpc,
  GivingTarget,
} from "./config-handler";

export const MOST_ASKED = 12;

const targetId = (target: GivingTarget) =>
  "fund_id" in target ? target.fund_id : target.missionary_id;

export async function acceptedGivingTargets(
  host: string,
  targets: readonly GivingTarget[],
  deps: GivingConfigDeps = givingConfigDeps,
): Promise<Set<string>> {
  const asked = host.trim();
  const some = targets.slice(0, MOST_ASKED);

  if (!asked || some.length === 0) {
    return new Set();
  }

  const open = openGiving(deps);

  if (!open) {
    return new Set();
  }

  const ask = (these: readonly GivingTarget[]) =>
    withinPublicReadDeadline(async (signal) => {
      let refused = false;

      const config = await askGivingConfig(
        {
          ...open,
          call: async (...call: Parameters<GivingConfigRpc>) => {
            const answer = await open.call(...call);
            refused =
              !answer.error &&
              Array.isArray(answer.data) &&
              answer.data.length === 0;

            return answer;
          },
        },
        {
          host: asked,
          targets: these,
          surface: "website",
          sourceSiteId: null,
          signal,
        },
      );

      if (config !== null) {
        return { taken: true };
      }

      return refused ? { taken: false } : null;
    });

  if (some.length > 1) {
    const together = await ask(some);

    if (together === null) {
      return new Set();
    }

    if (together.taken) {
      return new Set(some.map(targetId));
    }
  }

  const answers = await Promise.all(some.map((target) => ask([target])));

  return new Set(
    some.flatMap((target, index) =>
      answers[index]?.taken ? [targetId(target)] : [],
    ),
  );
}

export async function givableOrganizationFunds(
  host: string,
  deps: {
    giving?: GivingConfigDeps;
    funds?: () => PublicOrganizationFundsRpc | null;
  } = {},
): Promise<PublicOrganizationFund[]> {
  const asked = host.trim();
  const giving = deps.giving ?? givingConfigDeps;

  if (!asked || !openGiving(giving)) {
    return [];
  }

  const listed = await withinPublicReadDeadline((signal) =>
    listPublicOrganizationFundsForHost(asked, deps.funds, signal),
  );

  const shown = (listed ?? []).slice(0, MOST_ASKED);

  if (shown.length === 0) {
    return [];
  }

  const accepted = await acceptedGivingTargets(
    asked,
    shown.map((fund) => ({ fund_id: fund.id })),
    giving,
  );

  return shown.filter((fund) => accepted.has(fund.id));
}
