import {
  columnWait,
  createBlankTest,
  createCellReading,
  createColumnsReader,
  createOptionReader,
  createNumberTest,
  doubtOf,
  rulesInUse,
} from "../cells";
import type {
  ColumnFindings,
  ColumnRules,
  ColumnWait,
  OptionColumn,
  IdentifierHeader,
} from "../cells";
import { deepFreeze } from "./deep-freeze";
import { resolveProfile } from "./profile";
import { planRow, planStagedRow, toWidth } from "./row";
import type { MappedColumn, StagedColumns } from "./row";
import type {
  ImportColumnDecision,
  ImportPlan,
  ImportPlanFormat,
  ImportPlanInParts,
  ImportPlanInputs,
  ImportPlanMapping,
  ImportPlanReview,
  ImportProtectedColumns,
  ImportRowGroup,
  ImportSheetSummary,
  ImportStagedPlan,
  ImportStagedPlanReview,
  ImportText,
  ImportTextErrorCode,
  ImportTextResult,
  ImportTextRow,
  ImportTextSummary,
} from "./types";
import {
  IMPORT_TEXT_PARSER_VERSION,
  IMPORT_WORKBOOK_PARSER_VERSION,
} from "./versions";

type ReadGroups<Code extends string> = () => AsyncIterable<
  | { readonly ok: true; readonly value: ImportRowGroup }
  | { readonly ok: false; readonly code: Code }
>;

const formatOf = (
  read: ImportPlanInputs | ImportTextSummary | ImportSheetSummary,
): ImportPlanFormat =>
  "sheet" in read && read.sheet !== undefined
    ? { sheet: { ordinal: read.sheet.ordinal, name: read.sheet.name } }
    : { encoding: read.encoding, separator: read.separator };

function planInputs(inputs: ImportPlanInputs): ImportPlanInputs {
  const { sourceDigest, headerRow, target, mapping, excludedRows, revisions } =
    inputs;

  const kinds = new Map(target.fields.map(({ key, kind }) => [key, kind]));

  const decided = ({
    column,
    field,
    rules,
  }: ImportColumnDecision): ImportColumnDecision => {
    const used = rulesInUse(
      field === null ? undefined : kinds.get(field),
      rules,
    );

    return used === undefined
      ? { column, field }
      : { column, field, rules: used };
  };

  return {
    sourceDigest,
    ...formatOf(inputs),
    headerRow,
    target: resolveProfile(target),
    mapping: {
      version: mapping.version,
      columns: mapping.columns
        .map(decided)
        .sort((left, right) => left.column - right.column),
    },
    excludedRows: [...new Set(excludedRows)].sort(
      (left, right) => left - right,
    ),
    revisions: { catalog: revisions.catalog, policy: revisions.policy },
  };
}

function addLongest(
  longest: Map<number, number>,
  rows: readonly ImportTextRow[],
): void {
  for (const { cells } of rows) {
    for (const [index, cell] of cells.entries()) {
      const { length } = cell.trim();

      if (length > (longest.get(index + 1) ?? 0)) {
        longest.set(index + 1, length);
      }
    }
  }
}

function mapColumns(
  { target, columns }: Pick<ImportText, "target" | "columns">,
  mapping: ImportPlanMapping,
  longest: ReadonlyMap<number, number>,
  optionColumns: readonly OptionColumn[] = [],
): Map<number, MappedColumn> | null {
  const options = new Map<number, OptionColumn | undefined>();

  for (const choice of optionColumns) {
    options.set(choice.column, options.has(choice.column) ? undefined : choice);
  }

  const fields = new Map(target.fields.map((field) => [field.key, field]));
  const mapped = new Map<number, MappedColumn>();
  const undecided = new Map(columns.map((column) => [column.ordinal, column]));

  for (const { column, field: key, rules } of mapping.columns) {
    if (!undecided.delete(column)) {
      return null;
    }

    if (key !== null) {
      const field = fields.get(key);

      if (field === undefined) {
        return null;
      }

      const choices = options.get(column);

      mapped.set(column, {
        field,
        ...(field.kind === "option" &&
          choices?.field === key && {
            readOption: createOptionReader(choices),
          }),
        longest: longest.get(column) ?? 0,
        isBlank: createBlankTest(rules?.blankTokens),
      });
    }
  }

  return [...undecided.values()].every(({ empty }) => empty) ? mapped : null;
}

function columnFindings({ columns }: ImportPlanMapping) {
  const decided = new Map(columns.map((known) => [known.column, known]));

  return createColumnsReader((column) => {
    const { field = null, rules } = decided.get(column) ?? {};

    return field === null ? { kind: "text" } : { rules };
  });
}

const rulesAfterFix = (
  kind: string,
  rules: ColumnRules | undefined,
  isCorrected: boolean,
): ColumnRules | undefined =>
  kind === "date" && isCorrected && rules?.dateFormat === undefined
    ? { ...rules, dateFormat: "year_first" }
    : rules;

function stagedColumns(
  text: Pick<ImportText, "columns">,
  { columns: decisions }: ImportPlanMapping,
  mapped: ReadonlyMap<number, MappedColumn>,
  foundIn: (column: number) => ColumnFindings,
  corrected: ReadonlySet<number>,
): Omit<StagedColumns, "required" | "width"> | ColumnWait {
  const staged = new Map<number, MappedColumn>();
  const protectedColumns = new Map<number, IdentifierHeader | undefined>();

  const decided = new Map(
    decisions.map(({ column, rules }) => [column, rules]),
  );

  for (const { ordinal, refused } of text.columns) {
    const target = mapped.get(ordinal);
    const isRefused = refused !== undefined;
    const found = foundIn(ordinal);

    const rules =
      target === undefined
        ? undefined
        : rulesAfterFix(
            target.field.kind,
            decided.get(ordinal),
            corrected.has(ordinal),
          );

    if (isRefused || doubtOf(found, rules) !== undefined) {
      protectedColumns.set(ordinal, refused?.kind);
    }

    if (target !== undefined) {
      const { kind } = target.field;
      const wait = columnWait({ isRefused, kind, found, rules });

      if (wait !== undefined) {
        return wait;
      }

      staged.set(ordinal, {
        ...target,
        readCell: createCellReading(kind, rules ?? {}, found),
      });
    }
  }

  return {
    mapped: staged,
    protectedColumns: new Set(protectedColumns.keys()),
    mayBeProtected: createNumberTest(new Set(protectedColumns.values())),
  };
}

const inOrder = (fields: readonly string[]) => [...new Set(fields)].sort();

export function buildPlan(
  text: ImportText,
  review: ImportPlanReview,
): ImportTextResult<ImportPlan> {
  const inputs = planInputs({ ...review, ...text });
  const longest = new Map<number, number>();

  addLongest(longest, text.rows);

  const mapped = mapColumns(text, inputs.mapping, longest);

  if (mapped === null) {
    return { ok: false, code: "columns_unresolved" };
  }

  const excluded = new Set(inputs.excludedRows);
  const selected = text.rows.filter(({ ordinal }) => !excluded.has(ordinal));

  if (selected.length + excluded.size !== text.rows.length) {
    return { ok: false, code: "review_stale" };
  }

  return {
    ok: true,
    value: deepFreeze({
      schemaVersion: 1,
      parserVersion: text.parserVersion,
      sourceRef: text.sourceRef,
      ...inputs,
      rows: selected.map((row) => planRow(row, text.columns.length, mapped)),
    }),
  };
}

async function* stagedRows<Code extends string>(
  read: ReadGroups<Code>,
  first: ImportTextSummary | ImportSheetSummary,
  columns: StagedColumns,
): ReturnType<ImportPlanInParts<Code>["rows"]> {
  const isWorkbook = "sheet" in first;

  for await (const group of read()) {
    if (!group.ok) {
      yield group;

      return;
    }

    if (group.value.kind === "rows") {
      yield {
        ok: true,
        value: group.value.rows.map((row) => {
          const planned = planStagedRow(
            isWorkbook ? toWidth(row, columns.width) : row,
            columns,
          );

          return row.correction
            ? { ...planned, correction: row.correction }
            : planned;
        }),
      };
    } else if (JSON.stringify(group.value.text) !== JSON.stringify(first)) {
      yield { ok: false, code: "review_stale" };
    }
  }
}

export async function planInParts<Code extends string>(
  read: ReadGroups<Code>,
  {
    mapping,
    requiredFields,
    revisions,
    optionColumns,
    includeFileCells = false,
  }: ImportStagedPlanReview,
): Promise<
  | { readonly ok: true; readonly value: ImportPlanInParts<Code> }
  | { readonly ok: false; readonly code: Code | ImportTextErrorCode }
  | ImportProtectedColumns
> {
  const longest = new Map<number, number>();
  const findings = columnFindings(mapping);
  const corrected = new Set<number>();
  let text: ImportTextSummary | ImportSheetSummary | undefined;

  for await (const group of read()) {
    if (!group.ok) {
      return group;
    }

    if (group.value.kind === "rows") {
      addLongest(longest, group.value.rows);
      findings.add(group.value.rows);

      for (const { correction } of group.value.rows) {
        for (const { column } of correction?.applied ?? []) {
          corrected.add(column);
        }
      }
    } else {
      ({ text } = group.value);
    }
  }

  if (text === undefined) {
    return { ok: false, code: "columns_unresolved" };
  }

  const summary = text;
  const required = inOrder(requiredFields);

  const inputs = planInputs({
    ...summary,
    mapping,
    revisions,
    excludedRows: [],
  });

  const mapped = mapColumns(summary, inputs.mapping, longest, optionColumns);

  const staged =
    mapped === null
      ? "unresolved"
      : stagedColumns(
          summary,
          inputs.mapping,
          mapped,
          findings.found,
          corrected,
        );

  if (staged === "refused" || staged === "doubtful") {
    return { ok: false, code: "columns_unresolved", isProtected: true };
  }

  if (!(staged instanceof Object)) {
    return { ok: false, code: "columns_unresolved" };
  }

  const found = new Set(
    [...staged.mapped.values()].map(({ field }) => field.key),
  );

  if (!required.every((key) => found.has(key))) {
    return { ok: false, code: "columns_unresolved" };
  }

  return {
    ok: true,
    value: {
      plan: deepFreeze({
        schemaVersion: 2,
        parserVersion: summary.parserVersion,
        sourceRef: summary.sourceRef,
        ...inputs,
        requiredFields: required,
        rowCount: summary.rowCount,
      }),
      rows: () =>
        stagedRows(read, summary, {
          ...staged,
          includeFileCells,
          width: summary.columns.length,
          required,
        }),
    },
  };
}

const currentInputs = ({
  requiredFields,
  ...inputs
}: ImportPlanInputs & {
  readonly requiredFields?: readonly string[] | undefined;
}) =>
  JSON.stringify([
    planInputs(inputs),
    requiredFields === undefined ? null : inOrder(requiredFields),
  ]);

export function assertPlanCurrent<Plan extends ImportPlan | ImportStagedPlan>(
  plan: Plan,
  current: ImportPlanInputs & {
    readonly requiredFields?: readonly string[] | undefined;
  },
): ImportTextResult<Plan> {
  const known: number = "requiredFields" in plan ? 2 : 1;

  const same =
    plan.schemaVersion === known &&
    plan.parserVersion ===
      (plan.sheet === undefined
        ? IMPORT_TEXT_PARSER_VERSION
        : IMPORT_WORKBOOK_PARSER_VERSION) &&
    currentInputs(plan) === currentInputs(current);

  return same ? { ok: true, value: plan } : { ok: false, code: "review_stale" };
}
