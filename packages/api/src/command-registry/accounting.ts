import "server-only";

import {
  periodChangeScopeSchema,
  reportGapsScopeSchema,
  reportScopeSchema,
} from "../admin/accounting/asked";
import { periodChangedSchema } from "../admin/accounting/periods-answer";
import {
  reportAnswerForAgentsSchema,
  reportAnswerSchema,
  reportGapsAnswerSchema,
} from "../admin/accounting/reports-answer";
import { defineEntry } from "./entry";

export const ACCOUNTING_REPORT_READ = defineEntry({
  name: "accounting.report.read",
  kind: "read",
  label: "Accounting report",
  meaning:
    "A working report showing what each account and fund holds in the books kept in Asym for the months you choose in one fiscal year. Amounts are in cents: 12345 means 123.45. The answer names their currency.",
  links: [{ verb: "is explained by", to: "accounting.report_gaps.read" }],
  notSameAs: ["A tax form", "An audited statement"],
  capability: "accounting.view",
  roleClasses: ["staff"],
  input: reportScopeSchema,
  answer: reportAnswerSchema,
  serverFills: ["legalEntityId"],
  agents: {
    open: true,
    tier: 1,
    answer: reportAnswerForAgentsSchema,
    leftOut:
      "The names of accounts, funds and designations are left out, because people type them and a name can say who a protected worker is. A person sees them on the page.",
  },
});

export const ACCOUNTING_REPORT_GAPS_READ = defineEntry({
  name: "accounting.report_gaps.read",
  kind: "read",
  label: "What a report may be missing",
  meaning:
    "Counts what Asym knows to be missing or unfinished in the books up to a month, such as gifts that aren’t released and shared costs that aren’t divided. It names the currency of the books and the months of those shared costs.",
  links: [],
  notSameAs: ["A list of errors", "Proof that nothing else is missing"],
  capability: "accounting.view",
  roleClasses: ["staff"],
  input: reportGapsScopeSchema,
  answer: reportGapsAnswerSchema,
  serverFills: ["legalEntityId"],
  agents: {
    open: true,
    tier: 1,
    answer: reportGapsAnswerSchema,
    leftOut: null,
  },
});

export const ACCOUNTING_MONTH_CHANGE = defineEntry({
  name: "accounting.month.change",
  kind: "command",
  label: "Close or reopen a month",
  meaning:
    "Soft closes a month that is over, or reopens a closed one, and keeps the reason you give.",
  links: [{ verb: "changes what is final in", to: "accounting.report.read" }],
  notSameAs: ["A hard close"],
  capability: "accounting.manage_setup",
  roleClasses: ["staff"],
  input: periodChangeScopeSchema,
  answer: periodChangedSchema,
  serverFills: ["legalEntityId"],
  agents: {
    open: false,
    because: "Closing and reopening a month belongs to a person.",
  },
});
