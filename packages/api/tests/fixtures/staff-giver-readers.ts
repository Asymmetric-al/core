import { z } from "zod";

import type { JsonObject } from "@asym/database/types";

type Tables = Readonly<Record<string, readonly JsonObject[] | undefined>>;

const donorArgs = z.strictObject({ p_donor_id: z.string() });

const activityArgs = donorArgs.extend({
  p_limit: z.number().int().min(1).max(1000),
});

const isVisibleTo = (donor: string) => (row: JsonObject) =>
  row.donor_id === donor && row.giver_withheld !== true;

const ACTIVITY_COLUMNS = [
  "id",
  "type",
  "title",
  "description",
  "amount",
  "date",
  "created_at",
];

const dateOf = (row: JsonObject) => z.string().nullish().parse(row.date);

function byNewest(left: JsonObject, right: JsonObject): number {
  const [before, after] = [dateOf(left), dateOf(right)];

  if (before === after) {
    return 0;
  }

  return !before || (after && after < before) ? -1 : 1;
}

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
        .sort(byNewest)
        .slice(0, limit)
        .map((activity) =>
          Object.fromEntries(
            ACTIVITY_COLUMNS.map((column) => [
              column,
              activity[column] ?? null,
            ]),
          ),
        );
    }

    case "staff_person_communications": {
      const { p_limit: limit } = activityArgs.parse(given);

      return (tables.staff_person_communications ?? []).slice(0, limit);
    }

    default: {
      return undefined;
    }
  }
}
