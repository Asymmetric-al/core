import type { Json } from "@asym/database/types";
import { z } from "zod";

import { createDataToolsAccess } from "./data-tools-access";
import type { AccessSubject } from "./data-tools-access";
import type { DataToolsKey } from "./data-tools-levels";
import type { ImportCaller, ImportCommandPorts } from "./import-commands";
import { openCleanFile, readFileStart } from "./import-files";
import type { FileStart } from "./import-files";
import { LIVE_IMPORT_OWNERS } from "./import-owners";
import type { PeopleField } from "./import-owners";
import {
  createImportRecords,
  ROW_OUTCOMES,
  SEPARATORS,
} from "./import-records";
import type { ImportKind, ImportMapping, ImportRecord } from "./import-records";
import {
  addPeople,
  IMPORT_WORDS,
  KIND_WORDS,
  PROBLEM_WORDS,
  REFUSAL_WORDS,
  STATUS_WORDS,
} from "./import-words";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";
import { checkTarget, staffSwitchReader } from "./switch-state";

const PAGE_ROWS = 100;

const problemsSchema = z.strictObject({
  importId: z.guid(),
  afterRow: z.int().nonnegative().default(0),
});

const outcomesSchema = problemsSchema.extend({
  outcome: z.enum(ROW_OUTCOMES),
});

const fileStartSchema = z.strictObject({
  importId: z.guid(),
  separator: z.enum(SEPARATORS).optional(),
  encoding: z.literal("windows-1252").optional(),
});

export interface OfferedKind {
  readonly kind: ImportKind;
  readonly label: string;
}

export interface ImportView {
  readonly outcome: "found";
  readonly id: string;
  readonly name: string;
  readonly kind: OfferedKind;
  readonly status: {
    readonly code: ImportRecord["status"];
    readonly label: string;
  };
  readonly revision: number;
  readonly confirmed: boolean;
  readonly plan: ImportRecord["plan"];
  readonly outcomes: { readonly written: number; readonly notWritten: number };
  readonly confirm: string | undefined;
  readonly notice: string | undefined;
  readonly prepared:
    | {
        readonly hasFile: boolean;
        readonly fileName: string | null | undefined;
        readonly mapping: ImportMapping | undefined;
        readonly fields: readonly Pick<
          PeopleField,
          "key" | "label" | "required"
        >[];
      }
    | undefined;
}

export interface ProblemView {
  readonly outcome: "found";
  readonly label: string;
  readonly rows: readonly {
    readonly row: number;
    readonly problems: readonly {
      readonly column: number;
      readonly field: string | null;
      readonly happened: string;
      readonly nextStep: string;
    }[];
  }[];
  readonly nextAfterRow: number | undefined;
}

export interface OutcomeView {
  readonly outcome: "found";
  readonly rows: readonly {
    readonly row: number;
    readonly happened: string;
    readonly nextStep?: string;
  }[];
  readonly nextAfterRow: number | undefined;
}

const nextAfter = (rows: readonly { readonly ordinal: number }[]) =>
  rows.length === PAGE_ROWS ? rows.at(-1)?.ordinal : undefined;

export function createImportQueries({
  owners = LIVE_IMPORT_OWNERS,
  access,
  registry,
}: ImportCommandPorts = {}) {
  const { decide } = createDataToolsAccess(access);

  const holds = async (subject: AccessSubject, key: DataToolsKey) => {
    const { allowed } = await decide(subject, { key });

    return allowed;
  };

  const refusedFor = async (
    subject: AccessSubject,
    key: DataToolsKey,
  ): Promise<Refused | undefined> => {
    const decision = await decide(subject, { key });

    if (decision.allowed) {
      return undefined;
    }

    return refuse(
      decision.reason === "not_held"
        ? "access_refused"
        : "temporarily_unavailable",
    );
  };

  const fieldsFor = async (subject: AccessSubject) => {
    const catalog = await owners?.peopleFields(subject);

    return (catalog?.fields ?? []).map(({ key, label, required }) => ({
      key,
      label,
      required,
    }));
  };

  return {
    async offeredKinds({
      subject,
      client,
    }: ImportCaller): Promise<readonly OfferedKind[]> {
      if (owners === undefined || !(await holds(subject, "imports.prepare"))) {
        return [];
      }

      const { on } = await checkTarget(
        staffSwitchReader(client),
        subject.tenantId,
        "people_import",
        registry,
      );

      return on
        ? [{ kind: "people_import", label: KIND_WORDS.people_import }]
        : [];
    },

    async readImport(
      { subject, client }: ImportCaller,
      importId: string,
    ): Promise<ImportView | Refused> {
      const refused = await refusedFor(subject, "imports.view");

      if (refused !== undefined) {
        return refused;
      }

      if (!z.guid().safeParse(importId).success) {
        return refuse("import_not_found");
      }

      const found = await createImportRecords(client, subject.tenantId).read(
        importId,
      );

      if (found.outcome === "refused") {
        return found;
      }

      const { import: record, mapping } = found;
      const { plan, kind, status, confirmed } = record;

      const ready =
        !confirmed &&
        plan !== undefined &&
        plan.new > 0 &&
        plan.needsFixing === 0 &&
        (await holds(subject, "imports.run"));

      return {
        outcome: "found",
        id: record.id,
        name: record.name,
        kind: { kind, label: KIND_WORDS[kind] },
        status: { code: status, label: STATUS_WORDS[status] },
        revision: record.revision,
        confirmed,
        plan,
        outcomes: { written: record.written, notWritten: record.notWritten },
        confirm: ready ? addPeople(plan.new) : undefined,
        notice: status === "importing" ? IMPORT_WORDS.canLeave : undefined,
        prepared: (await holds(subject, "imports.prepare"))
          ? {
              hasFile: record.file !== undefined,
              fileName: record.file?.name,
              mapping: mapping ?? undefined,
              fields:
                mapping === null || confirmed ? [] : await fieldsFor(subject),
            }
          : undefined,
      };
    },

    async readFileStart(
      { subject, client }: ImportCaller,
      given: Json,
    ): Promise<FileStart | Refused> {
      const refused = await refusedFor(subject, "imports.prepare");

      if (refused !== undefined) {
        return refused;
      }

      const request = fileStartSchema.safeParse(given);

      if (!request.success) {
        return refuse("request_refused");
      }

      if (owners === undefined) {
        return refuse("people_import_not_ready");
      }

      const { importId, ...options } = request.data;

      const found = await createImportRecords(client, subject.tenantId).read(
        importId,
      );

      if (found.outcome === "refused") {
        return found;
      }

      const file = await openCleanFile(owners, found.import, []);

      return "outcome" in file ? file : await readFileStart(file, options);
    },

    async readProblems(
      { subject, client }: ImportCaller,
      given: Json,
    ): Promise<ProblemView | Refused> {
      const refused = await refusedFor(subject, "imports.prepare");

      if (refused !== undefined) {
        return refused;
      }

      const request = problemsSchema.safeParse(given);

      if (!request.success) {
        return refuse("request_refused");
      }

      const { importId, afterRow } = request.data;

      const found = await createImportRecords(
        client,
        subject.tenantId,
      ).readProblems(importId, afterRow, PAGE_ROWS);

      if (found.outcome === "refused") {
        return found;
      }

      return {
        outcome: "found",
        label: IMPORT_WORDS.needsFixing,
        rows: found.rows.map(({ ordinal, problems }) => ({
          row: ordinal,
          problems: problems.map(({ code, column, field }) => ({
            column,
            field,
            ...PROBLEM_WORDS[code],
          })),
        })),
        nextAfterRow: nextAfter(found.rows),
      };
    },

    async readOutcomes(
      { subject, client }: ImportCaller,
      given: Json,
    ): Promise<OutcomeView | Refused> {
      const refused = await refusedFor(subject, "imports.view");

      if (refused !== undefined) {
        return refused;
      }

      const request = outcomesSchema.safeParse(given);

      if (!request.success) {
        return refuse("request_refused");
      }

      const { importId, outcome, afterRow } = request.data;

      const found = await createImportRecords(
        client,
        subject.tenantId,
      ).readOutcomes(importId, outcome, afterRow, PAGE_ROWS);

      if (found.outcome === "refused") {
        return found;
      }

      return {
        outcome: "found",
        rows: found.rows.map(({ ordinal, code }) => ({
          row: ordinal,
          ...(code === null
            ? { happened: IMPORT_WORDS.added }
            : REFUSAL_WORDS[code]),
        })),
        nextAfterRow: nextAfter(found.rows),
      };
    },
  };
}
