import { expireEveLaunchCanaries } from "@asym/api/eve/launch-readiness";
import { resolveEveSandboxNetworkDecision } from "@asym/api/eve/sandbox";

async function resolveWatchdogAdminClient() {
  const { getAdminClient } = await import("@asym/database/supabase/admin");

  return getAdminClient().client;
}

export async function runEveLaunchCanaryWatchdog() {
  const client = await resolveWatchdogAdminClient();

  if (!client) {
    throw new Error("Eve launch watchdog is unavailable.");
  }

  return {
    expired: await expireEveLaunchCanaries({
      supabaseAdmin: client,
    }),
  };
}

export async function resolveEveProductionGovernanceForBuild() {
  const client = await resolveWatchdogAdminClient();

  if (!client) {
    return {
      allowed: false as const,
      reason: "governance_unavailable" as const,
    };
  }

  return await resolveEveSandboxNetworkDecision({
    supabaseAdmin: client,
    workerMode: false,
  });
}
