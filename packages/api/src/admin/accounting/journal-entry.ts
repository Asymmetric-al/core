import type { OutsideRole } from "./journal-input";
import type { JournalWait } from "./journal-waits";

export type JournalProvider = "quickbooks" | "xero";

export type JournalKind = "gifts" | "refunds" | "fees" | "payouts";

export interface JournalLine {
  readonly side: "debit" | "credit";
  readonly role: OutsideRole;
  readonly fundId: string | null;
  readonly accountId: string;
  readonly dimensions: readonly string[];
  readonly cents: number;
  readonly description: string;
}

export interface CompiledJournal {
  readonly provider: JournalProvider;
  readonly kind: JournalKind;
  readonly month: string;
  readonly part: number;
  readonly parts: number;
  readonly reference: string;
  readonly lookup: string;
  readonly link: string;
  readonly date: string;
  readonly currency: string;
  readonly currencyStated: boolean;
  readonly lines: readonly JournalLine[];
  readonly sources: readonly string[];
  readonly linesAddedByProvider: string | null;
  readonly body: string;
}

export interface ExpectedBankLine {
  readonly factId: string;
  readonly payoutId: string;
  readonly destinationId: string | null;
  readonly date: string;
  readonly countedOn: string;
  readonly cents: number;
}

export interface SourceWithoutJournal {
  readonly factId: string;
  readonly because:
    | "only_inside_stripe_balance"
    | "payout_came_back"
    | "bank_line_is_the_entry";
}

export type JournalOutcome =
  | {
      readonly outcome: "compiled";
      readonly journals: readonly CompiledJournal[];
      readonly bankLines: readonly ExpectedBankLine[];
      readonly withoutJournal: readonly SourceWithoutJournal[];
    }
  | { readonly outcome: "waits"; readonly waits: readonly JournalWait[] };

export interface ObservedLine {
  readonly side: "debit" | "credit";
  readonly accountId: string | null;
  readonly dimensions: readonly string[];
  readonly cents: number;
}

export interface ObservedJournal {
  readonly id: string;
  readonly revision: string | null;
  readonly reference: string | null;
  readonly link: string | null;
  readonly date: string;
  readonly currency: string | null;
  readonly status: string;
  readonly taxCents: number;
  readonly cashBasis: "shown" | "hidden";
  readonly lineAmounts: string;
  readonly lines: readonly ObservedLine[];
}

export interface UnreadableJournal {
  readonly id: string | null;
  readonly reference: string | null;
  readonly link: string | null;
  readonly revision: string | null;
  readonly at: readonly string[];
}

export type JournalReading =
  | { readonly state: "read"; readonly journal: ObservedJournal }
  | { readonly state: "deleted"; readonly id: string }
  | ({ readonly state: "unreadable" } & UnreadableJournal);
