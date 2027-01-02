import { createHash } from "node:crypto";

import type { Json, RpcClient } from "@asym/database/types";
import { importProfiles } from "@asym/lib/import/profiles";
import type { ImportProfiles } from "@asym/lib/import/profiles";
import { z } from "zod";

import { openImportReview } from "../../identity/tenant-guard";
import type { ReviewPerson } from "../../identity/tenant-guard";
import {
  addressColumns,
  fileVisibility,
  restrictionFor,
  restrictionKeys,
} from "./column-use";
import { CLEAR_ACTIONS, COLUMN_MODES, LEFT_OUT_REASONS } from "./column-labels";
import {
  alwaysUsed,
  clearedFields,
  columnsToWrite,
  whyNotClear,
  whyNotReplace,
  withModes,
} from "./column-modes";
import { rememberedColumns } from "./remembered-columns";
import { matchHeaders, templateKey } from "./column-matcher";
import { decidedColumns } from "./column-rules";
import type { ColumnsNamed, ColumnsRefused } from "./column-rules";
import { givenRulesSchema } from "./column-schemas";
import { createDataToolsAccess } from "./data-tools-access";
import { decideTogether } from "./decide-together";
import type {
  AccessDecision,
  AccessPorts,
  AccessSubject,
} from "./data-tools-access";
import type { DataToolsKey } from "./data-tools-levels";
import { digestHeading } from "./header-reads";
import { createFileCommands } from "./import-file-commands";
import type { FileRestrictions } from "./import-file-records";
import {
  createFileRecords,
  readFileValues,
  readHeldFile,
} from "./import-file-records";
import {
  chosenEncoding,
  notReadYet,
  openCleanFile,
  PROFILE,
  readHeadings,
  tooManyRows,
} from "./import-files";
import type { CleanFile } from "./import-files";
import { withJob, withNextJob } from "./import-job-request";
import type { JobResult, JobSubject } from "./import-job-request";
import {
  checkResume,
  editableAmong,
  optionFieldFor,
  lockedAmong,
  visibleWrites,
} from "./field-rights";
import { isTooLong, tidyName } from "./import-name";
import { LIVE_IMPORT_OWNERS, MATCH_REASONS } from "./import-owners";
import type { ImportOwners, PeopleField } from "./import-owners";
import {
  createImportRecords,
  IMPORT_KINDS,
  isClearOpen,
  needsBesideRun,
  SEPARATORS,
} from "./import-records";
import type {
  ChosenSource,
  EditTarget,
  FoundImport,
  GivenColumn,
  ImportMapping,
  ImportRecord,
  ImportRecords,
  Saved,
} from "./import-records";
import type { OutcomeCode } from "./outcome-codes";
import { CHOICE_WORDS, columnName, lockedColumnLabel } from "./import-words";
import { editProblemRows, editRowsSchema } from "./plan-edits";
import type { EditResult } from "./plan-edits";
import type { ResultsExport } from "./results-download";
import type { ImportsOperationContext } from "./with-imports-operation";
import { DECIDED_TOGETHER, ROW_CHOICES } from "./plan-groups";
import type { RowChoice } from "./plan-groups";
import { readSights, reviewPages, seesMatch, seesPeers } from "./record-sight";
import { planRefusal } from "./plan-currency";
import { choicesOf, createReviewRecords, groupChoices } from "./review-records";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";
import { sourceFields, sourceSystemOf, sameSystem } from "./source-names";
import { listSourceNamespaces } from "./source-namespaces";
import { checkTarget, staffSwitchReader } from "./switch-state";
import type { SwitchPause } from "./switch-state";
import { identifier } from "./telemetry";
import type { ActivationRegistry } from "./activation-registry";

export interface ImportCommandPorts {
  readonly owners?: ImportOwners | undefined;
  readonly access?: AccessPorts;
  readonly registry?: ActivationRegistry;
  readonly profiles?: ImportProfiles;
  readonly openReview?: typeof openImportReview;
  readonly switchPause?: SwitchPause;
}

export interface ImportCaller {
  readonly subject: AccessSubject;
  readonly client: RpcClient;
}

export interface ReviewCaller extends ImportCaller {
  readonly assignment: ReviewPerson;
}

interface ColumnsOpened {
  readonly owners: ImportOwners;
  readonly found: {
    readonly mapping: ImportMapping | null;
    readonly restrictions?: FileRestrictions;
  };
}

export async function columnRights(
  { owners, found: { mapping, restrictions } }: ColumnsOpened,
  subject: AccessSubject,
) {
  const { fields } = await owners.peopleFields(subject);
  const columns = mapping?.columns ?? [];

  const locked = new Set(
    (await lockedAmong(owners, subject, fields)).map(({ key }) => key),
  );

  const { hidden } = fileVisibility(
    mapping,
    restrictions ?? [],
    fields,
    locked,
  );

  return {
    fields,
    hidden,
    locked,
    closed: new Set([
      ...hidden,
      ...columns.flatMap(({ column, field }) =>
        field !== null && locked.has(field) ? [column] : [],
      ),
    ]),
  };
}

const columnVisibility = (
  { mapping, restrictions }: ColumnsOpened["found"],
  fields: readonly PeopleField[],
  editable: ReadonlySet<string>,
) =>
  fileVisibility(
    mapping,
    restrictions ?? [],
    fields,
    new Set(fields.flatMap(({ key }) => (editable.has(key) ? [] : [key]))),
  );

export type CommandResult = Saved | Refused;

export type ColumnsResult =
  | Saved
  | (Refused & { readonly present?: ColumnsNamed });

export interface MadeDecision {
  readonly id: number;
  readonly choice: RowChoice;
  readonly label: string;
}

export type DecidedResult =
  | (Saved & {
      readonly decided: number;
      readonly others: number;
      readonly notPossible: number;
    })
  | (Refused & {
      readonly present?: MadeDecision & { readonly yours: boolean };
    });

export type ConfirmResult =
  | (Exclude<JobResult, Refused> & { readonly started: boolean })
  | (Refused & { readonly present?: ColumnsNamed });

const edit = {
  operationId: z.guid(),
  importId: z.guid(),
  expectedRevision: z.int32().positive(),
};

const startSchema = z.strictObject({
  operationId: z.guid(),
  kind: z.enum(IMPORT_KINDS),
});

const remap = { ...edit, resetEdits: z.literal(true).optional() };

const headerSchema = z.union([
  z.strictObject({
    ...remap,
    headerRow: z.int32().positive(),
    separator: z.enum(SEPARATORS),
    sheet: z.undefined().optional(),
  }),
  z.strictObject({
    ...remap,
    headerRow: z.int32().positive(),
    separator: z.undefined().optional(),
    sheet: z.int32().positive(),
  }),
]);

const columnChoicesSchema = z.array(
  z.strictObject({
    column: z.int32().positive(),
    field: z.string().nullable(),
    rules: givenRulesSchema.optional(),
    chosen: z.boolean().optional(),
    reason: z.enum(LEFT_OUT_REASONS).optional(),
  }),
);

const fileChoiceSchema = z
  .strictObject({
    ...edit,
    headerRow: z.int32().positive().optional(),
    separator: z.enum(SEPARATORS).optional(),
  })
  .refine(
    ({ headerRow, separator }) =>
      headerRow !== undefined || separator !== undefined,
  );

const columnsSchema = z.strictObject({
  ...remap,
  rememberSource: z.literal(true).optional(),
  remembered: z
    .strictObject({ id: z.guid(), version: z.int32().positive() })
    .optional(),
  columns: columnChoicesSchema,
  addressService: z.boolean().optional(),
  source: z
    .union([
      z.strictObject({ id: z.guid() }),
      z.strictObject({ name: z.string().trim().min(1).max(200) }),
    ])
    .optional(),
});

const savedColumnsSchema = columnsSchema
  .omit({ remembered: true, rememberSource: true })
  .refine(({ columns, source }) => columns.length > 0 || source !== undefined);

const planSchema = z.strictObject(edit);

const modeSchema = z.strictObject({
  ...edit,
  planRevision: z.int32().positive(),
  column: z.int32().positive(),
  mode: z.enum(COLUMN_MODES),
});

const clearFields = {
  ...edit,
  planRevision: z.int32().positive(),
  column: z.int32().positive(),
};

const clearSchema = z.discriminatedUnion("action", [
  z.strictObject({
    ...clearFields,
    action: z.enum(CLEAR_ACTIONS).exclude(["confirm"]),
  }),
  z.strictObject({
    ...clearFields,
    action: z.literal("confirm"),
    values: z.int32().positive(),
  }),
]);

const decisionFields = {
  operationId: z.guid(),
  importId: z.guid(),
  planRevision: z.int32().positive(),
  choice: z.enum(ROW_CHOICES),
};

const holderSchema = z.strictObject({
  operationId: z.guid(),
  importId: z.guid(),
  planRevision: z.int32().positive(),
  row: z.int32().positive(),
  seenAddress: z.int32().positive(),
  keepsAddress: z.literal(true),
});

const rowDecisionSchema = z.strictObject({
  ...decisionFields,
  row: z.int32().positive(),
  seenDecision: z.int32().positive().nullable(),
  recordId: z.guid().optional(),
});

const reasonDecisionSchema = z.strictObject({
  ...decisionFields,
  reason: z.enum(MATCH_REASONS),
  seenRevision: z.int32().positive(),
});

const confirmSchema = z.strictObject({
  ...edit,
  planRevision: z.int32().positive(),
  notWritten: z.array(z.string()).default([]),
});

type ConfirmRequest = z.infer<typeof confirmSchema>;

const partOf = (operationId: string, rows: readonly number[]) => {
  const digest = createHash("sha256")
    .update(JSON.stringify([operationId, rows]))
    .digest("hex");

  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    `8${digest.slice(13, 16)}`,
    `8${digest.slice(17, 20)}`,
    digest.slice(20, 32),
  ].join("-");
};

const refuseColumns = ({
  code,
  present,
}: ColumnsRefused): Refused & { readonly present?: ColumnsNamed } =>
  present === undefined ? refuse(code) : { ...refuse(code), present };

const unlessLate = <Late extends Refused>(
  why: Late,
  { expectedRevision }: { readonly expectedRevision: number },
  { revision }: ImportRecord,
): Late | Refused =>
  expectedRevision === revision ? why : refuse("changed_elsewhere");

const withAddressAnswer = (
  columns: readonly GivenColumn[],
  fields: readonly PeopleField[],
  answer: boolean | undefined,
): readonly GivenColumn[] => {
  const addresses = addressColumns(columns, fields);

  return columns.map(({ fromAddressService: _, ...column }) =>
    answer !== undefined && addresses.has(column.column)
      ? { ...column, fromAddressService: answer }
      : column,
  );
};

const labelsAmong = (
  fields: readonly PeopleField[],
  isWanted: (field: PeopleField) => boolean,
) => fields.flatMap((field) => (isWanted(field) ? [field.label] : []));

async function nameSource(
  { subject: { tenantId }, client }: ImportCaller,
  source: z.output<typeof columnsSchema>["source"],
): Promise<
  { readonly outcome: "named"; readonly source: ChosenSource } | Refused
> {
  if (source === undefined) {
    return refuse("source_not_named");
  }

  if ("id" in source) {
    return { outcome: "named", source: { id: source.id } };
  }

  const sourceSystem = sourceSystemOf(source.name);

  if (sourceSystem === undefined) {
    return refuse("source_name_not_usable");
  }

  const listed = await listSourceNamespaces(client, tenantId);

  if (listed.outcome === "refused") {
    return listed;
  }

  const known = sameSystem(listed.sources, sourceSystem);

  return {
    outcome: "named",
    source:
      known === undefined ? { newSource: sourceSystem } : { id: known.id },
  };
}

interface Admitted<Request> {
  readonly outcome: "admitted";
  readonly records: ImportRecords;
  readonly request: Request;
}

export interface Opened<Request> extends Omit<Admitted<Request>, "outcome"> {
  readonly outcome: "open";
  readonly owners: ImportOwners;
}

export interface Found extends Pick<
  FoundImport,
  "clears" | "clears_confirmed"
> {
  readonly confirmationMapping: FoundImport["confirmationMapping"];
  readonly needs: FoundImport["needs"];
  readonly outcome: "found";
  readonly import: ImportRecord;
  readonly mapping: ImportMapping | null;
  readonly outcomes: FoundImport["outcomes"];
  readonly people_saved: boolean;
  readonly rows_kept: boolean;
  readonly restrictions?: FileRestrictions;
  readonly resume_fields?: FoundImport["resume_fields"];
  readonly resume_replaces: FoundImport["resume_replaces"];
}

const endSchema = z.object({
  operationId: z.guid(),
  importId: z.guid(),
  wish: z.enum(["cancel", "stop"]),
});

const optionChoiceSchema = z.strictObject({
  ...edit,
  column: z.int32().positive(),
  row: z.int32().positive(),
  optionId: z.string().min(1).max(256).nullable(),
});

const discardSchema = z.strictObject(edit);

const renameSchema = z.strictObject({
  operationId: z.guid(),
  importId: z.guid(),
  expectedVersion: z.int32().nonnegative(),
  name: z
    .string()
    .transform(tidyName)
    .refine((name) => !isTooLong(name)),
});

const NOT_HELD: Readonly<Partial<Record<DataToolsKey, OutcomeCode>>> = {
  "imports.replace_values": "replace_not_held",
  "imports.clear_values": "clear_not_held",
};

export const refusedBy = (
  decision: AccessDecision,
  notHeld: OutcomeCode = "access_refused",
): Refused | undefined =>
  decision.allowed
    ? undefined
    : refuse(
        decision.reason === "not_held" ? notHeld : "temporarily_unavailable",
      );

const checkOf = ({ id, check }: ImportRecord): JobSubject | undefined =>
  check && {
    type: "import_plan",
    id,
    planRevision: check.revision,
    personId: check.personId,
  };

export type OpenImport = <Request extends { readonly importId: string }>(
  caller: ImportCaller,
  key: DataToolsKey,
  schema: z.ZodType<Request>,
  given: Json,
) => Promise<(Opened<Request> & { readonly found: Found }) | Refused>;

export function createImportCommands({
  owners = LIVE_IMPORT_OWNERS,
  access,
  registry,
  profiles = importProfiles,
  openReview = openImportReview,
}: ImportCommandPorts = {}) {
  const dataTools = createDataToolsAccess(access);

  const checkAccess = async (
    subject: AccessSubject,
    key: DataToolsKey,
  ): Promise<Refused | undefined> =>
    refusedBy(await dataTools.use(subject, { key }));

  const mayClear = async (
    subject: AccessSubject,
  ): Promise<Refused | undefined> =>
    refusedBy(
      await dataTools.decide(subject, { key: "imports.clear_values" }),
      "clear_not_held",
    );

  const checkBesideRun = async (
    subject: AccessSubject,
    found: Pick<Found, "needs">,
    { importId, operationId }: Omit<EditTarget, "expectedRevision">,
  ): Promise<Refused | undefined> => {
    const about = {
      importId: identifier(importId),
      operationId: identifier(operationId),
    };

    for (const key of needsBesideRun(found)) {
      const denied = refusedBy(
        await dataTools.use(subject, { key }, about),
        NOT_HELD[key],
      );

      if (denied !== undefined) {
        return denied;
      }
    }

    return undefined;
  };

  const admit = async <Request>(
    { subject, client }: ImportCaller,
    key: DataToolsKey,
    schema: z.ZodType<Request>,
    given: Json,
  ): Promise<Admitted<Request> | Refused> => {
    const denied = await checkAccess(subject, key);

    if (denied !== undefined) {
      return denied;
    }

    const request = schema.safeParse(given);

    return request.success
      ? {
          outcome: "admitted",
          records: createImportRecords(client, subject.tenantId),
          request: request.data,
        }
      : refuse("request_refused");
  };

  const begin = async <Request>(
    { subject, client }: ImportCaller,
    { records, request }: Admitted<Request>,
  ): Promise<Opened<Request> | Refused> => {
    const kind = await checkTarget(
      staffSwitchReader(client),
      subject.tenantId,
      "people_import",
      registry,
    );

    if (!kind.on) {
      return refuse(kind.code);
    }

    return owners === undefined
      ? refuse("people_import_not_ready")
      : { outcome: "open", owners, records, request };
  };

  const open = async <Request>(
    caller: ImportCaller,
    key: DataToolsKey,
    schema: z.ZodType<Request>,
    given: Json,
  ): Promise<Opened<Request> | Refused> => {
    const admitted = await admit(caller, key, schema, given);

    return admitted.outcome === "refused"
      ? admitted
      : await begin(caller, admitted);
  };

  const openImport: OpenImport = async (caller, key, schema, given) => {
    const opened = await open(caller, key, schema, given);

    if (opened.outcome === "refused") {
      return opened;
    }

    const found = await opened.records.read(opened.request.importId);

    if (found.outcome === "refused") {
      return found;
    }

    return key === "imports.prepare" && !found.import.prepares
      ? refuse("access_refused")
      : { ...opened, found };
  };

  const openColumns = async <Request extends { readonly importId: string }>(
    caller: ReviewCaller,
    schema: z.ZodType<Request>,
    given: Json,
  ) => {
    const opened = await openImport(caller, "imports.prepare", schema, given);

    if (
      opened.outcome === "refused" ||
      opened.found.import.file === undefined
    ) {
      return opened;
    }

    const { found } = opened;

    const values = await readFileValues(
      openReview(caller.assignment),
      caller.subject.tenantId,
      found.import.id,
      opened.found.import.file.id,
    );

    if (values.outcome === "refused") {
      return values;
    }

    if (values.importRevision !== found.import.revision) {
      return refuse("changed_elsewhere");
    }

    const mapping =
      values.mapping === null
        ? null
        : {
            ...values.mapping,
            columns: withModes(
              values.mapping.columns,
              found.import.columnModes,
              found.import.columnClears,
            ),
          };

    return {
      ...opened,
      found: {
        ...found,
        restrictions: values.restrictions,
        mapping,
        confirmationMapping: mapping,
      },
    };
  };

  const currentFile = async (
    { subject: { tenantId }, assignment }: ReviewCaller,
    {
      owners: ports,
      found: { import: record },
    }: Opened<unknown> & { readonly found: Found },
    fields: readonly PeopleField[],
  ): Promise<
    (CleanFile & { readonly planDigest: string | undefined }) | Refused
  > => {
    if (record.file === undefined) {
      return refuse("changed_elsewhere");
    }

    const held = await readHeldFile(
      openReview(assignment),
      tenantId,
      record.id,
      record.file.id,
    );

    if (held.outcome === "refused") {
      return held;
    }

    if (held.importRevision !== record.revision) {
      return refuse("changed_elsewhere");
    }

    const file = await openCleanFile(
      ports,
      held.file,
      fields,
      undefined,
      profiles,
    );

    return "outcome" in file ? file : { ...file, planDigest: held.planDigest };
  };

  const isCurrent = async (
    caller: ReviewCaller,
    opened: Opened<unknown> & { readonly found: Found },
    planRevision: number,
  ): Promise<OutcomeCode | undefined> => {
    const { owners: ports, records, found } = opened;
    const { import: record, confirmationMapping } = found;

    const mapping =
      found.mapping ??
      (confirmationMapping?.confirmed && record.mappingVersion !== undefined
        ? { version: record.mappingVersion }
        : null);

    if (record.plan?.revision !== planRevision || mapping === null) {
      return "changed_elsewhere";
    }

    const catalog = await ports.peopleFields(caller.subject);
    const file = await currentFile(caller, opened, catalog.fields);

    if ("outcome" in file) {
      return file.code;
    }

    const unread = notReadYet(file);

    if (unread !== undefined) {
      return unread.code;
    }

    const stored = await records.readPlan(record.id, planRevision);

    return stored.outcome === "refused"
      ? stored.code
      : planRefusal(stored.content, file, catalog, mapping, file.planDigest);
  };

  const requestCheck = async (
    { subject }: ImportCaller,
    { records, request }: Opened<EditTarget>,
    code: "changed_elsewhere" | "check_out_of_date",
  ): Promise<ConfirmResult> => {
    const decision = await dataTools.use(subject, { key: "imports.prepare" });

    if (!decision.allowed) {
      return refuse(
        decision.reason === "not_held" ? code : "temporarily_unavailable",
      );
    }

    const requested = await records.requestPlan(request);

    return requested.outcome === "refused"
      ? requested
      : {
          ...withJob(requested, checkOf(requested.import)),
          started: false,
        };
  };

  const fieldsToLeaveOut = async (
    { subject, assignment }: ReviewCaller,
    {
      owners: ports,
      found,
      request,
    }: Opened<ConfirmRequest> & {
      readonly found: Found;
    },
  ): Promise<
    | {
        readonly outcome: "known";
        readonly fields: readonly string[];
        readonly omittedRows: readonly number[];
      }
    | (Refused & { readonly present?: ColumnsNamed })
  > => {
    const { fields } = await ports.peopleFields(subject);

    const columns = found.confirmationMapping?.columns ?? [];

    const mapped = new Set([
      ...columnsToWrite(columns, fields).map(({ field }) => field),
      ...clearedFields(columns, fields),
    ]);

    const used = fields.filter(({ key }) => mapped.has(key));
    const locked = await lockedAmong(ports, subject, used);
    const needed = labelsAmong(locked, ({ required }) => required);

    if (needed.length > 0) {
      return refuseColumns({
        code: "required_field_not_editable",
        present: { fields: needed },
      });
    }

    if (locked.length > 0 && locked.length === used.length) {
      return refuseColumns({
        code: "nothing_editable",
        present: { fields: locked.map(({ label }) => label) },
      });
    }

    const keys = new Set(locked.map(({ key }) => key));

    const shown = new Set(request.notWritten);

    if (keys.size !== shown.size || [...keys].some((key) => !shown.has(key))) {
      return refuse("changed_elsewhere");
    }

    const visible = await visibleWrites(
      createReviewRecords(openReview(assignment), subject.tenantId),
      ports,
      subject,
      found.import,
      fields,
      keys,
      "confirm",
    );

    if (visible.outcome === "refused") {
      return visible;
    }

    return visible.outcome === "none"
      ? refuse("no_writable_rows")
      : {
          outcome: "known",
          fields: [...keys],
          omittedRows: visible.outcome === "some" ? visible.omittedRows : [],
        };
  };

  const recordConfirm = async (
    { records, request }: Pick<Admitted<ConfirmRequest>, "records" | "request">,
    leftOutFields: readonly string[],
    omittedRows: readonly number[] = [],
  ): Promise<ConfirmResult> => {
    const { importId, planRevision } = request;
    const { secondHeavyJob } = profiles.current(PROFILE);

    const confirmed = await records.confirm(
      request,
      planRevision,
      secondHeavyJob === "waiting_to_start",
      leftOutFields,
      omittedRows,
    );

    if (confirmed.outcome === "refused") {
      return confirmed;
    }

    const { actingPersonId: personId } = confirmed.import;

    return {
      ...withJob(
        confirmed,
        personId === undefined
          ? undefined
          : { type: "import", id: importId, planRevision, personId },
      ),
      started: true,
    };
  };

  const refuseUnconfirmed = async (
    { subject }: ImportCaller,
    found: Found,
    leftOut: readonly string[],
  ): Promise<Refused | undefined> =>
    isClearOpen(found, leftOut)
      ? ((await mayClear(subject)) ?? refuse("clear_not_confirmed"))
      : undefined;

  const confirmSeen = async (
    caller: ReviewCaller,
    admitted: Admitted<ConfirmRequest>,
    found: Found | Refused,
  ): Promise<ConfirmResult> => {
    const begun = await begin(caller, admitted);

    if (begun.outcome === "refused") {
      return begun;
    }

    if (found.outcome === "refused") {
      return found;
    }

    const opened = { ...begun, found };

    const { expectedRevision, planRevision } = opened.request;

    if (found.import.revision !== expectedRevision) {
      return await requestCheck(caller, opened, "changed_elsewhere");
    }

    if (
      found.import.plan?.revision === planRevision &&
      found.import.plan.needsCheck
    ) {
      return refuse("check_out_of_date");
    }

    const code = await isCurrent(caller, opened, planRevision);

    if (code !== undefined && code !== "check_out_of_date") {
      return refuse(code);
    }

    const leftOut =
      code === undefined
        ? await fieldsToLeaveOut(caller, opened)
        : refuse(code);

    const answer =
      leftOut.outcome === "refused"
        ? leftOut
        : ((await checkAccess(caller.subject, "imports.run")) ??
          (await refuseUnconfirmed(caller, found, leftOut.fields)) ??
          (await checkBesideRun(caller.subject, found, opened.request)) ??
          (await recordConfirm(opened, leftOut.fields, leftOut.omittedRows)));

    return answer.outcome === "refused" &&
      answer.code === "check_out_of_date" &&
      answer.advice === undefined
      ? await requestCheck(caller, opened, answer.code)
      : answer;
  };

  return {
    async start(caller: ImportCaller, given: Json): Promise<CommandResult> {
      const opened = await open(caller, "imports.prepare", startSchema, given);

      if (opened.outcome === "refused") {
        return opened;
      }

      const { operationId, kind } = opened.request;

      return await opened.records.start(operationId, kind);
    },

    ...createFileCommands(openImport, profiles, ({ subject }) =>
      checkAccess(subject, "imports.prepare"),
    ),

    async confirmHeader(
      caller: ReviewCaller,
      given: Json,
    ): Promise<CommandResult> {
      const opened = await openColumns(caller, headerSchema, given);

      if (opened.outcome === "refused") {
        return opened;
      }

      const { headerRow, separator, sheet, ...target } = opened.request;

      const { confirmed, revision } = opened.found.import;

      if (target.expectedRevision > revision) {
        return refuse("changed_elsewhere");
      }

      if (confirmed || target.expectedRevision !== revision) {
        return await opened.records.recordColumns(target, {
          headerRow,
          separator,
          encoding: undefined,
          columns: [],
          confirmed: false,
        });
      }

      const { fields } = await opened.owners.peopleFields(caller.subject);

      const file = await currentFile(caller, opened, fields);

      if ("outcome" in file) {
        return file;
      }

      const unread = notReadYet(file);

      if (unread !== undefined) {
        return unread;
      }

      if (file.stored.separator !== separator || file.stored.sheet !== sheet) {
        return refuse(
          opened.found.mapping?.hasEdits && !target.resetEdits
            ? "request_refused"
            : "changed_elsewhere",
        );
      }

      const encoding = chosenEncoding(file.stored);

      const read = await createFileRecords(
        caller.client,
        caller.subject.tenantId,
      ).readHeader(
        openReview(caller.assignment),
        target.importId,
        file.stored,
        headerRow,
      );

      if (read.outcome === "refused") {
        return read;
      }

      const { header: below } = read;

      if (below === null) {
        return refuse("header_row_not_usable");
      }

      if ("code" in below) {
        return below.code === "rows_exceeded"
          ? tooManyRows(file)
          : refuse(below.code);
      }

      if (below.rowCount === 0) {
        return refuse("nothing_to_add");
      }

      const isNameless = below.columns.some(
        ({ column, header }) => header === columnName(column),
      );

      const names =
        isNameless && separator !== undefined
          ? await readHeadings(
              file,
              { headerRow, separator, encoding },
              below.columns.at(-1)?.column ?? 0,
            )
          : undefined;

      if (names !== undefined && "outcome" in names) {
        return names;
      }

      const editable = await editableAmong(
        opened.owners,
        caller.subject,
        fields.map(({ key }) => key),
      );

      const restrictions = restrictionKeys(fields);

      const prior = new Map<string, string>();

      for (const earlier of read.previous) {
        const restriction = restrictionFor(earlier, restrictions);

        if (restriction !== undefined) {
          prior.set(
            `${earlier.column}:${templateKey(earlier.header)}`,
            restriction,
          );
        }
      }

      const labels = new Map<string, string>();

      if (sheet !== undefined && isNameless) {
        for (const { label } of fields) {
          labels.set(digestHeading(file.stored.id, label), label);
        }
      }

      const namesForMatching = below.columns.map(
        ({ column, headingDigest, header }) => {
          if (sheet !== undefined && header === columnName(column)) {
            return labels.get(headingDigest ?? "") ?? "";
          }

          return names === undefined ? header : (names[column - 1] ?? "");
        },
      );

      const matches = matchHeaders(
        below.columns.map(({ empty, refused }, index) =>
          empty || refused !== undefined ? "" : (namesForMatching[index] ?? ""),
        ),
        fields,
      ).map((match) =>
        match !== undefined && editable.has(match.field) ? match : undefined,
      );

      return await opened.records.recordColumns(target, {
        headerRow,
        separator,
        encoding,
        columns: below.columns.map(({ headingDigest: _, ...column }, index) => {
          const match = matches[index];
          const header = namesForMatching[index];

          const carried = prior.get(
            `${column.column}:${templateKey(column.header)}`,
          );

          const restrictionField =
            carried ??
            (!column.empty && header !== undefined
              ? restrictions.fromHeader(header)
              : undefined);

          const isHidden = column.header === columnName(column.column);

          const stored = {
            ...column,
            field: null,
            ...(restrictionField !== undefined && { restrictionField }),
          };

          return match === undefined || (isHidden && match.as !== "same_name")
            ? { ...stored, proposed: null }
            : { ...stored, proposed: match.field, proposedAs: match.as };
        }),
        confirmed: false,
      });
    },

    async confirmColumns(
      caller: ReviewCaller,
      given: Json,
      hidden = false,
    ): Promise<ColumnsResult> {
      const opened = await openColumns(caller, columnsSchema, given);

      if (opened.outcome === "refused") {
        return opened;
      }

      const {
        columns: decisions,
        remembered,
        rememberSource,
        source,
        addressService,
        ...target
      } = opened.request;

      const { mapping } = opened.found;

      if (mapping === null) {
        return refuse("changed_elsewhere");
      }

      const catalog = await opened.owners.peopleFields(caller.subject);

      const editable = await editableAmong(
        opened.owners,
        caller.subject,
        catalog.fields.map(({ key }) => key),
      );

      const locked = catalog.fields.flatMap((field) =>
        field.required && !editable.has(field.key)
          ? [lockedColumnLabel(field)]
          : [],
      );

      if (locked.length > 0) {
        return refuseColumns({
          code: "required_field_not_editable",
          present: { fields: locked },
        });
      }

      const { hidden: closed, all } = columnVisibility(
        opened.found,
        catalog.fields,
        editable,
      );

      if (all) {
        return refuse("restriction_required");
      }

      const record = opened.found.import;

      const suggested =
        remembered && rememberedColumns(record, mapping, catalog.fields);

      if (
        remembered &&
        target.expectedRevision === record.revision &&
        (hidden ||
          remembered.id !== suggested?.offer.id ||
          remembered.version !== suggested.offer.version)
      ) {
        return refuse("changed_elsewhere");
      }

      const decided = decidedColumns(
        suggested?.columns ?? mapping.columns,
        decisions,
        catalog.fields,
        editable,
        { closed, hidden },
      );

      if ("code" in decided) {
        return unlessLate(refuseColumns(decided), target, opened.found.import);
      }

      const { columns } = decided;

      const matched = new Set(columns.map(({ field }) => field));

      const missing = labelsAmong(
        catalog.fields,
        ({ key, required }) => required && !matched.has(key),
      );

      if (missing.length > 0) {
        return refuseColumns({
          code: "required_columns_missing",
          present: { fields: missing },
        });
      }

      const addresses = addressColumns(columns, catalog.fields);

      if (addresses.size > 0 && addressService === undefined) {
        return refuse("address_source_needed");
      }

      const namesSource = sourceFields(catalog).some((key) => matched.has(key));

      const named =
        namesSource || rememberSource
          ? await nameSource(caller, source)
          : undefined;

      if (named?.outcome === "refused") {
        return named;
      }

      return await opened.records.recordColumns(
        target,
        {
          ...mapping,
          columns: withAddressAnswer(columns, catalog.fields, addressService),
          confirmed: true,
        },
        named?.source,
        remembered,
        !namesSource && rememberSource === true,
      );
    },

    async saveColumns(
      caller: ReviewCaller,
      given: Json,
      hidden = false,
    ): Promise<ColumnsResult> {
      const opened = await openColumns(caller, savedColumnsSchema, given);

      if (opened.outcome === "refused") {
        return opened;
      }

      const {
        columns: choices,
        source,
        addressService,
        ...target
      } = opened.request;

      const { mapping } = opened.found;

      if (mapping === null) {
        return refuse("changed_elsewhere");
      }

      const { fields } = await opened.owners.peopleFields(caller.subject);

      const editable = await editableAmong(
        opened.owners,
        caller.subject,
        fields.map(({ key }) => key),
      );

      const { hidden: closed, all } = columnVisibility(
        opened.found,
        fields,
        editable,
      );

      if (all) {
        return refuse("restriction_required");
      }

      const decided = decidedColumns(
        mapping.columns,
        choices,
        fields,
        editable,
        { closed, hidden, isDraft: true },
      );

      if ("code" in decided) {
        return unlessLate(refuseColumns(decided), target, opened.found.import);
      }

      const named =
        source === undefined ? undefined : await nameSource(caller, source);

      if (named?.outcome === "refused") {
        return named;
      }

      const answered = mapping.columns.find(
        ({ fromAddressService }) => fromAddressService !== undefined,
      );

      return await opened.records.recordColumns(
        target,
        {
          ...mapping,
          columns: withAddressAnswer(
            decided.columns,
            fields,
            addressService ?? answered?.fromAddressService,
          ),
          confirmed: false,
          areChoices: true,
        },
        named?.source,
      );
    },

    async saveFileChoice(
      caller: ImportCaller,
      given: Json,
    ): Promise<CommandResult> {
      const opened = await openImport(
        caller,
        "imports.prepare",
        fileChoiceSchema,
        given,
      );

      if (opened.outcome === "refused") {
        return opened;
      }

      const { headerRow, separator, ...target } = opened.request;

      return separator !== undefined &&
        opened.found.import.file?.type === "xlsx"
        ? refuse("request_refused")
        : await opened.records.recordFileChoice(target, {
            headerRow,
            separator,
          });
    },

    async chooseMode(
      caller: ReviewCaller,
      given: Json,
    ): Promise<CommandResult> {
      const opened = await openColumns(caller, modeSchema, given);

      if (opened.outcome === "refused") {
        return opened;
      }

      const { request, records, found } = opened;
      const { closed, fields } = await columnRights(opened, caller.subject);

      if (closed.has(request.column)) {
        return refuse("access_refused");
      }

      const columns = found.mapping?.columns ?? [];

      const chosen = columns.find(({ column }) => column === request.column);

      if (
        request.mode === "ignore" &&
        chosen !== undefined &&
        alwaysUsed(chosen, fields) !== undefined
      ) {
        return refuse("column_always_used");
      }

      if (request.mode === "replace") {
        const denied = refusedBy(
          await dataTools.decide(caller.subject, {
            key: "imports.replace_values",
          }),
          "replace_not_held",
        );

        if (denied !== undefined) {
          return denied;
        }

        if (
          chosen !== undefined &&
          chosen.field !== null &&
          whyNotReplace(chosen, columns, fields) !== undefined
        ) {
          return refuse("column_cannot_replace");
        }
      }

      return await records.chooseMode(request, request);
    },

    async clearColumn(
      caller: ReviewCaller,
      given: Json,
    ): Promise<CommandResult> {
      const opened = await openColumns(caller, clearSchema, given);

      if (opened.outcome === "refused") {
        return opened;
      }

      const { request, records, found } = opened;
      const { closed, fields } = await columnRights(opened, caller.subject);

      if (closed.has(request.column)) {
        return refuse("access_refused");
      }

      if (request.action !== "take_back") {
        const denied = await mayClear(caller.subject);

        if (denied !== undefined) {
          return denied;
        }

        const columns = found.mapping?.columns ?? [];
        const chosen = columns.find(({ column }) => column === request.column);

        if (
          chosen !== undefined &&
          chosen.field !== null &&
          whyNotClear(chosen, columns, fields) !== undefined
        ) {
          return refuse("column_cannot_clear");
        }
      }

      return await records.clearColumn(request, request);
    },

    async buildPlan(caller: ReviewCaller, given: Json): Promise<JobResult> {
      const opened = await openColumns(caller, planSchema, given);

      if (opened.outcome === "refused") {
        return opened;
      }

      const { request, records, found } = opened;

      if (!found.import.confirmed) {
        if (found.mapping?.confirmed !== true) {
          return unlessLate(
            refuse("columns_not_confirmed"),
            request,
            found.import,
          );
        }

        const file = await currentFile(caller, opened, []);

        const refused = "outcome" in file ? file : notReadYet(file);

        if (refused !== undefined) {
          return refused;
        }
      }

      const requested = await records.requestPlan(request);

      return requested.outcome === "refused"
        ? requested
        : withJob(requested, checkOf(requested.import));
    },

    async downloadRows(
      caller: ReviewCaller,
      given: Json,
      audit?: ImportsOperationContext["audit"],
      signal?: AbortSignal,
    ) {
      const { downloadSchema, streamFileRows } = await import("./row-download");

      const opened = await openColumns(caller, downloadSchema, given);

      if (opened.outcome === "refused") {
        return opened;
      }

      if (!audit) {
        return refuse("request_refused");
      }

      return await streamFileRows(
        openReview(caller.assignment),
        opened.found,
        opened.request,
        (await columnRights(opened, caller.subject)).hidden,
        audit,
        async () => await checkAccess(caller.subject, "imports.prepare"),
        signal,
      );
    },

    async downloadResults(
      caller: ReviewCaller,
      given: Json,
      exporting: ResultsExport,
      signal?: AbortSignal,
    ) {
      const { subject, client, assignment } = caller;

      const check = async () =>
        refusedBy(await dataTools.decideResultsDownload(subject));

      const denied = await check();

      if (denied) {
        return denied;
      }

      const { resultsSchema, streamResults } =
        await import("./results-download");

      const request = resultsSchema.safeParse(given);

      if (!request.success) {
        return refuse("request_refused");
      }

      const opened = await begin(caller, {
        outcome: "admitted",
        records: createImportRecords(client, subject.tenantId),
        request: request.data,
      });

      if (opened.outcome === "refused") {
        return opened;
      }

      const found = await opened.records.read(request.data.importId);

      if (found.outcome === "refused") {
        return found;
      }

      return await streamResults(
        {
          ...exporting,
          review: openReview(assignment),
          owners: opened.owners,
          viewer: subject,
          check,
          charge: dataTools.charge,
          signal,
        },
        found,
        request.data,
      );
    },

    async editRows(
      caller: ReviewCaller,
      given: Json,
      signal?: AbortSignal,
    ): Promise<EditResult> {
      const opened = await openColumns(caller, editRowsSchema, given);

      if (opened.outcome === "refused") {
        return opened;
      }

      return await editProblemRows(
        openReview(caller.assignment),
        opened.found.import,
        opened.found.mapping,
        opened.request,
        async () => (await columnRights(opened, caller.subject)).closed,
        async () => await checkAccess(caller.subject, "imports.prepare"),
        signal,
      );
    },

    async decideHolder(
      caller: ReviewCaller,
      given: Json,
    ): Promise<DecidedResult> {
      const opened = await openImport(
        caller,
        "imports.prepare",
        holderSchema,
        given,
      );

      if (opened.outcome === "refused") {
        return opened;
      }

      const { request, owners: port } = opened;

      const review = createReviewRecords(
        openReview(caller.assignment),
        caller.subject.tenantId,
      );

      const read = await review.readRows({
        importId: request.importId,
        planRevision: request.planRevision,
        afterRow: request.row - 1,
        limit: 1,
      });

      if (read.outcome === "refused") {
        return read;
      }

      const row = read.rows[0];
      const sights = await readSights(port, caller.subject, read.rows);

      if (
        row?.row !== request.row ||
        !row.address ||
        !seesMatch(row, sights) ||
        !seesPeers(row, sights)
      ) {
        return refuse("changed_elsewhere");
      }

      const { fields } = await port.peopleFields(caller.subject);
      const emails = fields.filter((field) => field.kind === "email");

      if (
        !emails.length ||
        (await lockedAmong(port, caller.subject, emails)).length > 0
      ) {
        return refuse("access_refused");
      }

      const decided = await review.decideHolder(request);

      return decided.outcome === "refused"
        ? decided
        : { ...decided, others: 0, notPossible: 0 };
    },
    async decideRow(caller: ReviewCaller, given: Json): Promise<DecidedResult> {
      const opened = await openImport(
        caller,
        "imports.prepare",
        rowDecisionSchema,
        given,
      );

      if (opened.outcome === "refused") {
        return opened;
      }

      const { row, seenDecision, ...decision } = opened.request;

      const review = createReviewRecords(
        openReview(caller.assignment),
        caller.subject.tenantId,
      );

      const readRow = async () => {
        const read = await review.readRows({
          importId: decision.importId,
          planRevision: decision.planRevision,
          afterRow: row - 1,
          limit: 1,
        });

        if (read.outcome === "refused") {
          return read;
        }

        const [wanted] = read.rows;

        const sights = await readSights(
          opened.owners,
          caller.subject,
          read.rows,
        );

        if (
          decision.recordId !== undefined &&
          (decision.choice !== "use_match" ||
            !wanted?.match_options?.some(
              ({ record_id: id }) =>
                id === decision.recordId && sights.get(id)?.sight === "seen",
            ))
        ) {
          return refuse("changed_elsewhere");
        }

        return wanted?.row === row &&
          seesMatch(wanted, sights) &&
          seesPeers(wanted, sights)
          ? wanted
          : refuse("changed_elsewhere");
      };

      const wanted = await readRow();

      if ("outcome" in wanted) {
        return wanted;
      }

      if (
        wanted.reason_code === null ||
        (wanted.multiple &&
          decision.choice === "use_match" &&
          decision.recordId === undefined) ||
        !choicesOf(wanted).includes(decision.choice)
      ) {
        return refuse("changed_elsewhere");
      }

      const decided = await review.decideRows({
        ...decision,
        reason: wanted.reason_code,
        rows: [row],
        seenDecision,
        skipChanged: false,
      });

      if (decided.outcome !== "refused") {
        return { ...decided, others: 0, notPossible: 0 };
      }

      const now =
        decided.code === "changed_elsewhere" ? await readRow() : decided;

      return "outcome" in now ||
        now.decision === null ||
        now.decision_id === null ||
        now.decision_id === seenDecision
        ? decided
        : {
            ...decided,
            present: {
              id: now.decision_id,
              choice: now.decision,
              label: CHOICE_WORDS[now.decision],
              yours: now.decided_by_viewer === true,
            },
          };
    },

    async decideReason(
      caller: ReviewCaller,
      given: Json,
    ): Promise<DecidedResult> {
      const opened = await openImport(
        caller,
        "imports.prepare",
        reasonDecisionSchema,
        given,
      );

      if (opened.outcome === "refused") {
        return opened;
      }

      const { operationId, importId, planRevision, reason, choice } =
        opened.request;

      const { seenRevision } = opened.request;

      const review = createReviewRecords(
        openReview(caller.assignment),
        caller.subject.tenantId,
      );

      let saved: Saved = { outcome: "existing", import: opened.found.import };

      if (reason === DECIDED_TOGETHER) {
        return await decideTogether(
          review,
          opened.owners,
          caller.subject,
          { operationId, importId, planRevision, seenRevision, choice },
          saved,
        );
      }

      let decided = 0;
      let others = 0;
      let notPossible = 0;

      for await (const page of reviewPages(
        review,
        opened.owners,
        caller.subject,
        { importId, planRevision, reason, afterRow: 0 },
      )) {
        if (page.outcome === "refused") {
          return page;
        }

        const visible = page.rows.filter(
          (row) => seesMatch(row, page.sights) && seesPeers(row, page.sights),
        );

        const since = visible.filter(
          ({ decision_id: id }) => id !== null && id > seenRevision,
        );

        decided += since.filter(
          (row) => row.decided_by_viewer === true && row.decision === choice,
        ).length;

        others += since.filter((row) => row.decided_by_viewer === false).length;

        const undecided = visible.filter(
          ({ group, decision }) =>
            group === "needs_decision" && decision === null,
        );

        const rows = undecided
          .filter((row) => groupChoices(row).includes(choice))
          .map(({ row }) => row);

        notPossible += undecided.length - rows.length;

        if (rows.length > 0) {
          const part = await review.decideRows({
            operationId: partOf(operationId, rows),
            importId,
            planRevision,
            choice,
            reason,
            rows,
            seenDecision: null,
            skipChanged: true,
          });

          if (part.outcome === "refused") {
            return part;
          }

          saved = part;
          decided += part.decided;
          others += rows.length - part.decided;
        }
      }

      return {
        outcome: saved.outcome,
        import: saved.import,
        decided,
        others,
        notPossible,
      };
    },

    async confirm(caller: ReviewCaller, given: Json): Promise<ConfirmResult> {
      const admitted = await admit(caller, "imports.run", confirmSchema, given);

      if (admitted.outcome === "refused") {
        return admitted;
      }

      const { records, request } = admitted;
      const found = await records.read(request.importId);

      if (found.outcome === "found" && found.import.confirmed) {
        return await recordConfirm(admitted, request.notWritten);
      }

      const answer = await confirmSeen(caller, admitted, found);

      if (answer.outcome !== "refused") {
        return answer;
      }

      const now = await records.read(request.importId);

      return now.outcome === "found" && now.import.confirmed
        ? await recordConfirm(admitted, request.notWritten)
        : answer;
    },

    async resume(caller: ReviewCaller, given: Json): Promise<JobResult> {
      const opened = await openImport(
        caller,
        "imports.run",
        z.strictObject(edit),
        given,
      );

      if (opened.outcome === "refused") {
        return opened;
      }

      const { found, owners: ports, records, request } = opened;

      if (request.expectedRevision > found.import.revision) {
        return refuse("changed_elsewhere");
      }

      const current = found.import.revision === request.expectedRevision;

      const checked = current
        ? await checkResume(
            createReviewRecords(
              openReview(caller.assignment),
              caller.subject.tenantId,
            ),
            ports,
            caller.subject,
            found,
          )
        : undefined;

      if (checked?.outcome === "refused") {
        return checked;
      }

      const denied = current
        ? await checkBesideRun(caller.subject, found, request)
        : undefined;

      if (denied !== undefined) {
        return denied;
      }

      const resumed = await records.resume(request, checked?.fields ?? []);

      return resumed.outcome === "refused" ? resumed : withNextJob(resumed);
    },

    async chooseValue(
      caller: ReviewCaller,
      given: Json,
      hidden = false,
    ): Promise<CommandResult> {
      const opened = await openColumns(caller, optionChoiceSchema, given);

      if (opened.outcome === "refused") {
        return opened;
      }

      if (hidden) {
        return refuse("access_refused");
      }

      const { request, found } = opened;

      const field = await optionFieldFor(
        opened.owners,
        caller.subject,
        found,
        request.column,
      );

      if (field.outcome === "refused") {
        return field;
      }

      if (
        request.optionId !== null &&
        !field.options.some((choice) => choice.id === request.optionId)
      ) {
        return refuse("request_refused");
      }

      return await opened.records.chooseValue(request);
    },

    async discard(caller: ImportCaller, given: Json): Promise<CommandResult> {
      const opened = await open(
        caller,
        "imports.prepare",
        discardSchema,
        given,
      );

      if (opened.outcome === "refused") {
        return opened;
      }

      const { operationId, importId, expectedRevision } = opened.request;

      return await opened.records.discard(
        operationId,
        importId,
        expectedRevision,
      );
    },

    async rename(caller: ImportCaller, given: Json): Promise<CommandResult> {
      const denied = refusedBy(await dataTools.decideManage(caller.subject));

      if (denied !== undefined) {
        return denied;
      }

      const opened = await open(caller, "imports.prepare", renameSchema, given);

      if (opened.outcome === "refused") {
        return opened;
      }

      const { operationId, importId, expectedVersion, name } = opened.request;

      return name === ""
        ? refuse("name_needed")
        : await opened.records.rename(
            operationId,
            importId,
            expectedVersion,
            name,
          );
    },

    async end(caller: ImportCaller, given: Json): Promise<JobResult> {
      const admitted = await admit(caller, "imports.run", endSchema, given);

      if (admitted.outcome === "refused") {
        return admitted;
      }

      const { operationId, importId, wish } = admitted.request;
      const ended = await admitted.records.end(operationId, importId, wish);

      return ended.outcome === "refused" ? ended : withNextJob(ended);
    },
  };
}
