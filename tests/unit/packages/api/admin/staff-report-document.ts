import { z } from "zod";

import { mapContributionAdjustmentRow } from "../../../../../packages/api/src/admin/contribution-shared/effective-values";
import { effectiveLegacyGift } from "../../../../../packages/api/src/shared/effective-legacy-gifts";
import {
  adjustmentsCorrectCurrency,
  effectiveGiftCurrency,
} from "../../../../../packages/api/src/shared/gift-currency";
import { staffWorkerName } from "../../../../../packages/api/src/shared/staff-worker-name";

import type { JsonObject } from "@asym/database/types";

export type ReportTables = Partial<
  Record<
    | "contribution_adjustments"
    | "donations"
    | "donors"
    | "funds"
    | "missionaries"
    | "posted_gift_anonymity"
    | "posted_gift_effective_lines"
    | "posted_gifts",
    readonly JsonObject[]
  >
>;

const NOBODY = "unassigned";
const UNKNOWN_LAST = "zzzz";
const SETTLED = new Set(["completed", "succeeded", "success"]);
const CURRENCIES = new Set(["aud", "cad", "eur", "gbp", "jpy", "usd"]);

const reference = z.string().nullish();

const requestSchema = z.strictObject({
  p_slice: z.enum(["donors", "funds", "missionaries"]),
  p_from: z.string().nullable(),
  p_to_exclusive: z.string().nullable(),
  p_filters: z.strictObject({
    purpose: z.enum(["export", "members", "view"]),
    search: z.string().nullable(),
    fundKind: z.literal("organization").nullable(),
    fundId: z.string().nullable(),
  }),
  p_gift_limit: z.number(),
});

const donationSchema = z.looseObject({
  id: z.string(),
  amount: z.union([z.number(), z.string()]).nullish(),
  created_at: z.string().nullish(),
  currency: reference,
  donor_id: reference,
  fund_id: reference,
  gift_date: reference,
  intake_format: reference,
  is_anonymous: z.boolean().nullish(),
  missionary_id: reference,
  refund_amount: z.union([z.number(), z.string()]).nullish(),
  status: reference,
});

const adjustmentSchema = z.looseObject({
  id: z.string(),
  created_at: z.string(),
  donation_id: z.string(),
  effective_values: z.json(),
  status: z.string(),
});

const postedLineSchema = z.looseObject({
  posted_gift_id: z.string(),
  currency: z.string(),
  donor_id: z.string(),
  effective_amount_cents: z.coerce.number(),
  fund_id: reference,
  gift_date: z.string(),
  is_anonymous: z.boolean().nullish(),
  missionary_id: reference,
});

const postedGiftSchema = z.looseObject({
  id: z.string(),
  donation_id: reference,
});

const anonymitySchema = z.looseObject({
  posted_gift_id: z.string(),
  is_anonymous: z.boolean(),
});

const donorSchema = z.looseObject({
  id: z.string(),
  giving_preferences: z
    .looseObject({
      defaultAnonymousToPublic: z.unknown().optional(),
      defaultAnonymousToRecipient: z.unknown().optional(),
    })
    .nullish(),
  name: reference,
  organization: reference,
  status: reference,
});

const fundSchema = z.looseObject({
  id: z.string(),
  fund_kind: reference,
  name: z.string(),
  restriction_class: reference,
  system_purpose: reference,
});

const missionarySchema = z.looseObject({
  id: z.string(),
  party: z
    .looseObject({
      display_name: z.string().nullable(),
      public_alias: z.string().nullable(),
      security_level: z.string().nullable(),
    })
    .nullable()
    .optional(),
});

type Request = z.infer<typeof requestSchema>;

type Line = {
  gift: Gift;
  cents: number;
  donor: string | null;
  fund: string | null;
  missionary: string | null;
};

type Gift = {
  id: string;
  posted: boolean;
  day: string;
  donation: string | null;
  donor: string | null;
  anonymous: boolean;
  currency: string | null;
  lines: Omit<Line, "donor" | "gift">[];
};

function known(currency: string | null | undefined) {
  const code = currency?.trim().toLowerCase();

  return code && CURRENCIES.has(code) ? code : null;
}

function legacyGifts(tables: ReportTables): Gift[] {
  const linked = new Set(
    postedGiftSchema
      .array()
      .parse(tables.posted_gifts ?? [])
      .map((gift) => gift.donation_id),
  );

  const adjustments = adjustmentSchema
    .array()
    .parse(tables.contribution_adjustments ?? [])
    .filter((row) => row.status === "applied")
    .toSorted((left, right) =>
      `${left.created_at} ${left.id}`.localeCompare(
        `${right.created_at} ${right.id}`,
      ),
    );

  return donationSchema
    .array()
    .parse(tables.donations ?? [])
    .filter((row) => row.intake_format !== "line_based" && !linked.has(row.id))
    .map((row) => {
      const corrections = adjustments
        .filter((adjustment) => adjustment.donation_id === row.id)
        .map((adjustment) => mapContributionAdjustmentRow(adjustment));

      const effective = effectiveLegacyGift(
        { ...row, amount: row.amount },
        corrections,
      );

      const settled = SETTLED.has(effective.paymentStatus.trim().toLowerCase());

      return {
        id: row.id,
        posted: false,
        day: (row.gift_date ?? row.created_at ?? "").slice(0, 10),
        donation: row.id,
        donor: row.donor_id ?? null,
        anonymous: row.is_anonymous ?? false,
        currency: adjustmentsCorrectCurrency(corrections)
          ? effectiveGiftCurrency(row.currency, corrections)
          : known(row.currency),
        lines: settled
          ? effective.lines.map((line) => ({
              cents: line.amountCents,
              fund: line.fundId,
              missionary: line.missionaryId,
            }))
          : [],
      };
    });
}

function postedGifts(tables: ReportTables): Gift[] {
  const gifts = new Map<string, Gift>();

  const donations = new Map(
    postedGiftSchema
      .array()
      .parse(tables.posted_gifts ?? [])
      .map((gift) => [gift.id, gift.donation_id ?? null]),
  );

  const anonymity = new Map(
    anonymitySchema
      .array()
      .parse(tables.posted_gift_anonymity ?? [])
      .map((gift) => [gift.posted_gift_id, gift.is_anonymous]),
  );

  for (const line of postedLineSchema
    .array()
    .parse(tables.posted_gift_effective_lines ?? [])) {
    const id = line.posted_gift_id;

    const gift = gifts.get(id) ?? {
      id,
      posted: true,
      day: line.gift_date.slice(0, 10),
      donation: donations.get(id) ?? null,
      donor: line.donor_id,
      anonymous: line.is_anonymous ?? anonymity.get(id) ?? true,
      currency: known(line.currency),
      lines: [],
    };

    gift.lines.push({
      cents: line.effective_amount_cents,
      fund: line.fund_id ?? null,
      missionary: line.missionary_id ?? null,
    });
    gifts.set(id, gift);
  }

  return [...gifts.values()];
}

export const ledgerGifts = (tables: ReportTables): Gift[] => [
  ...postedGifts(tables),
  ...legacyGifts(tables),
];

function newestFirst(left: Gift, right: Gift) {
  return (
    right.day.localeCompare(left.day) ||
    Number(left.posted) - Number(right.posted) ||
    right.id.localeCompare(left.id)
  );
}

function sums(lines: Line[]) {
  const totals = new Map<string | null, Line[]>();

  for (const line of lines) {
    const { currency } = line.gift;
    totals.set(currency, [...(totals.get(currency) ?? []), line]);
  }

  return [...totals]
    .toSorted(([left], [right]) =>
      (left ?? UNKNOWN_LAST).localeCompare(right ?? UNKNOWN_LAST),
    )
    .map(([currency, of]) => ({
      currency,
      amount_cents: of.reduce((sum, line) => sum + line.cents, 0),
      gift_count: new Set(of.map((line) => line.gift)).size,
      donor_count: new Set(of.flatMap((line) => line.donor ?? [])).size,
      last_gift_date: of
        .map((line) => line.gift.day)
        .toSorted()
        .at(-1),
    }));
}

function donorLabels(tables: ReportTables, lines: Line[]) {
  const rows = donorSchema.array().parse(tables.donors ?? []);

  return new Map(
    rows.map((row) => {
      const preferences = row.giving_preferences;
      const gifts = lines.filter((line) => line.gift.donor === row.id);

      const prefers =
        preferences?.defaultAnonymousToPublic === true ||
        preferences?.defaultAnonymousToRecipient === true;

      return [
        row.id,
        {
          label: row.name ?? row.organization ?? "Unnamed donor",
          status: row.status ?? null,
          prefers,
          anonymous: prefers || gifts.some((line) => line.gift.anonymous),
          anonymousLegacy: gifts.some(
            (line) => line.gift.anonymous && !line.gift.posted,
          ),
        },
      ];
    }),
  );
}

function withheld(
  gift: Gift,
  { p_slice: slice, p_filters: filters }: Request,
  donor: { prefers: boolean; anonymousLegacy: boolean } | undefined,
) {
  if (gift.posted && gift.anonymous) {
    return true;
  }

  if (slice !== "donors") {
    return false;
  }

  if (filters.purpose === "export") {
    return (
      (donor?.prefers ?? false) || (donor?.anonymousLegacy ?? gift.anonymous)
    );
  }

  return !gift.posted && ((donor?.prefers ?? false) || gift.anonymous);
}

export function staffReportDocument(
  tables: ReportTables,
  body: unknown,
  viewer: { seesGivers: boolean },
) {
  const request = requestSchema.parse(body);
  const { p_filters: filters, p_slice: slice } = request;

  const inPeriod = [...legacyGifts(tables), ...postedGifts(tables)]
    .filter(
      ({ day }) =>
        (request.p_from === null || day >= request.p_from) &&
        (request.p_to_exclusive === null || day < request.p_to_exclusive),
    )
    .toSorted(newestFirst);

  const gifts = inPeriod.slice(0, request.p_gift_limit);

  const money = gifts.flatMap((gift) =>
    gift.lines
      .filter((line) => line.cents > 0)
      .map((line) => ({ ...line, gift, donor: gift.donor })),
  );

  const donors = donorLabels(tables, money);

  const lines = money.map((line) => ({
    ...line,
    donor:
      !viewer.seesGivers &&
      withheld(line.gift, request, donors.get(line.donor ?? NOBODY))
        ? null
        : line.donor,
  }));

  const funds = new Map(
    fundSchema
      .array()
      .parse(tables.funds ?? [])
      .map((row) => [row.id, row]),
  );

  const workers = new Map(
    missionarySchema
      .array()
      .parse(tables.missionaries ?? [])
      .map((row) => [row.id, staffWorkerName(row.party)]),
  );

  const labels = {
    donors: {
      none: "Anonymous donor",
      missing: "Anonymous donor",
      nameOf: (id: string) => donors.get(id)?.label,
    },
    funds: {
      none: "No fund",
      missing: "Unnamed fund",
      nameOf: (id: string) => funds.get(id)?.name,
    },
    missionaries: {
      none: "Unassigned missionary",
      missing: "Unnamed missionary",
      nameOf: (id: string) => workers.get(id),
    },
  }[slice];

  const targetOf = (line: Line) =>
    ({
      donors: line.donor,
      funds: line.fund,
      missionaries: line.missionary,
    })[slice] ?? NOBODY;

  const groups = [...new Set(lines.map(targetOf))].map((id) => {
    const own = lines.filter((line) => targetOf(line) === id);
    const amounts = sums(own);
    const fund = slice === "funds" ? funds.get(id) : undefined;

    const organization =
      fund?.fund_kind === "organization" && !fund.system_purpose;

    const single = amounts.length === 1 ? amounts[0] : undefined;

    return {
      own,
      resolved: id === NOBODY || labels.nameOf(id) !== undefined,
      organization,
      currency: single?.currency ?? UNKNOWN_LAST,
      cents: single?.amount_cents ?? -1,
      row: {
        id,
        label:
          id === NOBODY ? labels.none : (labels.nameOf(id) ?? labels.missing),
        status: slice === "donors" ? (donors.get(id)?.status ?? null) : null,
        amounts,
        gift_count: new Set(own.map((line) => line.gift)).size,
        donor_count: new Set(own.flatMap((line) => line.donor ?? [])).size,
        last_gift_date: own
          .map((line) => line.gift.day)
          .toSorted()
          .at(-1),
        anonymous:
          slice === "donors" &&
          filters.purpose === "export" &&
          viewer.seesGivers &&
          (donors.get(id)?.anonymous ?? false),
        fund_kind: organization ? ("organization" as const) : null,
        restriction_class: organization
          ? (fund?.restriction_class ?? null)
          : null,
      },
    };
  });

  const unresolved = groups.filter((group) => !group.resolved).length;

  const search =
    slice === "donors" && filters.purpose === "export"
      ? null
      : filters.search?.toLowerCase();

  const order = (id: string) => (id === NOBODY ? "" : id);

  const matching = groups
    .filter(
      ({ organization, row }) =>
        (filters.fundKind === null || organization) &&
        (filters.fundId === null || row.id === filters.fundId) &&
        (!search || row.label.toLowerCase().includes(search)),
    )
    .toSorted(
      (left, right) =>
        left.currency.localeCompare(right.currency) ||
        right.cents - left.cents ||
        order(left.row.id).localeCompare(order(right.row.id)),
    );

  const shown = matching.flatMap((group) => group.own);
  const shownGifts = [...new Set(shown.map((line) => line.gift))];
  const donations = shownGifts.map((gift) => gift.donation);

  return {
    unresolved,
    document: {
      slice,
      purpose: filters.purpose,
      completeness: {
        gift_limit: request.p_gift_limit,
        included_gift_count: gifts.length,
        within_limit: inPeriod.length <= request.p_gift_limit,
        unresolved_reference_count: unresolved,
      },
      totals: {
        gift_count: shownGifts.length,
        donor_count: new Set(shown.flatMap((line) => line.donor ?? [])).size,
        row_count: matching.length,
        amounts: sums(shown).map(({ currency, amount_cents }) => ({
          currency,
          amount_cents,
        })),
      },
      rows: matching.map((group) => group.row),
      members:
        filters.purpose === "members"
          ? {
              donation_ids: donations.flatMap((id) => id ?? []).toSorted(),
              gifts_without_donation: donations.filter((id) => id === null)
                .length,
              posted_gift_ids: shownGifts
                .flatMap((gift) => (gift.donation === null ? [gift.id] : []))
                .toSorted(),
            }
          : null,
    },
  };
}

export function staffReportAnswer(
  tables: ReportTables,
  body: unknown,
  viewer?: { seesGivers: boolean },
): Response {
  const { document, unresolved } = staffReportDocument(
    tables,
    body,
    viewer ?? { seesGivers: true },
  );

  return document.purpose === "export" && unresolved > 0
    ? Response.json(
        {
          code: "55000",
          details: null,
          hint: null,
          message: "report_reference_unresolved",
        },
        { status: 400 },
      )
    : Response.json(document);
}
