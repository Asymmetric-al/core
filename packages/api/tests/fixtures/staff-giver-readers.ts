import { z } from "zod";

import type { JsonObject } from "@asym/database/types";

type Tables = Readonly<Record<string, readonly JsonObject[] | undefined>>;

const donorArgs = z.strictObject({ p_donor_id: z.string() });

const activityArgs = donorArgs.extend({ p_limit: z.number().int().positive() });

const isVisibleTo = (donor: string) => (row: JsonObject) =>
  row.donor_id === donor && row.giver_withheld !== true;

const dateOf = (row: JsonObject) => z.string().nullish().parse(row.date) ?? "";

export function staffGiverRows(
  reader: string,
  tables: Tables,
  given: unknown,
): JsonObject[] | undefined {
  switch (reader) {
    case "staff_pledge_givers": {
      const { p_donor_id: donor } = donorArgs.parse(given);

      return (tables.donor_pledges ?? [])
        .filter(isVisibleTo(donor))
        .map((pledge) => ({
          pledge_id: pledge.id ?? null,
          donor_id: donor,
          giver_withheld: false,
          updated_at: pledge.updated_at ?? null,
        }));
    }

    case "staff_donor_activities": {
      const { p_donor_id: donor, p_limit: limit } = activityArgs.parse(given);

      return (tables.donor_activities ?? [])
        .filter(isVisibleTo(donor))
        .sort((left, right) => dateOf(right).localeCompare(dateOf(left)))
        .slice(0, limit);
    }

    default: {
      return undefined;
    }
  }
}
