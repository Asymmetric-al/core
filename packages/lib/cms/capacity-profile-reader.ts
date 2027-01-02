import { z } from "zod";

import {
  CAPACITY_PROFILE,
  FIXED_CEILINGS,
  NOT_MEASURED,
  REQUIRED_CELLS,
} from "./capacity-profile";
import type { CapacityProfile, Cell, Cohort } from "./capacity-profile";

const words = z.string().trim().min(1);
const commit = z.string().regex(/^[0-9a-f]{40}$/);
const notMeasured = z.literal(NOT_MEASURED);

const budget = z.strictObject({
  lane: z.enum(["public", "staff", "background"]),
  unit: words,
  limit: z.int().positive(),
  owner: words,
  basis: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("decided"), source: words }),
    z.strictObject({ kind: z.literal("inherited"), source: words }),
    z.strictObject({
      kind: z.literal("measured"),
      date: z.iso.date(),
      commit,
      machine: words,
      command: words,
    }),
  ]),
});

const cell = z.union([
  notMeasured,
  z.strictObject({
    target: z.union([
      notMeasured,
      z.strictObject({
        value: z.number().nonnegative(),
        bound: z.enum(["at most", "at least"]),
      }),
    ]),
    result: z.union([
      notMeasured,
      z.strictObject({
        value: z.number().nonnegative(),
        place: z.enum(["local", "production"]),
        date: z.iso.date(),
        commit,
        environment: words,
        command: words,
        sampleSize: z.int().positive(),
      }),
    ]),
  }),
]);

const lane = (cells: readonly string[]) => z.record(z.enum(cells), cell);

const cohort = z.strictObject({
  public: lane(REQUIRED_CELLS.public),
  staff: lane(REQUIRED_CELLS.staff),
  background: lane(REQUIRED_CELLS.background),
});

const profile = z.strictObject({
  version: z.int().positive(),
  budgets: z
    .record(words, budget)
    .refine((budgets) => Object.keys(budgets).length > 0),
  cohorts: z.strictObject({
    minimum: cohort,
    typical: cohort,
    measuredMaximum: cohort,
  }),
});

type ProfileInput =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly ProfileInput[]
  | { readonly [key: string]: ProfileInput };

export function readCapacityProfile(
  value: ProfileInput,
  newestVersion: number = CAPACITY_PROFILE.version,
): CapacityProfile {
  return profile
    .refine(({ version }) => version <= newestVersion, { path: ["version"] })
    .parse(value);
}

function proves(id: string, entry: Cell | undefined) {
  if (
    entry === undefined ||
    entry === NOT_MEASURED ||
    entry.target === NOT_MEASURED ||
    entry.result === NOT_MEASURED ||
    entry.result.place !== "production"
  ) {
    return false;
  }

  const { target, result } = entry;
  const ceiling = FIXED_CEILINGS.get(id);

  if (
    ceiling !== undefined &&
    !(
      target.bound === "at most" &&
      target.value <= ceiling &&
      result.value <= ceiling
    )
  ) {
    return false;
  }

  return target.bound === "at most"
    ? result.value <= target.value
    : result.value >= target.value;
}

export type CohortSupport = {
  supported: boolean;
  missing: readonly string[];
};

export function cohortSupport(
  { cohorts }: CapacityProfile,
  name: Cohort,
): CohortSupport {
  const lanes = cohorts[name];

  const missing = [
    ...REQUIRED_CELLS.public.flatMap((id) =>
      proves(id, lanes.public[id]) ? [] : [`public, ${id}`],
    ),
    ...REQUIRED_CELLS.staff.flatMap((id) =>
      proves(id, lanes.staff[id]) ? [] : [`staff, ${id}`],
    ),
    ...REQUIRED_CELLS.background.flatMap((id) =>
      proves(id, lanes.background[id]) ? [] : [`background, ${id}`],
    ),
  ];

  return { supported: missing.length === 0, missing };
}
