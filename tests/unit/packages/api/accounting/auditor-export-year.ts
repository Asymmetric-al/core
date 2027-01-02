import type { Database, Json } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";

import { createAuditorExportService } from "../../../../../packages/api/src/admin/accounting/auditor-export-service";

const idOf = (kind: number, number: number) =>
  `0000000${kind}-0000-4000-8000-${String(number).padStart(12, "0")}`;

const ENTITY = idOf(1, 1);

const BANK = idOf(2, 1);

const NET_ASSETS = idOf(2, 2);

const GIFTS = idOf(2, 3);

const RELEASES = idOf(2, 4);

const EXPENSE = idOf(2, 5);

export const GENERAL = idOf(3, 1);

export const OTHER = idOf(3, 2);

const RUTH = idOf(4, 1);

const FILE = idOf(5, 1);

const GIFT_ENTRY = idOf(6, 1);

const SPENT_ENTRY = idOf(6, 2);

const WITH = "with_donor_restrictions";

const WITHOUT = "without_donor_restrictions";

const NOT_APPLICABLE = "not_applicable";

const at = (day: string, time = "09:00:00") => `2031-${day}T${time}+00:00`;

const digestOf = (letter: string) => letter.repeat(64);

export const NASTY = {
  entity: "=Mission\r\nof hope",
  bankAccount: "+Bank, main",
  fund: '@General "A"',
  person: "\tRuth",
  reason: "-2+3",
  giftReason: "\u200Fשולם",
  fileLabel: "\r\n=1+1",
  policyReason: " =1+1",
};

const account = (id: string, number: string, name: string, role: string) => ({
  account_id: id,
  number,
  name,
  role,
  retired_at: null,
});

const figure = (
  account_id: string,
  donor_restriction: string,
  [before, debits, credits]: readonly [number, number, number],
  { fund_id = GENERAL, expense_function = null as string | null } = {},
) => ({
  account_id,
  fund_id,
  donor_restriction,
  expense_function,
  before,
  debits,
  credits,
});

const line = (
  entry_id: string,
  ordinal: number,
  account_id: string,
  donor_restriction: string,
  {
    debit = null,
    credit = null,
  }: { debit?: number | null; credit?: number | null },
  spent: { expense_function: string; region: string } | null = null,
) => ({
  entry_id,
  ordinal,
  entry_date: entry_id === GIFT_ENTRY ? "2031-03-04" : "2031-05-06",
  account_id,
  fund_id: GENERAL,
  donor_restriction,
  restriction_key: donor_restriction === WITH ? "wells" : null,
  expense_function: spent?.expense_function ?? null,
  region: spent?.region ?? null,
  debit,
  credit,
});

const entry = (id: string, date: string, amount: number, reason: string) => ({
  id,
  entry_date: `2031-${date}`,
  posted_at: at(date),
  origin: "by_hand",
  entry_kind: "ordinary",
  amount,
  reason,
  reference: null,
  posted_by: RUTH,
  approved_by: null,
  source_family: null,
  source_event: null,
  source_kind: null,
  source_id: null,
  release_sequence: null,
  correction: null,
  corrects_entry_id: null,
  corrected_by_entry_id: null,
  corrected_as: null,
  corrected_on: null,
  returns_entry_id: null,
  returned_by_entry_id: null,
  policy_version: 1,
});

const balancesOf = () => [
  figure(BANK, NOT_APPLICABLE, [500, 1000, 300]),
  figure(NET_ASSETS, WITH, [-500, 0, 0]),
  figure(GIFTS, WITH, [0, 0, 1000]),
  figure(RELEASES, WITH, [0, 300, 0]),
  figure(RELEASES, WITHOUT, [0, 0, 300]),
  figure(EXPENSE, WITHOUT, [0, 300, 0], { expense_function: "program" }),
];

export const yearOf = () => ({
  year: {
    legal_entity_id: ENTITY,
    books: 1,
    close: {
      sequence: 24,
      period_start: "2031-12-01",
      closed_at: "2032-01-15T10:11:12.5+00:00",
      closed_by: RUTH,
      chain_sha256: digestOf("a"),
      record_sha256: digestOf("b"),
    },
    year: {
      version: "accounting_year.v1",
      starts_on: "2031-01-01",
      ends_on: "2031-12-31",
      opening_date: "2030-01-01",
      time_zone: "America/New_York",
      entity: { name: NASTY.entity, legal_name: null },
    },
    roles: [
      { account_role: "bank", account_class: "asset" },
      { account_role: "net_assets_with", account_class: "net_assets" },
      { account_role: "contribution_income", account_class: "revenue" },
      {
        account_role: "release_from_restriction",
        account_class: "reclassification",
      },
      { account_role: "expense", account_class: "expense" },
    ],
  },
  lists: {
    people: [{ user_id: RUTH, name: NASTY.person }],
    files: [
      {
        file_id: FILE,
        used_for: "opening",
        file_name: "balances.pdf",
        sha256: digestOf("c"),
        label: NASTY.fileLabel,
        shows: "accountant_schedule",
      },
    ],
    accounts: [
      account(BANK, "1000", NASTY.bankAccount, "bank"),
      account(NET_ASSETS, "3100", "Net assets", "net_assets_with"),
      account(GIFTS, "4000", "Gifts", "contribution_income"),
      account(RELEASES, "4900", "Released", "release_from_restriction"),
      account(EXPENSE, "5000", "Expenses", "expense"),
    ],
    funds: [
      {
        fund_id: GENERAL,
        one_worker: false,
        name: NASTY.fund,
        code: "gen",
        kind: "organization",
        restriction_class: "unrestricted",
        is_active: true,
      },
      {
        fund_id: OTHER,
        one_worker: false,
        name: "Other",
        code: "oth",
        kind: "organization",
        restriction_class: "unrestricted",
        is_active: false,
      },
    ],
    periods: [
      {
        sequence: 24,
        period_start: "2031-12-01",
        from_state: "soft_closed",
        to_state: "hard_closed",
        reason: "Everything is in.",
        changed_at: "2032-01-15T10:11:12.5+00:00",
        changed_by: RUTH,
        statements: [{ code: "pay_runs", text: "Every pay run is in." }],
        cards_text: "We have no organization cards.",
        entry_count: 0,
        entries_sha256: digestOf("d"),
        chain_sha256: digestOf("a"),
        record_sha256: digestOf("b"),
      },
    ],
    period_exceptions: [],
    account_changes: [],
    fund_changes: [],
    policies: [
      {
        family: "core_ledger",
        version: 1,
        effective_from: at("01-01"),
        confirmed_at: at("01-02"),
        confirmed_by: RUTH,
        reason: NASTY.policyReason,
        content: {
          method: "accrual",
          asks_two: false,
          above_cents: 5000,
          none_said: null,
          months: ["january", { extra: true }],
        },
      },
    ],
    opening: [],
    statements: [],
    bank_decisions: [],
    restrictions: [
      {
        fund_id: GENERAL,
        restriction_key: "wells",
        terms_version: 1,
        ends_by: "purpose",
        ends_on: null,
        purpose: "Wells in the north",
        before: 500,
        opened: 0,
        added: 1000,
        released: -300,
        refunded: 0,
        moved: 0,
        other: 0,
      },
    ],
    regions: [
      {
        region: "europe",
        debits: 300,
        credits: 0,
        withheld_debits: 0,
        withheld_credits: 0,
      },
    ],
    figures: balancesOf(),
    next_year: balancesOf().map(({ debits, credits, before, ...one }) => ({
      ...one,
      before: before + debits - credits,
    })),
  },
  rowsInAPage: 5000,
  entries: [
    [entry(GIFT_ENTRY, "03-04", 1000, NASTY.giftReason)],
    [entry(SPENT_ENTRY, "05-06", 600, NASTY.reason)],
  ],
  lines: [
    [
      line(GIFT_ENTRY, 1, BANK, NOT_APPLICABLE, { debit: 1000 }),
      line(GIFT_ENTRY, 2, GIFTS, WITH, { credit: 1000 }),
      line(
        SPENT_ENTRY,
        1,
        EXPENSE,
        WITHOUT,
        { debit: 300 },
        { expense_function: "program", region: "europe" },
      ),
    ],
    [
      line(SPENT_ENTRY, 2, BANK, NOT_APPLICABLE, { credit: 300 }),
      line(SPENT_ENTRY, 3, RELEASES, WITH, { debit: 300 }),
      line(SPENT_ENTRY, 4, RELEASES, WITHOUT, { credit: 300 }),
    ],
  ],
});

export type HeldYear = ReturnType<typeof yearOf>;

type ListName = keyof HeldYear["lists"];

const isList = (held: HeldYear, part: string): part is ListName =>
  Object.hasOwn(held.lists, part);

const askedSchema = z.object({
  p_part: z.string(),
  p_after_id: z.string().nullable(),
  p_after_ordinal: z.number().nullable(),
});

export type Asked = z.infer<typeof askedSchema>;

const pageAfter = <Row>(
  pages: readonly (readonly Row[])[],
  { p_after_id: id, p_after_ordinal: ordinal }: Asked,
  placeOf: (row: Row) => { id: string; ordinal: number | null },
) => {
  const read = pages.findIndex((rows) => {
    const last = rows.at(-1);

    if (last === undefined) {
      return false;
    }

    const place = placeOf(last);

    return place.id === id && place.ordinal === ordinal;
  });

  return {
    rows: [...(pages[read + 1] ?? [])],
    more: read + 2 < pages.length,
  };
};

function foundIn(held: HeldYear, asked: Asked): Json {
  const { p_part: part } = asked;

  if (isList(held, part)) {
    const rows: readonly Json[] = held.lists[part];
    const start = asked.p_after_ordinal ?? 0;
    const end = start + held.rowsInAPage;

    return { rows: rows.slice(start, end), more: end < rows.length };
  }

  switch (part) {
    case "standing": {
      return {};
    }

    case "year": {
      return held.year;
    }

    case "entries": {
      return pageAfter(held.entries, asked, ({ id }) => ({
        id,
        ordinal: null,
      }));
    }

    case "lines": {
      return pageAfter(held.lines, asked, ({ entry_id: id, ordinal }) => ({
        id,
        ordinal,
      }));
    }

    case "open_items": {
      return { rows: [], more: false, reconciliation_id: null, through: null };
    }

    default: {
      throw new Error(`Unexpected part ${part}`);
    }
  }
}

export function withMorePages(held: HeldYear, pages: number) {
  for (let page = 1; page <= pages; page += 1) {
    const id = idOf(7, page);
    held.entries.push([entry(id, "05-06", 10, "Moved within the bank.")]);
    held.lines.push([
      line(id, 1, BANK, NOT_APPLICABLE, { debit: 10 }),
      line(id, 2, BANK, NOT_APPLICABLE, { credit: 10 }),
    ]);
  }

  for (const figureOf of held.lists.figures) {
    if (figureOf.account_id === BANK) {
      figureOf.debits += 10 * pages;
      figureOf.credits += 10 * pages;
    }
  }

  return held;
}

export const exportOf = async (
  held: HeldYear,
  onAsked?: (asked: Asked) => void,
) =>
  await createAuditorExportService(
    { tenantId: idOf(9, 1), correlationId: idOf(9, 2) },
    createClient<Database>("http://database.test", "fixture", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async (input, init) => {
          const asked = askedSchema.parse(
            await new Request(input, init).json(),
          );

          onAsked?.(asked);

          return Response.json({
            outcome: "found",
            part: asked.p_part,
            close_sequence: 24,
            found: foundIn(held, asked),
          });
        },
      },
    }),
  ).makeExport({ legalEntityId: ENTITY, yearStart: "2031-01-01" });
