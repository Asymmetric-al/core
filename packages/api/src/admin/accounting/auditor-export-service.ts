import { createHash } from "node:crypto";

import { z } from "zod";

import { checksumOf, storedZip } from "../../shared/stored-zip";
import { bookChecks } from "./auditor-export-checks";
import { exportFiles, regionFile } from "./auditor-export-files";
import { manifestOf } from "./auditor-export-manifest";
import {
  accountChangeRow,
  accountRow,
  bankDecisionRow,
  entryRow,
  evidenceFileRow,
  exportRefusedRow,
  fundChangeRow,
  fundRow,
  heldFigureRow,
  lineRow,
  openItemsPage,
  openingRow,
  pageOf,
  periodExceptionRow,
  periodRow,
  personRow,
  policyRow,
  regionRow,
  restrictionRow,
  standingRow,
  startFigureRow,
  statementRow,
  yearRow,
} from "./auditor-export-rows";
import { NOT_FOUND, readOf, scopeSchema } from "./service-answers";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { StoredPart } from "../../shared/stored-zip";
import type {
  AuditorExportFault,
  AuditorExportRefusal,
} from "./auditor-export-answer";
import type { ExportFile } from "./auditor-export-csv";
import type { YearPages } from "./auditor-export-files";
import type { SealedFile } from "./auditor-export-manifest";
import type { ExportedYear, MissingMonth } from "./auditor-export-rows";
import type { AccountingContext } from "./service";
import type { FoundResult, NotFound, Unavailable } from "./service-answers";

const exportScope = scopeSchema.extend({
  yearStart: z.iso.date().regex(/-01$/u),
  file: z.literal("regions").optional(),
});

type ExportScope = z.infer<typeof exportScope>;

interface Refused {
  readonly outcome: "refused";
  readonly reason: AuditorExportRefusal;
  readonly months: readonly MissingMonth[];
}

type Stop = Refused | Exclude<FoundResult<never>, { outcome: "found" }>;

export interface MadeExport {
  readonly outcome: "made";
  readonly legalEntityId: string;
  readonly yearStart: string;
  readonly yearEnd: string;
  readonly closeSequence: number;
  readonly fileName: string;
  readonly sha256: string;
  readonly size: number;
  readonly bytes: () => AsyncGenerator<Uint8Array, void>;
}

export type ExportResult =
  | MadeExport
  | {
      readonly outcome: "unproven";
      readonly faults: readonly AuditorExportFault[];
    }
  | Stop;

class ReadingStoppedError extends Error {
  readonly answer: Stop;

  constructor(answer: Stop) {
    super(
      answer.outcome === "refused"
        ? answer.reason
        : `The year couldn’t be read: ${answer.outcome}`,
      { cause: "cause" in answer ? answer.cause : undefined },
    );
    this.name = "ReadingStoppedError";
    this.answer = answer;
  }
}

type ExportList =
  | "people"
  | "accounts"
  | "account_changes"
  | "funds"
  | "fund_changes"
  | "restrictions"
  | "regions"
  | "figures"
  | "next_year"
  | "periods"
  | "period_exceptions"
  | "opening"
  | "policies"
  | "statements"
  | "bank_decisions"
  | "files";

type ExportPart =
  | ExportList
  | "standing"
  | "year"
  | "entries"
  | "lines"
  | "open_items";

interface After {
  readonly id?: string;
  readonly ordinal?: number;
}

function readerOf(
  context: AccountingContext,
  database: Pick<RequestSessionClient, "rpc">,
  scope: ExportScope,
) {
  let close: number | null = null;

  async function read<Found>(
    part: ExportPart,
    found: z.ZodType<Found>,
    after?: After,
  ) {
    const answered = await database.rpc("read_accounting_year_export", {
      p_tenant_id: context.tenantId,
      p_legal_entity_id: scope.legalEntityId ?? null,
      p_year_start: scope.yearStart,
      p_close_sequence: close,
      p_part: part,
      p_after_id: after?.id ?? null,
      p_after_ordinal: after?.ordinal ?? null,
    });

    const refused = exportRefusedRow.safeParse(answered.data);

    if (refused.success) {
      throw new ReadingStoppedError(refused.data);
    }

    const answer = readOf(
      answered,
      z.object({
        outcome: z.literal("found"),
        part: z.literal(part),
        close_sequence: z.number().int().positive(),
        found,
      }),
    );

    if (answer.outcome !== "found") {
      throw new ReadingStoppedError(answer);
    }

    close = answer.found.close_sequence;

    return answer.found.found;
  }

  async function* listed<Row extends z.ZodType>(list: ExportList, row: Row) {
    let ordinal = 0;
    let more = true;

    while (more) {
      const page = await read(list, pageOf(row), { ordinal });
      ordinal += page.rows.length;
      more = page.more && page.rows.length > 0;
      yield page.rows;
    }
  }

  async function whole<Row extends z.ZodType>(list: ExportList, row: Row) {
    const rows: z.infer<Row>[] = [];

    for await (const page of listed(list, row)) {
      rows.push(...page);
    }

    return rows;
  }

  async function year(): Promise<ExportedYear> {
    const facts = await read("year", yearRow);
    const [opening = null] = await whole("opening", openingRow);

    return {
      ...facts,
      opening,
      people: await whole("people", personRow),
      accounts: await whole("accounts", accountRow),
      accountChanges: await whole("account_changes", accountChangeRow),
      funds: await whole("funds", fundRow),
      fundChanges: await whole("fund_changes", fundChangeRow),
      restrictions: await whole("restrictions", restrictionRow),
      regions: await whole("regions", regionRow),
      figures: await whole("figures", heldFigureRow),
      periods: await whole("periods", periodRow),
      periodExceptions: await whole("period_exceptions", periodExceptionRow),
      policies: await whole("policies", policyRow),
      statements: await whole("statements", statementRow),
      files: await whole("files", evidenceFileRow),
    };
  }

  const pages: YearPages = {
    async *entries() {
      let after: After | undefined;
      let more = true;

      while (more) {
        const page = await read("entries", pageOf(entryRow), after);
        const last = page.rows.at(-1);
        after = last && { id: last.id };
        more = page.more && last !== undefined;
        yield page.rows;
      }
    },
    async *lines() {
      let after: After | undefined;
      let more = true;

      while (more) {
        const page = await read("lines", pageOf(lineRow), after);
        const last = page.rows.at(-1);
        after = last && { id: last.entry_id, ordinal: last.ordinal };
        more = page.more && last !== undefined;
        yield page.rows;
      }
    },
    async *openItems() {
      let after: After | undefined;
      let more = true;

      while (more) {
        const page = await read("open_items", openItemsPage, after);
        const { reconciliation_id: id, through } = page;
        after = id === null ? undefined : { id, ordinal: through ?? undefined };
        more = page.more && id !== null;

        if (id !== null) {
          yield page.rows.map((row) => ({ ...row, reconciliation_id: id }));
        }
      }
    },
    bankDecisions: () => listed("bank_decisions", bankDecisionRow),
  };

  return {
    year,
    nextYear: async () => await whole("next_year", startFigureRow),
    pages,
    standing: async () => {
      await read("standing", standingRow);
    },
  };
}

async function sealed(file: ExportFile): Promise<SealedFile> {
  const hash = createHash("sha256");
  const totals = file.amounts.map(() => 0);
  let rows = 0;
  let size = 0;
  let crc = 0;

  for await (const page of file.pages()) {
    hash.update(page.bytes);
    crc = checksumOf(page.bytes, crc);
    size += page.bytes.length;
    rows += page.rows;

    for (const [index, cents] of page.cents.entries()) {
      totals[index] = (totals[index] ?? 0) + cents;
    }
  }

  return { ...file, size, crc, rows, totals, sha256: hash.digest("hex") };
}

const manifestPart = (bytes: Buffer): StoredPart => ({
  name: "manifest.json",
  size: bytes.length,
  crc: checksumOf(bytes),
  async *bytes() {
    yield bytes;
  },
});

const partOf = (
  { name, size, crc }: SealedFile,
  { pages }: ExportFile,
): StoredPart => ({
  name,
  size,
  crc,
  async *bytes() {
    for await (const page of pages()) {
      yield page.bytes;
    }
  },
});

async function digestOf(bytes: AsyncIterable<Uint8Array>) {
  const hash = createHash("sha256");
  let size = 0;

  for await (const chunk of bytes) {
    hash.update(chunk);
    size += chunk.length;
  }

  return { sha256: hash.digest("hex"), size };
}

const checkedFirst = (
  part: StoredPart,
  standing: () => Promise<void>,
): StoredPart => ({
  ...part,
  async *bytes() {
    await standing();
    yield* part.bytes();
  },
});

async function* sent(
  parts: readonly StoredPart[],
  sha256: string,
  standing: () => Promise<void>,
) {
  const hash = createHash("sha256");

  const bytes = storedZip(
    parts.map((part) => checkedFirst(part, standing)),
    async (end) => {
      if (hash.copy().update(end).digest("hex") !== sha256) {
        throw new Error("The export changed while it was sent");
      }

      await standing();
    },
  );

  for await (const chunk of bytes) {
    hash.update(chunk);
    yield chunk;
  }
}

async function make(
  context: AccountingContext,
  database: Pick<RequestSessionClient, "rpc">,
  scope: ExportScope,
): Promise<ExportResult> {
  const { year, nextYear, pages, standing } = readerOf(
    context,
    database,
    scope,
  );

  const exported = await year();
  const checks = bookChecks(exported, await nextYear());
  const files: SealedFile[] = [];

  for (const file of exportFiles(exported, checks.watching(pages))) {
    files.push(await sealed(file));
  }

  const faults = checks.faults();

  if (faults.length > 0) {
    return { outcome: "unproven", faults };
  }

  const { starts_on: yearStart, ends_on: yearEnd } = exported.year;
  const closeSequence = exported.close.sequence;

  const details = {
    legalEntityId: exported.legal_entity_id,
    yearStart,
    yearEnd,
    closeSequence,
  };

  if (scope.file === "regions") {
    const csv = await sealed(regionFile(exported));
    const part = checkedFirst(partOf(csv, csv), standing);

    return {
      outcome: "made",
      ...details,
      fileName: csv.name,
      size: csv.size,
      sha256: csv.sha256,
      async *bytes() {
        yield* part.bytes();
      },
    };
  }

  const again = exportFiles(exported, pages);

  const parts = [
    manifestPart(manifestOf(exported, files)),
    ...files.map((file, index) => partOf(file, again[index] ?? file)),
  ];

  const { sha256, size } = await digestOf(storedZip(parts));

  return {
    outcome: "made",
    ...details,
    fileName: `auditor-export-${yearStart}-to-${yearEnd}-close-${closeSequence}.zip`,
    sha256,
    size,
    bytes: () => sent(parts, sha256, standing),
  };
}

export function createAuditorExportService(
  context: AccountingContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async makeExport(
      input: Json,
    ): Promise<ExportResult | NotFound | Unavailable> {
      const scope = exportScope.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      try {
        return await make(context, database, scope.data);
      } catch (error) {
        return error instanceof ReadingStoppedError
          ? error.answer
          : { outcome: "unavailable", cause: error };
      }
    },
  };
}
