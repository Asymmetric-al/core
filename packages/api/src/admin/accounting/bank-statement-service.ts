import { z } from "zod";

import { bankFileLayoutSchema, bankReadingSchema } from "./bank-answer";
import { readBankColumns, readBankStatement } from "./bank-reading";
import {
  alreadyImportedRow,
  bankComparisonRow,
  bankImportedRow,
  bankReadingArgument,
  bankRefusedRow,
  bankRowsArgument,
  rowHereTwiceRow,
} from "./bank-rows";
import { namesOf, readBankEvidence } from "./bank-service";
import {
  NOT_FOUND,
  changeOf,
  commandOf,
  failureOf,
  readFailureOf,
  recordSchema,
  scopeSchema,
} from "./service-answers";

import type { Json } from "@asym/database/types";
import type {
  BankColumnsAnswer,
  BankComparison,
  BankFileProblem,
  BankReadBack,
  BankRefusal,
  BankRowProblems,
} from "./bank-answer";
import type { BankFile, BankStatementRow } from "./bank-reading";
import type { BankDatabase } from "./bank-service";
import type { AccountingContext } from "./service";
import type {
  Blocked,
  ChangeResult,
  NotFound,
  Unavailable,
} from "./service-answers";

export interface BankFiles {
  readonly open: (
    fileId: string,
  ) => Promise<
    | { readonly outcome: "opened"; readonly file: BankFile }
    | { readonly outcome: "kept" }
    | { readonly outcome: "missing" }
    | Unavailable
  >;
}

type Invalid = { readonly outcome: "invalid" };

type FileMissing = {
  readonly outcome: "invalid";
  readonly reason: "file_missing";
};

const FILE_MISSING: FileMissing = {
  outcome: "invalid",
  reason: "file_missing",
};

export type BankColumnsResult =
  | { readonly outcome: "answered"; readonly answer: BankColumnsAnswer }
  | Invalid
  | FileMissing
  | NotFound
  | Unavailable;

type NotRead =
  | { readonly outcome: "unreadable"; readonly problem: BankFileProblem }
  | {
      readonly outcome: "problems";
      readonly problems: BankRowProblems[];
    };

type AlreadyImported = z.infer<typeof alreadyImportedRow>;

type RowHereTwice = z.infer<typeof rowHereTwiceRow>;

type BankComparisonFound = {
  readonly outcome: "applied";
  readonly comparison: BankComparison;
};

export type BankCheckResult =
  | {
      readonly outcome: "ready";
      readonly readBack: BankReadBack;
      readonly comparison: BankComparison;
    }
  | NotRead
  | AlreadyImported
  | RowHereTwice
  | Exclude<ChangeResult<never, BankRefusal>, never>;

export type BankImportResult =
  | NotRead
  | AlreadyImported
  | RowHereTwice
  | ChangeResult<z.infer<typeof bankImportedRow>, BankRefusal>;

const columnsCommandSchema = z.strictObject({
  fileId: z.guid(),
  layout: bankFileLayoutSchema.partial(),
});

const checkCommandSchema = z.strictObject({
  bankAccountId: z.guid(),
  fileId: z.guid(),
  reading: bankReadingSchema,
  replacesStatementId: z.guid().nullable(),
});

const importCommandSchema = checkCommandSchema.extend({
  comparisonSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  acceptsChanges: z.boolean(),
  commandId: z.uuid(),
});

const comparisonFoundRow = bankComparisonRow.transform(
  (comparison): BankComparisonFound => ({ outcome: "applied", comparison }),
);

const answeredEarly = (data: Json) =>
  z.union([alreadyImportedRow, rowHereTwiceRow]).safeParse(data).data;

export function createBankStatementService(
  context: AccountingContext,
  database: BankDatabase,
  files: BankFiles,
) {
  const readStatement = async (
    entity: string | null,
    command: z.infer<typeof checkCommandSchema>,
  ): Promise<
    | {
        readonly outcome: "read";
        readonly sha256: string;
        readonly byteSize: number;
        readonly rows: readonly BankStatementRow[];
        readonly leftOut: readonly number[];
        readonly readBack: BankReadBack;
      }
    | NotRead
    | AlreadyImported
    | FileMissing
    | Blocked
    | NotFound
    | Unavailable
  > => {
    const evidence = await readBankEvidence(
      context,
      database,
      { bankAccountId: command.bankAccountId },
      entity,
      1,
    );

    if (evidence.outcome !== "found") {
      return evidence;
    }

    const account = evidence.evidence.accounts.find(
      ({ bankAccountId }) => bankAccountId === command.bankAccountId,
    );

    if (account === undefined) {
      return NOT_FOUND;
    }

    const opened = await files.open(command.fileId);

    if (opened.outcome === "kept") {
      const holder = evidence.evidence.statements.find(
        ({ bankAccountId, fileId, standing }) =>
          standing === "live" &&
          bankAccountId === command.bankAccountId &&
          fileId === command.fileId,
      );

      return holder
        ? { outcome: "already_imported", statementId: holder.statementId }
        : FILE_MISSING;
    }

    if (opened.outcome !== "opened") {
      return opened.outcome === "missing" ? FILE_MISSING : opened;
    }

    const statement = readBankStatement(
      opened.file,
      command.reading,
      account,
      evidence.evidence.today,
    );

    switch (statement.state) {
      case "unreadable": {
        return { outcome: "unreadable", problem: statement.problem };
      }

      case "problems": {
        return { outcome: "problems", problems: statement.problems };
      }

      case "read": {
        return {
          outcome: "read",
          sha256: opened.file.sha256,
          byteSize: opened.file.bytes.byteLength,
          rows: statement.rows,
          leftOut: statement.leftOut,
          readBack: statement.readBack,
        };
      }

      default: {
        return statement satisfies never;
      }
    }
  };

  return {
    async readColumns(input: Json): Promise<BankColumnsResult> {
      const body = recordSchema.safeParse(input);

      if (!body.success) {
        return { outcome: "invalid" };
      }

      const { fileId, layout, ...rest } = body.data;

      if (!scopeSchema.safeParse(rest).success) {
        return NOT_FOUND;
      }

      const command = columnsCommandSchema.safeParse({ fileId, layout });

      if (!command.success) {
        return { outcome: "invalid" };
      }

      const opened = await files.open(command.data.fileId);

      if (opened.outcome !== "opened") {
        return opened.outcome === "unavailable" ? opened : FILE_MISSING;
      }

      return {
        outcome: "answered",
        answer: readBankColumns(opened.file, command.data.layout),
      };
    },

    async checkStatement(input: Json): Promise<BankCheckResult> {
      const asked = commandOf(
        checkCommandSchema,
        namesOf(checkCommandSchema),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const statement = await readStatement(asked.entity, asked.command);

      if (statement.outcome !== "read") {
        return statement;
      }

      const { data, error } = await database.rpc("check_bank_statement", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_bank_account_id: asked.command.bankAccountId,
        p_file_id: asked.command.fileId,
        p_file_sha256: statement.sha256,
        p_rows: bankRowsArgument(statement.rows),
        p_left_out: [...statement.leftOut],
        p_replaces_statement_id: asked.command.replacesStatementId,
      });

      if (error) {
        return readFailureOf(error);
      }

      const answered = answeredEarly(data);

      if (answered) {
        return answered;
      }

      const compared = changeOf(data, bankRefusedRow, comparisonFoundRow);

      return compared.outcome === "applied"
        ? {
            outcome: "ready",
            readBack: statement.readBack,
            comparison: compared.comparison,
          }
        : compared;
    },

    async importStatement(input: Json): Promise<BankImportResult> {
      const asked = commandOf(
        importCommandSchema,
        namesOf(importCommandSchema),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command, entity } = asked;
      const statement = await readStatement(entity, command);

      if (statement.outcome !== "read") {
        return statement;
      }

      const { data, error } = await database.rpc("import_bank_statement", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: entity,
        p_bank_account_id: command.bankAccountId,
        p_file_id: command.fileId,
        p_file_sha256: statement.sha256,
        p_file_byte_size: statement.byteSize,
        p_reading: bankReadingArgument(command.reading),
        p_rows: bankRowsArgument(statement.rows),
        p_left_out: [...statement.leftOut],
        p_replaces_statement_id: command.replacesStatementId,
        p_comparison_sha256: command.comparisonSha256,
        p_accepts_changes: command.acceptsChanges,
        p_command_id: command.commandId,
        p_correlation_id: context.correlationId,
      });

      if (error) {
        return failureOf(error);
      }

      return (
        answeredEarly(data) ?? changeOf(data, bankRefusedRow, bankImportedRow)
      );
    },
  };
}
