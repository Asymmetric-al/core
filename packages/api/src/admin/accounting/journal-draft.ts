import { compareTexts } from "./journal-order";

import type { JsonText } from "./journal-amounts";
import type { FundDimension } from "./journal-books";
import type { JournalKind, JournalProvider } from "./journal-entry";
import type { JournalRole, ProviderAccount } from "./journal-input";
import type { ReportWait } from "./journal-waits";

export interface DraftLine {
  readonly side: "debit" | "credit";
  readonly role: JournalRole;
  readonly fundId: string | null;
  readonly account: ProviderAccount;
  readonly dimensions: readonly FundDimension[];
  readonly cents: number;
  readonly description: string;
}

export interface DraftJournal {
  readonly reference: string;
  readonly title: string;
  readonly date: string;
  readonly sequence: number;
  readonly link: string;
  readonly lines: readonly DraftLine[];
}

export interface ProviderRules {
  readonly provider: JournalProvider;
  readonly linesPerJournal: number;
  readonly descriptionLength: number;
  readonly dimensionsPerLine: number;
  readonly stripeBalanceByFund: boolean;
  readonly currencyStated: boolean;
  readonly linesAddedByProvider: string | null;
  readonly isAllowed: (account: ProviderAccount) => boolean;
  readonly bankFor:
    | ((
        destinationId: string | null,
        report: ReportWait,
      ) => ProviderAccount | null)
    | null;
  readonly checkSetup: (report: ReportWait) => void;
  readonly dimensionKey: (dimension: FundDimension) => string;
  readonly write: (draft: DraftJournal) => {
    readonly lookup: string;
    readonly body: JsonText;
  };
}

export interface WrittenJournal {
  readonly kind: JournalKind;
  readonly month: string;
  readonly number: number;
  readonly part: number;
  readonly parts: number;
  readonly title: string;
  readonly date: string;
  readonly lines: readonly DraftLine[];
  readonly sources: readonly string[];
}

const ROLE_WORDS: readonly (readonly [JournalRole, string])[] = [
  ["bank", "Payout to the bank"],
  ["payout_in_transit", "Payout on its way"],
  ["processor_clearing", "Stripe balance"],
  ["processor_dispute_receivable", "Money held in disputes"],
  ["promise_receivable", "Promised gifts"],
  ["conditional_gift_liability", "Conditional gifts"],
  ["agent_gift_liability", "Gifts held for others"],
  ["contribution_income", "Gifts"],
  ["refund", "Refunds"],
  ["dispute", "Lost disputes"],
  ["processor_fee", "Processing fees"],
  ["dispute_fee", "Dispute fees"],
];

export const placeOf = (role: JournalRole) =>
  String(ROLE_WORDS.findIndex(([name]) => name === role)).padStart(2, "0");

export const wordsOf = (role: JournalRole) =>
  ROLE_WORDS.find(([name]) => name === role)?.[1] ?? role;

export const KIND_WORDS: Record<JournalKind, string> = {
  gifts: "Gifts",
  refunds: "Refunds and disputes",
  fees: "Processing fees",
  payouts: "Payout",
};

export const monthOf = (date: string) => date.slice(0, 7);

export const inOrder = (lines: readonly DraftLine[]): DraftLine[] =>
  lines
    .map((line, index) => ({
      line,
      key: [
        line.side === "debit" ? "0" : "1",
        placeOf(line.role),
        String(index).padStart(6, "0"),
      ],
    }))
    .sort((left, right) => compareTexts(left.key, right.key))
    .map(({ line }) => line);
