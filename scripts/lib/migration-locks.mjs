import {
  knownRelation,
  survivingChecks,
  tableName,
  trackRelation,
  transactionTracker,
} from "./migration-lock-state.mjs";
import {
  ALTER_TABLE_RE,
  countNewlines,
  hasIssueAndReason,
  hasIssueKey,
  leadingCommentLines,
  splitStatementsWithLines,
  stripCommentsAndLiteralsFromSql,
} from "./migration-sql.mjs";
import {
  IDENTIFIER_SOURCE,
  QUALIFIED_NAME_SOURCE,
  extractBalancedParens,
  normalizeArgList,
  normalizeParameterType,
  normalizeQualifiedName,
  splitTopLevelCommas,
} from "./sql-signature.mjs";

export const LOCK_REVIEWED_HEADER = "-- LOCK-REVIEWED: issue=AL-#### <reason>";
export const LOCK_RULE_LOCATION = 'supabase/AGENTS.md, "Locks on large tables"';

export const LARGE_TABLES = Object.freeze({
  "private.bank_evidence_observations":
    "one row per line of every imported bank statement, kept for good",
  "private.bank_reconciliation_members":
    "one row per bank row and per line of the books in every bank reconciliation, kept for good",
  "private.bank_statement_repeats":
    "one row per statement line that was already here, kept for good",
  "private.processor_payouts":
    "one or more rows per payout of every connected account, kept for good",
  "private.settlement_components":
    "one or more rows per balance movement of every connected account, kept for good",
  "private.settlement_snapshots":
    "one or more rows per payout whose list the provider completed, kept for good",
  "private.settlement_snapshot_members":
    "one row per balance movement of every kept payout list, kept for good",
  "public.donors":
    "one row per donor in every tenant, added by giving, imports and merges",
  "public.households": "one per household in every organization",
  "public.household_members": "every membership, including ended intervals",
  "public.org_profiles": "one per organization recorded in the CRM",
  "public.org_contacts":
    "every contact relationship, including ended intervals",
  "public.parties":
    "one row per person or organisation any record in a tenant names",
  "public.posted_gifts":
    "the posted ledger, one row per gift, kept for good and never deleted",
  "public.posted_gift_lines":
    "one or more rows per posted gift, kept for good with the ledger",
  "public.posted_gift_entries":
    "the ledger's entries, several rows per posted gift and per correction",
  "public.posted_gift_successors":
    "one row per correction or void of a posted gift, kept with the ledger",
  "private.gift_change_days":
    "one row per refund or dispute movement on a posted gift, kept with the ledger",
  "private.accounting_posting_intents":
    "one row per posted gift handed to the books, kept for good with its balanced effect",
  "private.accounting_effect_lines":
    "two or more rows per posted gift handed to the books, its balanced debits and credits",
  "private.accounting_coverage_units":
    "one or more rows per posted gift handed to the books, the lines each effect covers",
  "private.accounting_releases":
    "one row per release of up to a hundred gifts to the books, kept for good with the reviewed text",
  "private.accounting_release_gifts":
    "one row per posted gift released to the books, kept for good",
  "private.accounting_evidence_artifacts":
    "one row per release to the books, its evidence text, kept for good",
  "private.accounting_entries":
    "one row per entry in books kept in Asym, kept for good and never changed",
  "private.accounting_entry_lines":
    "two or more rows per entry in books kept in Asym, its debits and credits",
  "private.accounting_release_reviews":
    "one row per decision to leave a donor restriction unreleased in books kept in Asym, kept for good",
  "private.field_account_gift_work":
    "one row for each posted gift whose Field Account effect still needs work",
  "private.field_account_occurrences":
    "one row per thing that happened to a posted gift under a Field Account, kept for good",
  "private.field_account_entries":
    "two or more rows per occurrence under a Field Account, its two sides, never changed",
  "private.field_account_coverage":
    "one or more rows per occurrence under a Field Account, the facts of Giving it counts",
  "private.field_account_ingestion":
    "one row per occurrence under a Field Account once a close has looked at it, its place in the order of arrival, never changed",
  "private.field_account_close_items":
    "one row per occurrence that a support cycle covered, kept for good and never changed",
  "private.field_account_close_lines":
    "one row per Field Account in every closed support cycle, kept for good and never changed",
  "public.contribution_dating_facts":
    "one row per posted gift and per date correction, kept with the ledger",
  "public.gift_receipt_facts":
    "one row per receipted gift and per correction, kept for the tax record",
  "public.staged_gifts":
    "one row per gift waiting for finance review, from every channel",
  "public.donations":
    "one row per online donation and per recurring charge in every tenant",
  "public.donation_saga_outbox":
    "one row per donation the giving saga hands on, with its retries",
  "public.stripe_raw_events":
    "every signed Stripe webhook event, stored before it is processed",
  "public.workflow_dispatch_requests":
    "one row per request to hand work to workflow orchestration",
  "public.notification_queue":
    "one row per notification queued for a donor in every tenant",
  "public.email_send_logs":
    "one row per email the platform sends, with its delivery status",
  "authz.agent_authorization_requests":
    "one row per authorization attempt, including every uncompleted request",
  "authz.agent_tokens":
    "one row per access token of every agent, several an hour while a program works",
  "public.audit_logs":
    "one row per audited action in every tenant, kept for the audit trail",
  "public.email_events":
    "one row per delivery event the mail provider reports, several per email sent",
  "private.mail_frozen_messages":
    "one row per newsletter copy and Support reply the platform sends, kept after its text is cleared",
  "public.stripe_connect_events":
    "every Stripe Connect webhook event with its payload, stored before it is processed",
  "public.staged_gift_audit_events":
    "one row per action taken on a staged gift, kept for the audit trail",
  "public.contribution_operation_audit_events":
    "one row per operation on a contribution, kept for the audit trail",
  "public.gift_receipt_records":
    "one receipt record per online donation, with a frozen snapshot of the gift",
  "public.account_links":
    "one row per sign-in account linked to a person in a tenant, added at every account claim",
  "private.crm_duplicate_filings":
    "one row per person an import added beside somebody it might be, kept so a second try gets the same answer",
  "private.import_bindings":
    "one row per imported gift and per imported person, kept so an import can run again",
  "private.donor_giving":
    "one row per donor, its giving totals rewritten by every posting",
  "private.donor_email_provenance":
    "one row per donor address, recording where it came from",
  "private.giving_month":
    "one row per tenant, currency, month and shard, written by every posting",
  "private.receipt_reissues":
    "one row per reissued receipt of a posted gift, kept for the tax record",
  "public.payment_observations":
    "one row per payment effect the provider reports, from every payment event",
  "private.listed_payment_invoices":
    "one row per listed payment without a gift in Core whose invoice the provider listing settled",
  "public.gift_receipt_files":
    "one receipt file per receipt fact version, for every receipted gift and correction",
  "public.donation_intake_lines":
    "one or more rows per online gift, the lines the donor chose",
  "public.donation_intake_contacts":
    "one row per online gift, the contact the donor gave",
  "public.staged_gift_allocations":
    "one or more rows per staged gift, its fund and worker allocations",
  "authz.memberships":
    "one row per person's role in a tenant, added for every donor who signs in",
  "public.profiles":
    "one row per sign-in account, added for every donor who signs in",
  "public.contribution_notification_events":
    "one row per notification sent about a contribution",
  "public.donor_activities":
    "the donor timeline, rows added as each donor gives and is contacted",
  "public.donor_feed_preferences":
    "one row per donor who chooses what the feed shows and sends",
  "public.donor_pledges": "one row per pledge a donor makes",
  "public.donor_provider_customers":
    "one row per donor and payment provider customer, added by online giving",
  "public.external_identifiers":
    "one row per identifier another system gave a donor, Party or fund, added by every import",
  "public.follower_requests":
    "one row per request by a donor to follow a worker",
  "public.follows": "one row per donor following a worker",
  "public.missionary_tasks":
    "the workers' tasks, rows added about each donor over time",
  "private.ministry_update_create_keys":
    "one row per created ministry update, kept until the update is deleted",
  "public.pledge_charge_attempts":
    "one row per charge attempt of every recurring pledge",
  "public.recurring_groups": "one row per recurring gift a donor sets up",
  "private.recurring_proofs":
    "one row per monthly-gift proof request, kept across ended and proven requests",
  "private.crm_donor_giving":
    "one row per donor, its kept giving totals rewritten by every posting",
  "public.communication_events":
    "one row per message sent to or received from a person, kept as the contact history",
  "public.communication_event_relations":
    "one or more rows per message, the records it is about",
  "private.outside_journal_sources":
    "one row per Support conversation while the journal runs, kept across a handover",
  "private.workflow_mail_outcomes":
    "one row per receipt or attachment request whose outcome no delivery log holds",
  "public.imports_migration_deletion_log":
    "one row per deleted import file, kept as evidence of the deletion",
  "public.workflow_chunk_leases":
    "one row per chunk of every long import or send, kept with its result",
  "public.imports_migration_staged_rows":
    "one row per file row of every checked import plan, up to millions in one file",
  "public.imports_migration_plan_edits":
    "one entry per cell correction or deliberate row exclusion",
  "public.imports_migration_plan_edit_values":
    "one pair of values per corrected cell until retention removes it",
  "public.imports_migration_plan_decisions":
    "one row per decision about a file row of a checked import plan",
  "public.imports_migration_held_rows":
    "one row per file row that is held for review in a checked import plan",
  "public.imports_migration_held_reviews":
    "one row per held row somebody reviewed, kept as run evidence",
  "public.imports_migration_import_effects":
    "one row per write of an import on a person, several for each file row, kept as run evidence",
  "public.imports_migration_reversal_prior_values":
    "one row per value an import changed, until the time to request an import reversal ends",
  "public.imports_migration_import_reversals":
    "one row per attempt to take an import back, kept as run evidence",
  "public.imports_migration_reversal_items":
    "one row per correction of an import reversal, up to one for each effect of the import",
  "public.imports_migration_reversal_outcomes":
    "one row per correction of a confirmed import reversal, kept as run evidence",
  "public.imports_migration_reversal_steps":
    "one row per decision or event of an import reversal, kept as run evidence",
  "public.imports_migration_job_turns":
    "one row per turn of a long import job, kept as run evidence",
  "public.imports_migration_uploads":
    "one row per file that somebody starts to send for an import",
  "public.crm_relationships":
    "every stored relationship and assignment, including ended rows",
  "public.crm_audit_events":
    "one row per change to a CRM record, kept as its history",
  "private.crm_audit_values":
    "one pair of erasable snapshots per CRM audit event",
  "public.crm_person_receipts":
    "one row per person made by a call, added for every row of an import",
  "public.crm_shared_mailboxes":
    "one row per person who shares an e-mail address, added by an import beside its holder",
  "public.imports_migration_row_outcomes":
    "one row per file row an import has dealt with, kept as run evidence",
  "public.imports_migration_storage_holds":
    "one row per step of a legal hold on a stored import file, kept as evidence",
  "public.imports_migration_sweep_runs":
    "one row per organization and day, kept as evidence of the retention sweep",
  "public.imports_migration_sweep_findings":
    "one row per change of what the retention sweep answers for an import, kept as evidence",
  "public.imports_migration_left_out_fields":
    "at most one row per field and run of an import, kept as run evidence",
  "public.imports_migration_row_duplicates":
    "one row per person an import added after an uncertain match, kept as run evidence",
  "public.media_uses":
    "one row per picture in every published page release and approved update",
  "private.cms_media_site_uses":
    "one row per answer, confirmation or withdrawal for a picture on a website, kept as evidence",
  "private.cms_media_release_answers":
    "one row per picture in every published page release, kept as evidence",
  "private.mail_receiving_arrivals":
    "one row per message that arrives at an organization's own signed address, for each Resend account it came through",
  "private.mail_receiving_origins":
    "one row per message that arrived at an organization's own signed address and was read",
  "private.site_address_receipts":
    "one row per confirmed repair or replacement of a page address, kept as evidence",
});

export const LOCK_KINDS = Object.freeze({
  INDEX_NOT_CONCURRENT: {
    detail:
      "a plain CREATE INDEX blocks every write to the table while it builds",
    safe: "CREATE INDEX CONCURRENTLY in a file of its own with no BEGIN, preceded only by DROP INDEX CONCURRENTLY IF EXISTS of the same index",
  },
  CONSTRAINT_VALIDATES_IN_PLACE: {
    detail:
      "the new constraint is checked against every row while the table is locked",
    safe: "add it NOT VALID, then ALTER TABLE ... VALIDATE CONSTRAINT in a later migration",
  },
  CONSTRAINT_BUILDS_INDEX: {
    detail: "the constraint builds its index while every write is blocked",
    safe: "build the unique index with CREATE INDEX CONCURRENTLY in a file of its own, then ADD CONSTRAINT ... UNIQUE USING INDEX in a later migration; PRIMARY KEY USING INDEX only on columns already NOT NULL or behind a validated CHECK (column IS NOT NULL), because otherwise it reads every row under lock, as SET NOT NULL does",
  },
  SET_NOT_NULL_SCANS: {
    detail:
      "SET NOT NULL reads every row under an exclusive lock unless a validated CHECK (column IS NOT NULL) already proves it",
    safe: "add CHECK (column IS NOT NULL) NOT VALID, VALIDATE CONSTRAINT it in a later migration, then SET NOT NULL",
  },
  ADD_COLUMN_VOLATILE_DEFAULT: {
    detail:
      "a volatile default, serial, identity or stored generated column rewrites the whole table under an exclusive lock",
    safe: "add the column with no default or a constant one, then fill it in keyed batches from a job",
  },
  UPDATE_IN_MIGRATION: {
    detail:
      "the migration changes rows in one transaction, holding their locks until it commits",
    safe: "backfill in keyed batches from a job, not in the migration",
  },
  DELETE_IN_MIGRATION: {
    detail:
      "the migration deletes rows in one transaction, holding their locks until it commits",
    safe: "prune in keyed batches from a job, not in the migration",
  },
  MERGE_IN_MIGRATION: {
    detail:
      "the migration merges rows in one transaction, holding their locks until it commits",
    safe: "backfill in keyed batches from a job, not in the migration",
  },
  INSERT_IN_MIGRATION: {
    detail:
      "the migration inserts rows from a query, or updates rows on conflict, in one transaction, holding their locks until it commits",
    safe: "backfill in keyed batches from a job, not in the migration; literal VALUES rows with no DO UPDATE are free",
  },
  DYNAMIC_SQL_NAMES_LARGE_TABLE: {
    detail:
      "dynamic statement names a large table: the block runs EXECUTE and its text names the table, so the check cannot read what it does to it",
    safe: "write the statement out where the check can read it, or move the work to a job",
  },
  LOCK_TABLE: {
    detail: "LOCK TABLE holds the lock it names until the file commits",
    safe: "take no explicit lock on a large table in a migration; each statement takes the lock it needs for as long as it runs",
  },
  REINDEX_NOT_CONCURRENT: {
    detail:
      "REINDEX without CONCURRENTLY blocks every write to the table while it rebuilds",
    safe: "REINDEX ... CONCURRENTLY in a file of its own with no BEGIN",
  },
  CLUSTER_REWRITES_TABLE: {
    detail:
      "CLUSTER rewrites the whole table under an ACCESS EXCLUSIVE lock, which blocks reads and writes",
    safe: "leave the physical order alone in a migration; an index serves the order a reader needs",
  },
  VACUUM_FULL_REWRITES_TABLE: {
    detail:
      "VACUUM FULL rewrites the whole table under an ACCESS EXCLUSIVE lock, which blocks reads and writes",
    safe: "a plain VACUUM, which blocks neither reads nor writes, or leave it to autovacuum",
  },
  PERSISTENCE_REWRITES_TABLE: {
    detail:
      "SET LOGGED or SET UNLOGGED rewrites the whole table under an ACCESS EXCLUSIVE lock",
    safe: "leave a large table's persistence alone in a migration",
  },
  COLUMN_TYPE_REWRITES_TABLE: {
    detail:
      "ALTER COLUMN ... TYPE holds an ACCESS EXCLUSIVE lock and, unless the old values convert without one, rewrites the table and its indexes",
    safe: "add a column of the new type, fill it in keyed batches from a job, then move readers to it and drop the old column in a later contract migration",
  },
  CONCURRENT_INDEX_IN_TRANSACTION: {
    detail:
      "CREATE INDEX CONCURRENTLY and REINDEX CONCURRENTLY cannot run inside a transaction block",
    safe: "remove BEGIN and COMMIT and give the build a file of its own",
  },
  CONCURRENT_INDEX_NOT_ALONE: {
    detail:
      "a concurrent build commits on its own, so a later failure leaves the file half applied, and a failed build leaves an invalid index",
    safe: "move the build to a file of its own, preceded only by DROP INDEX CONCURRENTLY IF EXISTS of the same index",
  },
  CONCURRENT_INDEX_IF_NOT_EXISTS: {
    detail:
      "IF NOT EXISTS keeps the invalid index a failed build leaves, so a re-run succeeds without building it",
    safe: "precede the build with DROP INDEX CONCURRENTLY IF EXISTS of the same index",
  },
});

const IDENT = IDENTIFIER_SOURCE;
const NAME = `(${QUALIFIED_NAME_SOURCE})`;

const CREATE_INDEX_RE = new RegExp(
  `^CREATE\\s+(?:UNIQUE\\s+)?INDEX\\s+(CONCURRENTLY\\s+)?(IF\\s+NOT\\s+EXISTS\\s+)?(?:(${IDENT})\\s+)?ON\\s+(?:ONLY\\s+)?${NAME}`,
  "i",
);

const DROP_INDEX_CONCURRENTLY_RE = new RegExp(
  `^DROP\\s+INDEX\\s+CONCURRENTLY\\s+IF\\s+EXISTS\\s+${NAME}\\s*$`,
  "i",
);

const BODY_COMMAND_PREFIX_RE =
  /(?:^|\b(?:BEGIN|THEN|ELSE|LOOP)\b)\s*(?=(?:ALTER|CREATE|DROP|LOCK|REINDEX|CLUSTER)\b)/i;

const LOCK_RE =
  /^LOCK\b(?:\s+TABLE\b)?\s+([\s\S]+?)(?:\s+IN\s+[A-Z\s]+?\s+MODE)?(?:\s+NOWAIT)?\s*$/i;

const LOCKED_TABLE_RE = new RegExp(`^(?:ONLY\\s+)?${NAME}(?:\\s*\\*)?$`, "i");

const REINDEX_RE = new RegExp(
  `^REINDEX\\s*(?:\\(([^)]*)\\)\\s*)?(INDEX|TABLE|SCHEMA|DATABASE|SYSTEM)\\b\\s*(CONCURRENTLY\\b\\s*)?${NAME}?`,
  "i",
);

const CLUSTER_RE = new RegExp(
  `^CLUSTER\\b\\s*(?:\\([^)]*\\)\\s*)?(?:VERBOSE\\b\\s*)?(?:${NAME}(?:\\s+(USING|ON)\\s+${NAME})?)?\\s*$`,
  "i",
);

const VACUUM_RE = /^VACUUM\b\s*(?:\(([^)]*)\))?([\s\S]*)$/i;
const VACUUM_WORD_RE = /^(FULL|FREEZE|VERBOSE|ANALYZE|ANALYSE)\b\s*/i;
const VACUUMED_TABLE_RE = new RegExp(`^${NAME}`, "i");
const SET_PERSISTENCE_RE = /^SET\s+(?:UN)?LOGGED$/i;

const ALTER_COLUMN_TYPE_RE = new RegExp(
  `^ALTER\\s+(?:COLUMN\\s+)?${IDENT}\\s+(?:SET\\s+DATA\\s+)?TYPE\\b`,
  "i",
);

const UPDATE_RE = new RegExp(
  `\\bUPDATE\\s+(?:ONLY\\s+)?${NAME}(?:\\s*\\*)?(?:\\s+(?:AS\\s+)?${IDENT})?\\s+SET\\b`,
  "gi",
);

const DELETE_RE = new RegExp(`\\bDELETE\\s+FROM\\s+(?:ONLY\\s+)?${NAME}`, "gi");
const MERGE_RE = new RegExp(`\\bMERGE\\s+INTO\\s+(?:ONLY\\s+)?${NAME}`, "gi");

const INSERT_RE = new RegExp(
  `\\bINSERT\\s+INTO\\s+${NAME}(?:\\s+AS\\s+${IDENT})?`,
  "gi",
);

const ROUTINE_RE = new RegExp(
  `^CREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:FUNCTION|PROCEDURE)\\s+${NAME}\\s*\\(`,
  "i",
);

const ROUTINE_BODY_RE = /\bAS\s+\$(\d+)\$/i;
const ATOMIC_BODY_RE = /\bBEGIN\s+ATOMIC\b/i;

const CALL_RE = new RegExp(
  `(?<![\\w$."])(${QUALIFIED_NAME_SOURCE})\\s*\\(`,
  "g",
);

const RUNS_CALLS_RE =
  /^(?:SELECT|CALL|WITH|INSERT|UPDATE|DELETE|MERGE|VALUES)\b/i;

const NAMES_ROUTINE_RE = /\b(?:FUNCTION|PROCEDURE|ROUTINE|TRIGGER)\b/i;
const DYNAMIC_EXECUTE_RE = /\bEXECUTE\b(?!\s+(?:FUNCTION|PROCEDURE|ON)\b)/i;

const ADD_CONSTRAINT_RE = new RegExp(
  `^ADD\\s+(?:CONSTRAINT\\s+(${IDENT})\\s+)?(CHECK|FOREIGN\\s+KEY|UNIQUE|PRIMARY\\s+KEY|EXCLUDE)\\b([\\s\\S]*)$`,
  "i",
);

const ADD_COLUMN_RE = new RegExp(
  `^ADD\\s+(?:COLUMN\\s+)?(?:IF\\s+NOT\\s+EXISTS\\s+)?${IDENT}\\s+([\\s\\S]+)$`,
  "i",
);

const SET_NOT_NULL_RE = new RegExp(
  `^ALTER\\s+(?:COLUMN\\s+)?(${IDENT})\\s+SET\\s+NOT\\s+NULL\\b`,
  "i",
);

const VALIDATE_RE = new RegExp(`^VALIDATE\\s+CONSTRAINT\\s+(${IDENT})`, "i");
const NOT_NULL_CHECK_RE = new RegExp(`^(${IDENT})\\s+IS\\s+NOT\\s+NULL$`, "i");
const REFERENCES_RE = new RegExp(`\\bREFERENCES\\s+${NAME}`, "i");

const USING_BUILT_INDEX_RE = new RegExp(
  `\\bUSING\\s+INDEX\\s+(?!TABLESPACE\\b)${IDENT}`,
  "i",
);

const CHANGES_ROWS_RE = /^(?:UPDATE|DELETE|MERGE|WITH|INSERT)\b/i;
const SERIAL_TYPE_RE = /^(?:small|big)?serial[248]?\b/i;

const DEFAULT_END_RE =
  /\b(?:NOT\s+NULL|NULL|CHECK|UNIQUE|PRIMARY\s+KEY|REFERENCES|CONSTRAINT|GENERATED|COLLATE)\b/i;

const TYPE_WORDS = "(?:\\s+(?:varying|precision|with|without|time|zone))*";

const CAST_SUFFIX_RE = new RegExp(
  `::\\s*${QUALIFIED_NAME_SOURCE}${TYPE_WORDS}(?:\\s*\\(\\s*\\d+(?:\\s*,\\s*\\d+)?\\s*\\))?(?:\\s*\\[\\s*\\d*\\s*\\])*\\s*$`,
  "i",
);

const TYPED_LITERAL_RE = new RegExp(
  `^[A-Za-z_][A-Za-z0-9_$]*${TYPE_WORDS}\\s*''$`,
  "i",
);

const STABLE_DEFAULT_RE =
  /^(?:(?:pg_catalog\s*\.\s*)?(?:now|transaction_timestamp|statement_timestamp)\s*\(\s*\)|(?:CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME|LOCALTIMESTAMP|LOCALTIME)(?:\s*\(\s*\d+\s*\))?)$/i;

function lineAt(piece, offset) {
  const lead = piece.text.length - piece.text.trimStart().length;

  return piece.line + countNewlines(piece.text, lead, Math.max(lead, offset));
}

function maskNested(text) {
  let out = "";
  let depth = 0;
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);

    if (ch === '"') {
      quoted = !quoted;
      out += ch;
    } else if (quoted) {
      out += " ";
    } else if (ch === "(") {
      depth += 1;
      out += depth === 1 ? ch : " ";
    } else if (ch === ")") {
      out += depth === 1 ? ch : " ";
      depth = Math.max(0, depth - 1);
    } else {
      out += depth > 0 ? " " : ch;
    }
  }

  return out;
}

function enclosedByOneParen(text) {
  const parens = extractBalancedParens(text, 0);

  return parens && parens.endIndex === text.length ? parens.inner : null;
}

function isConstantDefault(expression) {
  let text = expression.trim();

  for (let cast = CAST_SUFFIX_RE.exec(text); cast;) {
    text = text.slice(0, cast.index).trim();
    cast = CAST_SUFFIX_RE.exec(text);
  }

  if (text === "") {
    return false;
  }

  if (/^[+-]/.test(text)) {
    return isConstantDefault(text.slice(1));
  }

  if (/^(?:NULL|TRUE|FALSE)$/i.test(text)) {
    return true;
  }

  if (/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) {
    return true;
  }

  if (/^(?:[EBXN]|U&)?''$/i.test(text) || /^\$\d+\$$/.test(text)) {
    return true;
  }

  if (TYPED_LITERAL_RE.test(text) || STABLE_DEFAULT_RE.test(text)) {
    return true;
  }

  const inner = text.startsWith("(") ? enclosedByOneParen(text) : null;

  if (inner !== null) {
    return isConstantDefault(inner);
  }

  const array = /^ARRAY\s*\[([\s\S]*)\]$/i.exec(text);

  if (array) {
    return splitTopLevelCommas(array[1]).every(
      (element) => element.trim() === "" || isConstantDefault(element),
    );
  }

  const cast = /^CAST\s*\(([\s\S]*)\s+AS\s+[^()]+(?:\([^()]*\))?\s*\)$/i.exec(
    text,
  );

  return cast ? isConstantDefault(cast[1]) : false;
}

function parentHazard(child, text) {
  const target = REFERENCES_RE.exec(text);
  const parent = target ? tableName(target[1]) : child;

  return parent === child
    ? []
    : [{ kind: "CONSTRAINT_VALIDATES_IN_PLACE", table: parent, child }];
}

function columnHazards(table, definition) {
  const masked = maskNested(definition);
  const kinds = [];

  if (
    SERIAL_TYPE_RE.test(definition.trim()) ||
    (/\bGENERATED\b/i.test(masked) && !/\bVIRTUAL\b/i.test(masked))
  ) {
    kinds.push("ADD_COLUMN_VOLATILE_DEFAULT");
  }

  const defaultMatch = /\bDEFAULT\b/i.exec(masked);

  if (defaultMatch) {
    const after = defaultMatch.index + defaultMatch[0].length;

    const start =
      after +
      (masked.slice(after).length - masked.slice(after).trimStart().length);

    const end = DEFAULT_END_RE.exec(masked.slice(start + 1));

    const expression = definition.slice(
      start,
      end ? start + 1 + end.index : definition.length,
    );

    if (
      !isConstantDefault(expression) &&
      !kinds.includes("ADD_COLUMN_VOLATILE_DEFAULT")
    ) {
      kinds.push("ADD_COLUMN_VOLATILE_DEFAULT");
    }
  }

  const hazards = kinds.map((kind) => ({ kind, table }));
  const key = Boolean(defaultMatch) && /\bREFERENCES\b/i.test(masked);

  if (/\bCHECK\b/i.test(masked) || key) {
    hazards.push({ kind: "CONSTRAINT_VALIDATES_IN_PLACE", table });
  }

  if (key) {
    hazards.push(...parentHazard(table, definition));
  }

  if (/\b(?:UNIQUE|PRIMARY\s+KEY)\b/i.test(masked)) {
    hazards.push({ kind: "CONSTRAINT_BUILDS_INDEX", table });
  }

  return hazards;
}

function constraintsOf(state, table) {
  if (!state.notNullChecks.has(table)) {
    state.notNullChecks.set(table, new Map());
  }

  return state.notNullChecks.get(table);
}

function constraintHazards(table, constraint, state, canProve) {
  const [, rawName, rawKind, rest] = constraint;
  const kind = rawKind.toUpperCase().replaceAll(/\s+/g, " ");
  const notValid = /\bNOT\s+VALID\b/i.test(maskNested(rest));

  if (kind === "CHECK") {
    const open = rest.indexOf("(");
    const parens = open === -1 ? null : extractBalancedParens(rest, open);
    const column = parens && NOT_NULL_CHECK_RE.exec(parens.inner.trim());

    if (canProve && rawName && column) {
      constraintsOf(state, table).set(normalizeQualifiedName(rawName), {
        column: normalizeQualifiedName(column[1]),
        valid: !notValid,
      });
    }

    return notValid ? [] : [{ kind: "CONSTRAINT_VALIDATES_IN_PLACE", table }];
  }

  if (kind === "FOREIGN KEY") {
    return notValid
      ? []
      : [
          { kind: "CONSTRAINT_VALIDATES_IN_PLACE", table },
          ...parentHazard(table, rest),
        ];
  }

  if (kind === "EXCLUDE") {
    return [{ kind: "CONSTRAINT_BUILDS_INDEX", table }];
  }

  return USING_BUILT_INDEX_RE.test(rest)
    ? []
    : [{ kind: "CONSTRAINT_BUILDS_INDEX", table }];
}

function alterTableHazards(statement, state, scope, via) {
  const match = ALTER_TABLE_RE.exec(statement);

  if (!match) {
    return [];
  }

  const table = tableName(match[1]);
  const hazards = [];
  const actions = splitTopLevelCommas(match[2]).map((action) => action.trim());
  const known = knownRelation(match[1], state, scope);
  const canProve = known && scope !== "conditional" && !via;

  const proven = survivingChecks(
    state,
    table,
    actions,
    via?.created ?? state.created,
  );

  for (const action of actions) {
    const constraint = ADD_CONSTRAINT_RE.exec(action);
    const column = constraint ? null : ADD_COLUMN_RE.exec(action);
    const notNull = SET_NOT_NULL_RE.exec(action);
    const validate = VALIDATE_RE.exec(action);

    if (constraint) {
      hazards.push(...constraintHazards(table, constraint, state, canProve));
    } else if (column) {
      hazards.push(...columnHazards(table, column[1]));
    } else if (notNull) {
      const name = normalizeQualifiedName(notNull[1]);

      if (!known || !proven.has(name)) {
        hazards.push({ kind: "SET_NOT_NULL_SCANS", table });
      }
    } else if (SET_PERSISTENCE_RE.test(action)) {
      hazards.push({ kind: "PERSISTENCE_REWRITES_TABLE", table });
    } else if (ALTER_COLUMN_TYPE_RE.test(action)) {
      hazards.push({ kind: "COLUMN_TYPE_REWRITES_TABLE", table });
    } else if (canProve && validate) {
      const check = constraintsOf(state, table).get(
        normalizeQualifiedName(validate[1]),
      );

      if (check) {
        check.valid = true;
      }
    }
  }

  return hazards;
}

function optionOn(options, word) {
  const on = new RegExp(`^\\s*${word}(?:\\s+(?:TRUE|ON|YES|1))?\\s*$`, "i");

  return (options ?? "").split(",").some((option) => on.test(option));
}

function lockedTables(text) {
  const match = LOCK_RE.exec(text);

  if (!match) {
    return [];
  }

  return splitTopLevelCommas(match[1])
    .map((part) => LOCKED_TABLE_RE.exec(part.trim()))
    .filter(Boolean)
    .map((name) => tableName(name[1]));
}

function reindexHazards(match, indexTables, listed, inTransaction) {
  const [, options, rawScope, concurrently, rawName] = match;
  const scope = rawScope.toUpperCase();
  const concurrent = concurrently || optionOn(options, "CONCURRENTLY");

  if ((concurrent && !inTransaction) || scope === "SYSTEM") {
    return [];
  }

  const kind = concurrent
    ? "CONCURRENT_INDEX_IN_TRANSACTION"
    : "REINDEX_NOT_CONCURRENT";

  if (scope === "DATABASE") {
    return [{ kind, label: "every listed table in the database" }];
  }

  if (!rawName) {
    return [];
  }

  if (scope === "TABLE") {
    return [{ kind, table: tableName(rawName) }];
  }

  if (scope === "SCHEMA") {
    const schema = normalizeQualifiedName(rawName);

    return [...listed].some((table) => table.startsWith(`${schema}.`))
      ? [{ kind, label: `every listed table in schema ${schema}` }]
      : [];
  }

  const index = tableName(rawName);
  const table = indexTables.get(index);

  return [
    table
      ? { kind, table }
      : { kind, label: `index ${index}, whose table the file does not name` },
  ];
}

function vacuumFullTargets(text) {
  const match = VACUUM_RE.exec(text);
  let full = optionOn(match[1], "FULL");
  let rest = match[2].trim();

  for (let word = VACUUM_WORD_RE.exec(rest); word;) {
    if (/^FULL$/i.test(word[1])) {
      full = true;
    }

    rest = rest.slice(word[0].length);
    word = VACUUM_WORD_RE.exec(rest);
  }

  if (!full) {
    return null;
  }

  return splitTopLevelCommas(rest)
    .map((part) => VACUUMED_TABLE_RE.exec(part.trim()))
    .filter(Boolean)
    .map((name) => tableName(name[1]));
}

function outrightHazards(text, indexTables, listed, inTransaction) {
  if (/^LOCK\b/i.test(text)) {
    return lockedTables(text).map((table) => ({ kind: "LOCK_TABLE", table }));
  }

  const reindex = REINDEX_RE.exec(text);

  if (reindex) {
    return reindexHazards(reindex, indexTables, listed, inTransaction);
  }

  const cluster = CLUSTER_RE.exec(text);

  if (cluster) {
    const kind = "CLUSTER_REWRITES_TABLE";

    if (!cluster[1]) {
      return [{ kind, label: "every table clustered before" }];
    }

    const onTable = cluster[2]?.toUpperCase() === "ON";

    return [{ kind, table: tableName(onTable ? cluster[3] : cluster[1]) }];
  }

  if (/^VACUUM\b/i.test(text)) {
    const targets = vacuumFullTargets(text);
    const kind = "VACUUM_FULL_REWRITES_TABLE";

    if (!targets) {
      return [];
    }

    return targets.length > 0
      ? targets.map((table) => ({ kind, table }))
      : [{ kind, label: "every listed table in the database" }];
  }

  return null;
}

function insertTakesRowsFromQuery(text, match, next) {
  let rest = text.slice(match.index + match[0].length, next).trimStart();

  if (rest.startsWith("(")) {
    const parens = extractBalancedParens(rest, 0);

    if (!parens) {
      return true;
    }

    const source = /^\s*(?:SELECT|WITH|TABLE|VALUES)\b/i.test(parens.inner);
    rest = `${source ? parens.inner.trim() : ""} ${rest.slice(parens.endIndex)}`;
    rest = rest.trimStart();
  }

  rest = rest.replace(/^OVERRIDING\s+(?:SYSTEM|USER)\s+VALUE\s*/i, "");

  return (
    !/^(?:DEFAULT\s+)?VALUES\b/i.test(rest) ||
    /\bON\s+CONFLICT\b[\s\S]*?\bDO\s+UPDATE\b/i.test(rest)
  );
}

function rowChangeHazards(text) {
  const merges = [...text.matchAll(MERGE_RE)].map((match) => ({
    kind: "MERGE_IN_MIGRATION",
    match,
  }));

  const inserts = [...text.matchAll(INSERT_RE)];

  return [
    ...merges,
    ...inserts.flatMap((match, i) =>
      insertTakesRowsFromQuery(text, match, inserts[i + 1]?.index)
        ? [{ kind: "INSERT_IN_MIGRATION", match }]
        : [],
    ),
    ...[...text.matchAll(UPDATE_RE)].map((match) => ({
      kind: "UPDATE_IN_MIGRATION",
      match,
    })),
    ...[...text.matchAll(DELETE_RE)].map((match) => ({
      kind: "DELETE_IN_MIGRATION",
      match,
    })),
  ].sort((a, b) => a.match.index - b.match.index);
}

export function createLockState() {
  return { notNullChecks: new Map() };
}

function maskArrayCommas(args) {
  let depth = 0;

  return args.replaceAll(/"(?:[^"]|"")*"|[[\],]/g, (token) => {
    if (token === "[") {
      depth += 1;
    }

    if (token === "]") {
      depth -= 1;
    }

    return token === "," && depth > 0 ? " " : token;
  });
}

function argumentCount(args) {
  return args.trim() ? splitTopLevelCommas(maskArrayCommas(args)).length : 0;
}

export function findLockHazards(
  sql,
  { tables = LARGE_TABLES, state: history = createLockState() } = {},
) {
  const listed = new Set(Object.keys(tables));

  const bareNames = [...listed].map((table) => ({
    table,
    named: new RegExp(
      `(?<![\\w$])${table.slice(table.indexOf(".") + 1)}(?![\\w$])`,
      "i",
    ),
  }));

  const state = {
    notNullChecks: history.notNullChecks,
    created: new Set(),
    indexTables: new Map(),
    routines: new Map(),
    shadowed: new Set(),
    changedPath: false,
  };

  const transaction = transactionTracker(state);
  const findings = [];
  const createdIn = (via) => via?.created ?? state.created;

  const judged = (table, via) =>
    listed.has(table) && !createdIn(via).has(table);

  const record = (kind, line, table, via) => {
    const detail = LOCK_KINDS[kind].detail;
    findings.push(
      via
        ? {
            kind,
            line: via.line,
            table,
            detail: `${detail} (in the body of ${via.fn}, which this file defines and calls here)`,
          }
        : { kind, line, table, detail },
    );
  };

  const report = (kind, line, table, via = null) => {
    if (judged(table, via)) {
      record(kind, line, table, via);
    }
  };

  const builtIndex = (index, scope = "script", via = null) => {
    const table = tableName(index[4]);
    const schema = table.slice(0, table.indexOf("."));

    const name = index[3]
      ? `${schema}.${normalizeQualifiedName(index[3])}`
      : null;

    if (
      name &&
      !index[2] &&
      !via &&
      scope !== "conditional" &&
      knownRelation(index[4], state, scope)
    ) {
      state.indexTables.set(name, table);
    }

    return { table, name };
  };

  const command = (text, line, via = null, scope = "script") => {
    if (trackRelation(text, state, scope, createdIn(via))) {
      return;
    }

    const index = CREATE_INDEX_RE.exec(text);

    if (index && !index[1]) {
      report(
        "INDEX_NOT_CONCURRENT",
        line,
        builtIndex(index, scope, via).table,
        via,
      );

      return;
    }

    const outright = outrightHazards(
      text,
      state.indexTables,
      listed,
      transaction.active || scope !== "script",
    );

    if (outright) {
      for (const { kind, table, label } of outright) {
        if (label) {
          record(kind, line, label, via);
        } else {
          report(kind, line, table, via);
        }
      }

      return;
    }

    for (const { kind, table, child } of alterTableHazards(
      text,
      state,
      scope,
      via,
    )) {
      if (!child || !createdIn(via).has(child)) {
        report(kind, line, table, via);
      }
    }
  };

  const rowChanges = (piece, via = null) => {
    for (const { kind, match } of rowChangeHazards(piece.text)) {
      report(kind, lineAt(piece, match.index), tableName(match[1]), via);
    }
  };

  const dynamicSql = (bodySql, line, via) => {
    const stripped = stripCommentsAndLiteralsFromSql(bodySql, []);

    if (!DYNAMIC_EXECUTE_RE.test(stripped)) {
      return;
    }

    for (const { table, named } of bareNames) {
      if (named.test(bodySql)) {
        report("DYNAMIC_SQL_NAMES_LARGE_TABLE", line, table, via);
      }
    }
  };

  const judgeBody = (bodySql, bodyLine, via, visited) => {
    const stripped = stripCommentsAndLiteralsFromSql(bodySql, []);
    let scope = /\bEXCEPTION\b/i.test(stripped) ? "conditional" : "body";

    for (const part of splitStatementsWithLines(stripped)) {
      const local = { text: part.text, line: bodyLine + part.line - 1 };
      rowChanges(local, via);
      const masked = maskNested(part.text);

      if (/\b(?:THEN|ELSE|LOOP|RETURN|EXIT|CONTINUE)\b/i.test(masked)) {
        scope = "conditional";
      }

      const prefix = BODY_COMMAND_PREFIX_RE.exec(masked);

      if (prefix) {
        const start = prefix.index + prefix[0].length;
        command(part.text.slice(start), lineAt(local, start), via, scope);
      }

      if (!NAMES_ROUTINE_RE.test(part.text)) {
        calls(local, via, visited);
      }
    }

    dynamicSql(bodySql, bodyLine, via);
  };

  const calls = (piece, via, visited) => {
    for (const match of piece.text.matchAll(CALL_RE)) {
      const fn = tableName(match[1]);
      const overloads = state.routines.get(fn);

      if (!overloads) {
        continue;
      }

      const args = extractBalancedParens(
        piece.text,
        match.index + match[0].length - 1,
      )?.inner;

      const arity = args === undefined ? null : argumentCount(args);

      for (const routine of overloads.values()) {
        if (visited.has(routine)) {
          continue;
        }

        if (arity !== null && (arity < routine.min || arity > routine.max)) {
          continue;
        }

        const at = {
          ...(via ?? { line: lineAt(piece, match.index), fn }),
          created: new Set(createdIn(via)),
        };

        judgeBody(
          routine.text,
          routine.line,
          at,
          new Set([...visited, routine]),
        );
      }
    }
  };

  const define = (routine, piece) => {
    const fn = tableName(routine[1]);
    const text = piece.text.trimStart();
    const params = extractBalancedParens(text, routine[0].length - 1);

    if (!params) {
      return;
    }

    const parameters = maskArrayCommas(params.inner);
    const signature = normalizeArgList(parameters);
    const overloads = state.routines.get(fn) ?? new Map();
    state.routines.set(fn, overloads);
    const slots = parameters.trim() ? splitTopLevelCommas(parameters) : [];
    const inputs = slots.filter((arg) => normalizeParameterType(arg));

    const min = inputs.filter(
      (arg) => !/\b(?:DEFAULT|VARIADIC)\b|=/i.test(arg),
    ).length;

    const max = inputs.some((arg) => /\bVARIADIC\b/i.test(arg))
      ? Infinity
      : slots.length;

    const tail = text.slice(params.endIndex);
    const dollar = ROUTINE_BODY_RE.exec(tail);
    const atomic = dollar ? null : ATOMIC_BODY_RE.exec(tail);

    if (dollar) {
      overloads.set(signature, { ...bodies[Number(dollar[1])], min, max });
    } else if (atomic) {
      overloads.set(signature, {
        text: tail.slice(atomic.index + atomic[0].length),
        line: piece.line,
        min,
        max,
      });
    } else {
      overloads.delete(signature);
    }
  };

  const bodies = [];

  const statements = splitStatementsWithLines(
    stripCommentsAndLiteralsFromSql(sql, bodies),
  );

  const builds = [];
  const others = [];
  let opensTransaction = false;

  statements.forEach((piece, position) => {
    const text = piece.text.trim();

    if (transaction.consume(text)) {
      opensTransaction ||= transaction.active;

      return;
    }

    const index = CREATE_INDEX_RE.exec(text);

    if (index?.[1]) {
      const { table, name } = builtIndex(index);
      builds.push({
        position,
        line: piece.line,
        table,
        judged: judged(table),
        ifNotExists: Boolean(index[2]),
        name,
      });

      return;
    }

    const drop = DROP_INDEX_CONCURRENTLY_RE.exec(text);
    others.push({ position, dropped: drop ? tableName(drop[1]) : null });
    const routine = ROUTINE_RE.exec(text);

    if (routine) {
      define(routine, piece);

      return;
    }

    if (RUNS_CALLS_RE.test(text)) {
      calls(piece, null, new Set());
    }

    if (CHANGES_ROWS_RE.test(text)) {
      rowChanges(piece);

      return;
    }

    const body = /^DO\b[^$]*\$(\d+)\$/i.exec(text);

    if (!body) {
      command(text, piece.line);

      return;
    }

    const { text: bodySql, line: bodyLine } = bodies[Number(body[1])];
    judgeBody(bodySql, bodyLine, null, new Set());
  });

  for (const build of builds) {
    if (!build.judged) {
      continue;
    }

    const ownDrop = (other) =>
      other.dropped !== null &&
      other.dropped === build.name &&
      other.position < build.position;

    if (opensTransaction) {
      record("CONCURRENT_INDEX_IN_TRANSACTION", build.line, build.table);
    }

    if (
      builds.length > 1 ||
      others.length > 1 ||
      others.some((other) => !ownDrop(other))
    ) {
      record("CONCURRENT_INDEX_NOT_ALONE", build.line, build.table);
    }

    if (build.ifNotExists && !others.some(ownDrop)) {
      record("CONCURRENT_INDEX_IF_NOT_EXISTS", build.line, build.table);
    }
  }

  history.notNullChecks = transaction.committedChecks;

  return findings.sort((a, b) => a.line - b.line);
}

const LOCK_REVIEWED_RE = /^--\s*LOCK-REVIEWED:\s*(.*)$/;

export function lockReviewedHeader(sql) {
  const header = leadingCommentLines(sql).find((line) => {
    const match = LOCK_REVIEWED_RE.exec(line);

    return match !== null && hasIssueAndReason(match[1]);
  });

  return header ?? null;
}

export function hasLockReviewedAnnotation(sql) {
  return lockReviewedHeader(sql) !== null;
}

function headerReasons(line, { inBlock, beforeFirstStatement, afterBlock }) {
  if (inBlock) {
    return /LOCK-REVIEWED\b/i.test(line)
      ? ["it is inside a /* */ block comment"]
      : [];
  }

  if (!/^--\s*LOCK-REVIEWED\b/i.test(line)) {
    return [];
  }

  const body = LOCK_REVIEWED_RE.exec(line)?.[1] ?? "";
  const reasons = [];

  if (!beforeFirstStatement) {
    reasons.push("it comes after the first statement");
  } else if (afterBlock) {
    reasons.push("it comes after a /* */ block comment");
  }

  if (!LOCK_REVIEWED_RE.test(line)) {
    reasons.push("it is not spelt LOCK-REVIEWED:");
  }

  if (!hasIssueKey(body)) {
    reasons.push("it has no issue=AL-#### key");
  } else if (!hasIssueAndReason(body)) {
    reasons.push("it gives no reason");
  }

  return reasons;
}

export function lockReviewedHeaderProblems(sql) {
  const problems = [];
  let beforeFirstStatement = true;
  let afterBlock = false;
  let depth = 0;
  sql.split(/\r?\n/).forEach((rawLine, index) => {
    const line = rawLine.trim();

    const inBlock =
      beforeFirstStatement && (depth > 0 || line.startsWith("/*"));

    if (inBlock) {
      for (const mark of line.matchAll(/\/\*|\*\//g)) {
        depth = Math.max(0, depth + (mark[0] === "/*" ? 1 : -1));
      }
    } else if (line !== "" && !line.startsWith("--")) {
      beforeFirstStatement = false;
    }

    const reasons = headerReasons(line, {
      inBlock,
      beforeFirstStatement,
      afterBlock,
    });

    if (inBlock) {
      afterBlock = true;
    }

    if (reasons.length > 0) {
      problems.push({
        line: index + 1,
        detail: `the LOCK-REVIEWED line does not count: ${reasons.join(", ")}. The header is ${LOCK_REVIEWED_HEADER}, a -- line among the comment lines that open the file, before any statement or /* */ block comment.`,
      });
    }
  });

  return problems;
}
