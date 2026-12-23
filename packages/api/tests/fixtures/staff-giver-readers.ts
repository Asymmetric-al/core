import { z } from "zod";

import type { JsonObject } from "@asym/database/types";

type Rows = readonly JsonObject[];

type Tables = Readonly<Record<string, Rows | undefined>>;

const donorArgs = z.strictObject({ p_donor_id: z.string() });

const activityArgs = donorArgs.extend({ p_limit: z.number().int().positive() });

const giftArgs = z.strictObject({ p_donation_id: z.string() });

const listArgs = z.looseObject({
  p_donation_ids: z.array(z.string()).nullish(),
});

const pledgeArgs = z.strictObject({ p_pledge_id: z.string() });

const COMMANDS = new Set([
  "staged_gift_posted",
  "staged_gift_donor_relinked",
  "receipt_resend_requested",
]);

const details = z.object({ source_surface: z.string().nullish() }).nullish();

const text = z.string().catch("");

const isVisibleTo = (donor: string) => (row: JsonObject) =>
  row.donor_id === donor && row.giver_withheld !== true;

function without(row: JsonObject, hidden: readonly string[]): JsonObject {
  return Object.fromEntries(
    Object.entries(row).filter(([column]) => !hidden.includes(column)),
  );
}

function donorGifts(tables: Tables, given: unknown): JsonObject[] {
  const { p_donor_id: donor } = donorArgs.parse(given);

  const posted = new Set(
    (tables.posted_gifts ?? []).map((gift) => gift.donation_id),
  );

  return (tables.donations ?? []).filter(isVisibleTo(donor)).map((gift) => ({
    ...without(gift, ["donor_id", "pledge_id", "giver_withheld"]),
    pledge_linked: (gift.pledge_id ?? null) !== null,
    is_posted: posted.has(gift.id),
  }));
}

function commandHistory(tables: Tables, given: unknown): JsonObject[] {
  const { p_donation_id: donation } = giftArgs.parse(given);

  const records = [
    ...(tables.staged_gifts ?? []),
    ...(tables.posted_gifts ?? []),
  ].filter((row) => row.donation_id === donation);

  return (tables.audit_logs ?? []).flatMap((log) => {
    const record = records.find(
      (row) => row.id === log.resource_id && row.tenant_id === log.tenant_id,
    );

    return record && COMMANDS.has(z.string().parse(log.action))
      ? [
          {
            id: log.id ?? null,
            action: log.action ?? null,
            source_surface: details.parse(log.details)?.source_surface ?? null,
            created_at: log.created_at ?? null,
          },
        ]
      : [];
  });
}

function pledgeHistory(tables: Tables, given: unknown): JsonObject[] {
  const { p_pledge_id: pledge } = pledgeArgs.parse(given);

  const dates = (tables.donations ?? [])
    .filter((gift) => gift.pledge_id === pledge)
    .map((gift) => z.string().nullish().parse(gift.gift_date) ?? "");

  return [
    {
      gift_count: dates.length,
      last_gift_date: dates.sort().at(-1) || null,
    },
  ];
}

export function staffGiverRows(
  reader: string,
  tables: Tables,
  given: unknown,
): JsonObject[] | undefined {
  switch (reader) {
    case "staff_contribution_list": {
      const { p_donation_ids: ids } = listArgs.parse(given);

      return (tables.donations ?? [])
        .filter((gift) => !ids || ids.includes(text.parse(gift.id)))
        .map((gift) => {
          const withheld = gift.giver_withheld === true;

          return {
            ...gift,
            donor_id: withheld ? null : (gift.donor_id ?? null),
            giver_withheld: withheld,
            pledge_linked: (gift.pledge_id ?? null) !== null,
          };
        });
    }

    case "staff_donor_gifts": {
      return donorGifts(tables, given);
    }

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
        .sort((left, right) =>
          text.parse(right.date).localeCompare(text.parse(left.date)),
        )
        .slice(0, limit);
    }

    case "staff_gift_command_history": {
      return commandHistory(tables, given);
    }

    case "staff_pledge_gift_history": {
      return pledgeHistory(tables, given);
    }

    default: {
      return undefined;
    }
  }
}
