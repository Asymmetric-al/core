import type { RpcClient } from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import type { OutcomeCode } from "./outcome-codes";

const settingsSchema = z.array(
  z.object({
    target: z.string(),
    state: z.enum(["running", "paused", "report_only", "deleting"]),
    revision: z.int().nonnegative(),
    reported: z.boolean(),
  }),
);

const changeSchema = z.object({
  outcome: z.enum(["changed", "unchanged", "stale", "not_reported"]),
  revision: z.int().nonnegative(),
});

export type SweepSettings = z.output<typeof settingsSchema>;

export interface SweepChange {
  readonly target: string;
  readonly state: SweepSettings[number]["state"];
  readonly reason: string;
  readonly expectedRevision: number;
}

export interface SweepRefused {
  readonly outcome: "refused";
  readonly code: OutcomeCode;
}

export type SweepChanged =
  | { readonly outcome: "changed" | "unchanged"; readonly revision: number }
  | SweepRefused;

const refuse = (code: OutcomeCode): SweepRefused => ({
  outcome: "refused",
  code,
});

function failureCode(code: string): OutcomeCode {
  if (code === "42501" || code.startsWith("PGRST3")) {
    return "operator_needed";
  }

  return /^2[23]/.test(code) ? "request_refused" : "temporarily_unavailable";
}

export async function changeImportsSweep(
  client: RpcClient,
  change: SweepChange,
): Promise<SweepChanged> {
  const { data, error } = await client.rpc(
    "change_imports_sweep",
    rpcArgs("change_imports_sweep", {
      p_target: change.target,
      p_state: change.state,
      p_reason: change.reason,
      p_expected_revision: change.expectedRevision,
    }),
  );

  if (error !== null) {
    return refuse(failureCode(error.code));
  }

  const answer = changeSchema.safeParse(data).data;

  if (answer === undefined) {
    return refuse("unexpected_failure");
  }

  if (answer.outcome === "stale") {
    return refuse("changed_elsewhere");
  }

  return answer.outcome === "not_reported"
    ? refuse("report_only_run_needed")
    : { outcome: answer.outcome, revision: answer.revision };
}

export async function readImportsSweep(
  client: RpcClient,
): Promise<
  { readonly outcome: "read"; readonly settings: SweepSettings } | SweepRefused
> {
  const { data, error } = await client.rpc("imports_sweep_settings", {});

  if (error !== null) {
    return refuse(failureCode(error.code));
  }

  const settings = settingsSchema.safeParse(data).data;

  return settings === undefined
    ? refuse("unexpected_failure")
    : { outcome: "read", settings };
}
