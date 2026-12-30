import type { Observation } from "@tanstack/oracles";

export const seenAt = (trace: readonly Observation[], checkpoint: string) =>
  trace.find((observation) => observation.checkpoint === checkpoint)?.value;

export const replaceAt = (
  trace: readonly Observation[],
  checkpoint: string,
  value: unknown,
) =>
  trace.map((observation) =>
    observation.checkpoint === checkpoint
      ? { ...observation, value }
      : observation,
  );
