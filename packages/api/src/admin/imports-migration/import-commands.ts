import { createHash } from "node:crypto";

import type { Json, RpcClient } from "@asym/database/types";
import { importProfiles } from "@asym/lib/import/profiles";
import type { ImportProfiles } from "@asym/lib/import/profiles";
import { assertPlanCurrent } from "@asym/lib/import/text";
import type { ImportStagedPlan } from "@asym/lib/import/text";
import { z } from "zod";

import { openImportReview } from "../../identity/tenant-guard";
import type { ReviewPerson } from "../../identity/tenant-guard";
import { addressColumns } from "./column-use";
import { decidedColumns } from "./column-rules";
import { givenRulesSchema } from "./column-schemas";
import { createDataToolsAccess } from "./data-tools-access";
import type { AccessPorts, AccessSubject } from "./data-tools-access";
import type { DataToolsKey } from "./data-tools-levels";
import { digestHeading, plainHeading } from "./header-reads";
import { createFileCommands } from "./import-file-commands";
import { createFileRecords } from "./import-file-records";
import {
  chosenEncoding,
  notReadYet,
  openCleanFile,
  readHeadings,
  requiredKeys,
  reviewOf,
} from "./import-files";
import type { CleanFile } from "./import-files";
import { withJob } from "./import-job-request";
import type { JobResult } from "./import-job-request";
import { LIVE_IMPORT_OWNERS, MATCH_REASONS } from "./import-owners";
import type { ImportOwners, PeopleField } from "./import-owners";
import {
  createImportRecords,
  IMPORT_KINDS,
  SEPARATORS,
} from "./import-records";
import type {
  ImportMapping,
  ImportRecord,
  ImportRecords,
  Saved,
} from "./import-records";
import type { OutcomeCode } from "./outcome-codes";
import { CHOICE_WORDS, columnName } from "./import-words";
import { ROW_CHOICES } from "./plan-groups";
import type { RowChoice } from "./plan-groups";
import { readSights, reviewPages, seesMatch } from "./record-sight";
import { choicesOf, createReviewRecords } from "./review-records";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";
import {
  MAIN_INSTALLATION,
  sourceFields,
  sourceSystemOf,
  sameSystem,
} from "./source-names";
import {
  listSourceNamespaces,
  registerSourceNamespace,
} from "./source-namespaces";
import { currentStoredPlan } from "./stored-plan";
import { checkTarget, staffSwitchReader } from "./switch-state";
import type { ActivationRegistry } from "./activation-registry";

export interface ImportCommandPorts {
  readonly owners?: ImportOwners | undefined;
  readonly access?: AccessPorts;
  readonly registry?: ActivationRegistry;
  readonly profiles?: ImportProfiles;
  readonly openReview?: typeof openImportReview;
}

export interface ImportCaller {
  readonly subject: AccessSubject;
  readonly client: RpcClient;
}

export interface ReviewCaller extends ImportCaller {
  readonly assignment: ReviewPerson;
}

export type CommandResult = Saved | Refused;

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

const edit = {
  operationId: z.guid(),
  importId: z.guid(),
  expectedRevision: z.int().positive(),
};

const startSchema = z.strictObject({
  operationId: z.guid(),
  kind: z.enum(IMPORT_KINDS),
});

const headerSchema = z.union([
  z.strictObject({
    ...edit,
    headerRow: z.int().positive(),
    separator: z.enum(SEPARATORS),
    sheet: z.undefined().optional(),
  }),
  z.strictObject({
    ...edit,
    headerRow: z.int().positive(),
    separator: z.undefined().optional(),
    sheet: z.int().positive(),
  }),
]);

const columnsSchema = z.strictObject({
  ...edit,
  columns: z.array(
    z.strictObject({
      column: z.int().positive(),
      field: z.string().nullable(),
      rules: givenRulesSchema.optional(),
    }),
  ),
  addressService: z.boolean().optional(),
  source: z
    .union([
      z.strictObject({ id: z.guid() }),
      z.strictObject({ name: z.string().trim().min(1).max(200) }),
    ])
    .optional(),
});

const planSchema = z.strictObject(edit);

const decisionFields = {
  operationId: z.guid(),
  importId: z.guid(),
  planRevision: z.int().positive(),
  choice: z.enum(ROW_CHOICES),
};

const rowDecisionSchema = z.strictObject({
  ...decisionFields,
  row: z.int().positive(),
  seenDecision: z.int().positive().nullable(),
});

const reasonDecisionSchema = z.strictObject({
  ...decisionFields,
  reason: z.enum(MATCH_REASONS),
  seenRevision: z.int().positive(),
});

const confirmSchema = z.strictObject({
  operationId: z.guid(),
  importId: z.guid(),
  planRevision: z.int().positive(),
});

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

async function nameSource(
  { subject: { tenantId }, client }: ImportCaller,
  source: z.output<typeof columnsSchema>["source"],
): Promise<{ readonly outcome: "named"; readonly id: string } | Refused> {
  if (source === undefined) {
    return refuse("source_not_named");
  }

  if ("id" in source) {
    return { outcome: "named", id: source.id };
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

  if (known !== undefined) {
    return { outcome: "named", id: known.id };
  }

  const registered = await registerSourceNamespace(client, tenantId, {
    sourceSystem,
    installation: MAIN_INSTALLATION,
    mode: "live",
  });

  return registered.outcome === "refused"
    ? registered
    : { outcome: "named", id: registered.id };
}

export interface Opened<Request> {
  readonly outcome: "open";
  readonly owners: ImportOwners;
  readonly records: ImportRecords;
  readonly request: Request;
}

export interface Found {
  readonly outcome: "found";
  readonly import: ImportRecord;
  readonly mapping: ImportMapping | null;
}

export type OpenImport = <Request extends { readonly importId: string }>(
  caller: ImportCaller,
  key: DataToolsKey,
  schema: z.ZodType<Request>,
  given: Json,
) => Promise<(Opened<Request> & { readonly found: Found }) | Refused>;

function planNow(
  plan: ImportStagedPlan,
  { sheet, separator }: ImportMapping,
  now: Pick<
    ImportStagedPlan,
    "mapping" | "requiredFields" | "revisions" | "sourceDigest" | "target"
  >,
): ImportStagedPlan | undefined {
  const { encoding, separator: _, sheet: __, ...shared } = plan;

  if (sheet !== undefined) {
    return { ...shared, ...now, sheet };
  }

  return encoding === undefined
    ? undefined
    : { ...shared, ...now, encoding, separator };
}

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
  ): Promise<Refused | undefined> => {
    const decision = await dataTools.use(subject, { key });

    return decision.allowed
      ? undefined
      : refuse(
          decision.reason === "not_held"
            ? "access_refused"
            : "temporarily_unavailable",
        );
  };

  const open = async <Request>(
    { subject, client }: ImportCaller,
    key: DataToolsKey,
    schema: z.ZodType<Request>,
    given: Json,
  ): Promise<Opened<Request> | Refused> => {
    const denied = await checkAccess(subject, key);

    if (denied !== undefined) {
      return denied;
    }

    const request = schema.safeParse(given);

    if (!request.success) {
      return refuse("request_refused");
    }

    const { tenantId } = subject;

    const kind = await checkTarget(
      staffSwitchReader(client),
      tenantId,
      "people_import",
      registry,
    );

    if (!kind.on) {
      return refuse(kind.code);
    }

    return owners === undefined
      ? refuse("people_import_not_ready")
      : {
          outcome: "open",
          owners,
          records: createImportRecords(client, tenantId),
          request: request.data,
        };
  };

  const openImport: OpenImport = async (caller, key, schema, given) => {
    const opened = await open(caller, key, schema, given);

    if (opened.outcome === "refused") {
      return opened;
    }

    const found = await opened.records.read(opened.request.importId);

    return found.outcome === "refused" ? found : { ...opened, found };
  };

  const currentFile = async (
    { subject: { tenantId }, client }: ImportCaller,
    { owners: ports, found }: Opened<unknown> & { readonly found: Found },
    fields: readonly PeopleField[],
  ): Promise<CleanFile | Refused> => {
    const stored = await createFileRecords(client, tenantId).read(
      found.import.id,
    );

    return stored.outcome === "refused"
      ? stored
      : await openCleanFile(ports, stored.file, fields);
  };

  const isCurrent = async (
    caller: ImportCaller,
    opened: Opened<unknown> & { readonly found: Found },
    planRevision: number,
  ): Promise<OutcomeCode | undefined> => {
    const { owners: ports, records, found } = opened;
    const { import: record, mapping } = found;

    if (record.plan?.revision !== planRevision || mapping === null) {
      return "changed_elsewhere";
    }

    const catalog = await ports.peopleFields(caller.subject);
    const file = await currentFile(caller, opened, catalog.fields);

    if ("outcome" in file) {
      return file.code;
    }

    const unread = notReadYet(file.stored);

    if (unread !== undefined) {
      return unread.code;
    }

    const stored = await records.readPlan(record.id, planRevision);

    if (stored.outcome === "refused") {
      return stored.code;
    }

    const plan = currentStoredPlan(stored.content);

    if (plan === undefined) {
      return "check_out_of_date";
    }

    const now = planNow(plan, mapping, {
      sourceDigest: file.digest,
      target: file.accepted.target,
      ...reviewOf(mapping, catalog),
    });

    return now !== undefined && assertPlanCurrent(plan, now).ok
      ? undefined
      : "check_out_of_date";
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
      caller: ImportCaller,
      given: Json,
    ): Promise<CommandResult> {
      const opened = await openImport(
        caller,
        "imports.prepare",
        headerSchema,
        given,
      );

      if (opened.outcome === "refused") {
        return opened;
      }

      const { headerRow, separator, sheet, ...target } = opened.request;

      if (opened.found.import.confirmed) {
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

      const unread = notReadYet(file.stored);

      if (unread !== undefined) {
        return unread;
      }

      if (file.stored.separator !== separator || file.stored.sheet !== sheet) {
        return refuse("changed_elsewhere");
      }

      const encoding = chosenEncoding(file.stored);

      const read = await createFileRecords(
        caller.client,
        caller.subject.tenantId,
      ).readHeader(target.importId, file.stored, headerRow);

      if (read.outcome === "refused") {
        return read;
      }

      const { header: below } = read;

      if (below === null) {
        return refuse("header_row_not_usable");
      }

      if ("code" in below) {
        return refuse(below.code);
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
              below.columns.length,
            )
          : below.columns.map(({ header }) => header);

      if ("outcome" in names) {
        return names;
      }

      const labels = new Map<string, string>();
      const digests = new Map<string, string>();

      for (const { label, key } of fields) {
        const name = plainHeading(label);

        if (labels.has(name)) {
          continue;
        }

        labels.set(name, key);

        if (sheet !== undefined && isNameless) {
          digests.set(digestHeading(file.stored.id, label), key);
        }
      }

      const fieldFor = (index: number, digest: string | undefined) => {
        const header = names[index] ?? "";

        return sheet !== undefined && header === columnName(index + 1)
          ? (digests.get(digest ?? "") ?? null)
          : (labels.get(plainHeading(header)) ?? null);
      };

      return await opened.records.recordColumns(target, {
        headerRow,
        separator,
        encoding,
        columns: below.columns.map(({ headingDigest, ...column }, index) => ({
          ...column,
          proposed:
            column.refused === undefined
              ? fieldFor(index, headingDigest)
              : null,
          field: null,
        })),
        confirmed: false,
      });
    },

    async confirmColumns(
      caller: ImportCaller,
      given: Json,
    ): Promise<CommandResult> {
      const opened = await openImport(
        caller,
        "imports.prepare",
        columnsSchema,
        given,
      );

      if (opened.outcome === "refused") {
        return opened;
      }

      const {
        columns: decisions,
        source,
        addressService,
        ...target
      } = opened.request;

      const { mapping } = opened.found;

      if (mapping === null) {
        return refuse("changed_elsewhere");
      }

      const catalog = await opened.owners.peopleFields(caller.subject);

      const decided = decidedColumns(
        mapping.columns,
        decisions,
        catalog.fields,
      );

      if ("code" in decided) {
        return refuse(decided.code);
      }

      const { columns } = decided;

      const matched = new Set(columns.map(({ field }) => field));

      if (!requiredKeys(catalog).every((key) => matched.has(key))) {
        return refuse("required_columns_missing");
      }

      const addresses = addressColumns(columns, catalog.fields);

      if (addresses.size > 0 && addressService === undefined) {
        return refuse("address_source_needed");
      }

      const namesSource = sourceFields(catalog).some((key) => matched.has(key));
      const named = namesSource ? await nameSource(caller, source) : undefined;

      if (named?.outcome === "refused") {
        return named;
      }

      return await opened.records.recordColumns(
        target,
        {
          ...mapping,
          columns: columns.map(({ fromAddressService: _, ...column }) =>
            addressService !== undefined && addresses.has(column.column)
              ? { ...column, fromAddressService: addressService }
              : column,
          ),
          confirmed: true,
        },
        named?.id,
      );
    },

    async buildPlan(caller: ImportCaller, given: Json): Promise<JobResult> {
      const opened = await openImport(
        caller,
        "imports.prepare",
        planSchema,
        given,
      );

      if (opened.outcome === "refused") {
        return opened;
      }

      const { request, records, found } = opened;

      if (!found.import.confirmed) {
        if (found.mapping?.confirmed !== true) {
          return refuse("columns_not_confirmed");
        }

        const file = await currentFile(caller, opened, []);

        const refused = "outcome" in file ? file : notReadYet(file.stored);

        if (refused !== undefined) {
          return refused;
        }
      }

      const requested = await records.requestPlan(request);

      return requested.outcome === "refused"
        ? requested
        : withJob(
            requested,
            requested.import.check && {
              type: "import_plan",
              id: requested.import.id,
              planRevision: requested.import.check.revision,
              personId: requested.import.check.personId,
            },
          );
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

        return wanted?.row === row && seesMatch(wanted, sights)
          ? wanted
          : refuse("changed_elsewhere");
      };

      const wanted = await readRow();

      if ("outcome" in wanted) {
        return wanted;
      }

      if (
        wanted.reason_code === null ||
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

        const visible = page.rows.filter((row) => seesMatch(row, page.sights));

        const since = visible.filter(
          ({ decision_id: id }) => id !== null && id > seenRevision,
        );

        decided += since.filter(
          (row) => row.decided_by_viewer === true && row.decision === choice,
        ).length;

        others += since.filter((row) => row.decided_by_viewer === false).length;

        const undecided = visible.filter(
          ({ group }) => group === "needs_decision",
        );

        const rows = undecided
          .filter((row) => choicesOf(row).includes(choice))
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

    async confirm(caller: ImportCaller, given: Json): Promise<JobResult> {
      const opened = await openImport(
        caller,
        "imports.run",
        confirmSchema,
        given,
      );

      if (opened.outcome === "refused") {
        return opened;
      }

      const { request, records, found } = opened;
      const { operationId, importId, planRevision } = request;

      if (!found.import.confirmed) {
        const code = await isCurrent(caller, opened, planRevision);

        if (code !== undefined) {
          return refuse(code);
        }
      }

      const confirmed = await records.confirm(
        operationId,
        importId,
        planRevision,
      );

      if (confirmed.outcome === "refused") {
        return confirmed;
      }

      const { actingPersonId: personId } = confirmed.import;

      return withJob(
        confirmed,
        personId === undefined
          ? undefined
          : { type: "import", id: importId, planRevision, personId },
      );
    },
  };
}
