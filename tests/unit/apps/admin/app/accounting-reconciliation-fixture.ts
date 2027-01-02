import type {
  BankEvidence,
  BankMatch,
  BankSide,
  BookSide,
  FinishedReconciliation,
  Reconciliation,
  ReconciliationFigures,
  Reconciliations,
} from "../../../../../packages/api/src/admin/accounting/reconciliation-answer";
import { ENTITY } from "./accounting-chart-fixture";

export const WORK = "eeeeeeee-0000-4000-8000-000000000001";

export const BANK = "eeeeeeee-0000-4000-8000-000000000002";

export const LEDGER = "bbbbbbbb-0000-4000-8000-000000000000";

export const OTHER_LEDGER = "bbbbbbbb-0000-4000-8000-000000000009";

const id = (kind: string, place: number) =>
  `${kind.repeat(8)}-0000-4000-8000-${String(place).padStart(12, "0")}`;

export const DEPOSIT = id("1", 1);

export const RENT = id("1", 2);

export const FEE = id("1", 3);

export const GIFT = id("2", 1);

export const SECOND_GIFT = id("2", 2);

export const RENT_ENTRY = id("2", 3);

export const CHECK = id("3", 1);

export const MATCH = id("4", 1);

const row = (
  observationId: string,
  date: string,
  amountCents: number,
  description: string,
  extra: Partial<BankSide> = {},
): BankSide => ({
  observationId,
  date,
  amountCents,
  description,
  reference: null,
  counts: true,
  isPending: false,
  matchId: null,
  lineAfter: null,
  ...extra,
});

export const ROWS: BankSide[] = [
  row(DEPOSIT, "2026-02-05", 35_050, "Deposit"),
  row(FEE, "2026-02-27", -1500, "Monthly fee"),
  row(id("1", 4), "2026-02-28", -900, "Card", {
    counts: false,
    isPending: true,
  }),
];

const line = (
  entryId: string,
  date: string,
  amountCents: number,
  extra: Partial<BookSide> = {},
): BookSide => ({
  entryId,
  ordinal: 1,
  openItemId: null,
  date,
  amountCents,
  reference: null,
  reason: null,
  origin: "by_hand",
  fundName: "General",
  matchId: null,
  isMatchedLater: false,
  openInEntry: 1,
  ...extra,
});

export const LINES: BookSide[] = [
  {
    ...line("", "2026-01-25", -20_000, { reference: "Check 502" }),
    entryId: null,
    ordinal: null,
    openInEntry: 0,
    openItemId: CHECK,
    origin: null,
    fundName: null,
  },
  line(GIFT, "2026-02-03", 10_000, { origin: "source_fact" }),
  line(SECOND_GIFT, "2026-02-03", 25_050, { fundName: null }),
];

export const MATCHES: BankMatch[] = [
  {
    matchId: MATCH,
    isBroken: false,
    members: [
      {
        isBank: true,
        entryId: null,
        date: "2026-02-12",
        amountCents: -125_000,
        text: "Rent",
        counts: true,
      },
      {
        isBank: false,
        entryId: RENT_ENTRY,
        date: "2026-02-10",
        amountCents: -125_000,
        text: "Office rent",
        counts: true,
      },
    ],
  },
];

export const FIGURES: ReconciliationFigures = {
  startsOn: "2026-02-01",
  endDate: "2026-02-28",
  beforeCents: 1_050_000,
  closingCents: 958_550,
  hasOpening: true,
  openingBookCents: 1_030_000,
  openingItemsCents: -20_000,
  openingOffCents: 0,
  rows: 3,
  rowsCents: -91_450,
  rowsInCents: 35_050,
  rowsOutCents: -126_500,
  rowsOpen: 2,
  rowsOpenCents: 33_550,
  rowsPending: 1,
  matchesBroken: 0,
  bankOffCents: 0,
  clearedCents: -125_000,
  booksOffCents: -33_550,
  linesOpen: 3,
  linesOpenInCents: 35_050,
  linesOpenOutCents: -20_000,
  bookCents: 940_050,
  funds: [
    { fundId: id("5", 1), fundName: "General", amountCents: 1_015_000 },
    { fundId: id("5", 2), fundName: null, amountCents: -74_950 },
  ],
  refusals: ["rows_open", "books_off"],
};

export const WORKING: Reconciliation = {
  legalEntityId: ENTITY,
  reconciliationId: WORK,
  bankAccountId: BANK,
  bankLabel: "Operating account",
  bankLast4: "4321",
  accountId: LEDGER,
  accountNumber: "1000",
  accountName: "Bank account",
  today: "2026-04-10",
  mayWork: true,
  number: 1,
  state: "working",
  revision: 3,
  changedAt: "2026-03-05T10:00:00Z",
  changedByName: "Ada Finance",
  canReopen: false,
  earlierChangedTo: null,
  earlierChangedState: null,
  matchToTakeApart: null,
  brokenMatches: [],
  figures: FIGURES,
  openingList: [
    {
      openItemId: CHECK,
      date: "2026-01-25",
      reference: "Check 502",
      amountCents: -20_000,
      missingFrom: null,
    },
  ],
  events: [],
  evidenceChanges: [],
  proposals: { total: 0, shown: [], pendingNear: false },
};

export const FINISHED: Reconciliation = {
  ...WORKING,
  state: "finished",
  revision: 5,
  canReopen: true,
  figures: {
    ...FIGURES,
    rowsOpen: 0,
    rowsOpenCents: 0,
    booksOffCents: 0,
    clearedCents: -91_450,
    linesOpen: 1,
    linesOpenInCents: 0,
    bookCents: 938_550,
    refusals: [],
  },
  events: [
    {
      sequence: 1,
      event: "finished",
      reason: "Compared with the paper statement.",
      recordedAt: "2026-03-06T10:00:00Z",
      recordedByName: "Ada Finance",
    },
  ],
};

export const HELD: FinishedReconciliation = {
  reconciliationId: WORK,
  sequence: 1,
  recordedAt: "2026-03-06T10:00:00Z",
  recordedByName: "Ada Finance",
  figures: FINISHED.figures,
  openingList: WORKING.openingList,
  openTotal: 1,
  openList: [
    {
      entryId: null,
      openItemId: CHECK,
      date: "2026-01-25",
      amountCents: -20_000,
      reference: "Check 502",
      reason: null,
    },
  ],
  matchesTotal: 1,
  matches: MATCHES.map(({ members }) => members),
};

export const ALL: Reconciliations = {
  legalEntityId: ENTITY,
  today: "2026-04-10",
  openingDate: "2026-02-01",
  hasOpening: true,
  mayWork: true,
  twoPeople: false,
  twoPeopleOverCents: null,
  ledgerAccounts: [
    {
      accountId: LEDGER,
      number: "1000",
      name: "Bank account",
      isRetired: false,
      hasLines: true,
      openingBookCents: 1_030_000,
    },
    {
      accountId: OTHER_LEDGER,
      number: "1010",
      name: "Savings",
      isRetired: false,
      hasLines: false,
      openingBookCents: 0,
    },
  ],
  bankAccounts: [
    {
      bankAccountId: BANK,
      label: "Operating account",
      last4: "4321",
      currency: "usd",
      linkRevision: 1,
      accountId: LEDGER,
      reconciliations: [],
    },
  ],
};

export const EVIDENCE: BankEvidence = {
  legalEntityId: ENTITY,
  reconciliationId: WORK,
  revision: 4,
  state: "finished",
  closedMonth: null,
  mayAccept: false,
  isAccepted: false,
  changesSha256: "c".repeat(64),
  items: [
    {
      observationId: DEPOSIT,
      change: "gone",
      date: "2026-02-05",
      amountCents: 35_050,
      description: "Deposit",
    },
  ],
  found: 1,
  exceptions: [],
};
