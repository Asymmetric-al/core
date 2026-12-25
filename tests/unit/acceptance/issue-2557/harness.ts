import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";

import { PART_BYTES } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { createImportCommands } from "../../../../packages/api/src/admin/imports-migration/import-commands";
import type {
  ImportCommandPorts,
  ReviewCaller,
} from "../../../../packages/api/src/admin/imports-migration/import-commands";
import type { UploadResult } from "../../../../packages/api/src/admin/imports-migration/import-file-commands";
import { createImportFileJob } from "../../../../packages/api/src/admin/imports-migration/import-file-job";
import type { JobResult } from "../../../../packages/api/src/admin/imports-migration/import-job-request";
import type {
  ImportedPerson,
  ImportOwners,
  MatchAnswer,
  PersonAnswer,
  PersonToMatch,
  PersonToValidate,
  PeopleField,
  RecordSight,
  RestrictedMatch,
  ValidationAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { createImportQueries } from "../../../../packages/api/src/admin/imports-migration/import-queries";
import { createImportPlanJob } from "../../../../packages/api/src/admin/imports-migration/import-plan-job";
import { createImportRecords } from "../../../../packages/api/src/admin/imports-migration/import-records";
import type { Saved } from "../../../../packages/api/src/admin/imports-migration/import-records";
import type { DataToolsKey } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import type { Refused } from "../../../../packages/api/src/admin/imports-migration/source-binding-ports";
import {
  identifier,
  sendJob,
} from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { openImportReview } from "../../../../packages/api/src/identity/tenant-guard";
import {
  clientOf as serviceClient,
  drain,
  outbox,
} from "../issue-2547/harness";
import type { World as WorkflowWorld } from "../issue-2547/harness";
import { dataToolsModule } from "../issue-2548/data-tools-module";
import { clientOf, REGISTRY, switchOn } from "../issue-2552/harness";
import type { World as SwitchWorld } from "../issue-2552/harness";
import { memoryCustody, partsOf } from "../issue-2558/memory-custody";

const NOW = new Date("2027-05-01T09:00:00.000Z");

export const FILE = [
  "Export of 1 May",
  "First name,Last Name,Email,Shoe size,",
  "Ana,Reyes,ana@example.org,38,",
  "Ben,Okoro,,41,",
  "",
  'Cy,"Lindqvist, Jr",cy@example.org,,',
].join("\n");

export const PEOPLE_FIELDS: readonly PeopleField[] = [
  {
    key: "first_name",
    label: "First name",
    cardinality: "single",
    kind: "text",
    required: true,
  },
  {
    key: "last_name",
    label: "Last name",
    cardinality: "single",
    kind: "text",
    required: true,
  },
  {
    key: "email",
    label: "Email",
    cardinality: "multiple",
    kind: "email",
    required: false,
  },
];

export interface StoredOutcome {
  readonly row_number: number;
  readonly outcome: "added" | "not_added";
  readonly reason_code: string | null;
  readonly added_record_id: string | null;
}

export interface StoredHold {
  readonly plan_revision: number;
  readonly row_number: number;
  readonly record_id: string;
  readonly record_revision: string;
  readonly state: string;
  readonly prepared_by: string;
}

export interface World extends SwitchWorld {
  readonly work: WorkflowWorld;
  readonly outcomes: (importId: string) => Promise<readonly StoredOutcome[]>;
  readonly personOf: (tenantId: string) => string;
  readonly assignmentOf: (tenantId: string) => ReviewCaller["assignment"];
  readonly addColleague: (
    tenantId: string,
  ) => Promise<ReviewCaller["assignment"]>;
  readonly replaceStaff: (tenantId: string) => Promise<void>;
  readonly endAssignment: (tenantId: string) => Promise<void>;
  readonly heldRows: (importId: string) => Promise<readonly StoredHold[]>;
  readonly recorded: () => Promise<Json>;
  readonly startFirstImporter: (tenantId: string) => Promise<void>;
}

export async function* bodyOf(content: string | Uint8Array) {
  const bytes =
    content instanceof Uint8Array ? content : new TextEncoder().encode(content);

  for (let start = 0; start < bytes.length; start += 7) {
    yield await Promise.resolve(bytes.slice(start, start + 7));
  }
}

interface OwnerAnswers {
  next?: ((person: ImportedPerson) => PersonAnswer | undefined) | undefined;
  match?: ((person: PersonToMatch) => MatchAnswer) | undefined;
  validate?: ((person: PersonToValidate) => ValidationAnswer) | undefined;
  sight?: ((recordId: string, viewer: string) => RecordSight) | undefined;
  staff?: ((recordId: string) => boolean) | undefined;
  deceased?: ((recordId: string) => boolean) | undefined;
  audit?: ((matches: readonly RestrictedMatch[]) => void) | undefined;
}

export function ownerDoubles() {
  const { custody, calls, files, say } = memoryCustody();
  let fields = PEOPLE_FIELDS;
  let policyRevision = "policy-1";
  let catalogRevision = "catalog-1";
  const asked: ImportedPerson[] = [];
  const people = new Map<string, string>();
  const matched: PersonToMatch[] = [];
  const validated: PersonToValidate[] = [];
  const reported: RestrictedMatch[] = [];
  const counted = new Map<string, RestrictedMatch>();

  const answers: OwnerAnswers = {};

  const owners: ImportOwners = {
    custody,
    peopleFields: async () =>
      await Promise.resolve({
        catalogRevision,
        policyRevision,
        fields,
      }),
    match: async ({ people: wanted }) => {
      matched.push(...wanted);
      await Promise.resolve();

      return wanted.map(
        (person) => answers.match?.(person) ?? { match: "none" },
      );
    },
    validate: async ({ people: wanted }) => {
      validated.push(...wanted);
      await Promise.resolve();

      return wanted.map(
        (person) =>
          answers.validate?.(person) ?? { outcome: "accepted", changes: [] },
      );
    },
    sightOf: async ({ personId }, recordIds) => {
      await Promise.resolve();

      return recordIds.map(
        (id) => answers.sight?.(id, personId) ?? { sight: "hidden" },
      );
    },
    staffAmong: async ({ recordIds }) => {
      await Promise.resolve();

      return recordIds.map((id) => answers.staff?.(id) ?? false);
    },
    deceasedAmong: async ({ recordIds }) => {
      await Promise.resolve();

      return recordIds.map((id) => answers.deceased?.(id) ?? false);
    },
    auditRestrictedMatches: async (matches) => {
      await Promise.resolve();
      answers.audit?.(matches);
      reported.push(...matches);

      return matches.map((match) => {
        const isKnown = counted.has(match.identity);

        if (!isKnown) {
          counted.set(match.identity, match);
        }

        return isKnown ? "already_counted" : "counted";
      });
    },
    addPerson: async (person) => {
      asked.push(person);
      await Promise.resolve();

      const given = answers.next?.(person);

      if (given !== undefined) {
        return given;
      }

      const known = `${person.actingPerson.tenantId}/${person.identity}`;
      const personId = people.get(known) ?? randomUUID();
      people.set(known, personId);

      return { outcome: "added", personId };
    },
  };

  return {
    owners,
    calls,
    asked,
    matched,
    validated,
    reported,
    counted,
    people,
    answers,
    files,
    say,
    offer(next: readonly PeopleField[]) {
      fields = next;
    },
    changeCatalog() {
      catalogRevision = "catalog-2";
    },
    changePolicy() {
      policyRevision = "policy-2";
    },
  };
}

const EVERY_KEY: readonly DataToolsKey[] = [
  "imports.view",
  "imports.prepare",
  "imports.run",
];

export function stage(world: World, held: readonly DataToolsKey[] = EVERY_KEY) {
  const module12 = dataToolsModule({ ownerGroups: {}, now: NOW });
  const doubles = ownerDoubles();
  const { A } = world;

  const subjectOf = (tenantId: string) => ({
    tenantId: identifier(tenantId),
    personId: identifier(world.personOf(tenantId)),
  });

  const ports: ImportCommandPorts = {
    owners: doubles.owners,
    access: module12.ports,
    registry: REGISTRY,
    openReview: (person) => openImportReview(person, serviceClient(world.work)),
  };

  const caller = (tenantId = A): ReviewCaller => ({
    subject: subjectOf(tenantId),
    assignment: world.assignmentOf(tenantId),
    client: clientOf(world.backend, { staffOf: tenantId }),
  });

  const grantAll = () =>
    [A, world.B].flatMap((tenantId) =>
      held.map((key) => ({
        key,
        grant: module12.grant(world.personOf(tenantId), key, { tenantId }),
      })),
    );

  const grants = grantAll();

  const handToColleague = async () => {
    await world.replaceStaff(A);
    grants.push(...grantAll());
  };

  const take = (taken: DataToolsKey) => {
    for (const { key, grant } of grants) {
      if (key === taken) {
        grant.revoke();
      }
    }
  };

  const commands = createImportCommands(ports);
  const box = outbox();

  const fileJob = createImportFileJob({
    owners: doubles.owners,
    access: module12.ports,
    registry: REGISTRY,
  });

  const planJob = createImportPlanJob({
    owners: doubles.owners,
    access: module12.ports,
    registry: REGISTRY,
  });

  return {
    world,
    ...doubles,
    ports,
    planBox: box,
    fileJob,
    planJob,
    commands,
    queries: createImportQueries(ports),
    caller,
    take,
    handToColleague,
  };
}

export type Stage = ReturnType<typeof stage>;

export function saved(result: Saved | Refused): Saved["import"] {
  if (result.outcome === "refused") {
    throw new Error(result.code);
  }

  return result.import;
}

export async function readImport(
  { caller }: Pick<Stage, "caller">,
  importId: string,
  tenantId?: string,
): Promise<Saved["import"]> {
  const { client, subject } = caller(tenantId);

  const found = await createImportRecords(client, subject.tenantId).read(
    importId,
  );

  if (found.outcome === "refused") {
    throw new Error(found.code);
  }

  return found.import;
}

export async function startCheck(
  { commands, caller, planBox }: Stage,
  request: Json,
) {
  const requested = await commands.buildPlan(caller(), request);
  const record = saved(requested);

  if (!("job" in requested) || requested.job === undefined) {
    throw new Error("The request gave no job");
  }

  await sendJob(requested.job, planBox.dispatcher);

  return record;
}

export async function checkRows(world: Stage, request: Json) {
  const { id } = await startCheck(world, request);
  await drain(world.world.work, world.planJob, world.planBox);

  return await readImport(world, id);
}

export const target = (record: Saved["import"]) => ({
  operationId: randomUUID(),
  importId: record.id,
  expectedRevision: record.revision,
});

export const start = async ({ commands, caller }: Stage) =>
  saved(
    await commands.start(caller(), {
      operationId: randomUUID(),
      kind: "people_import",
    }),
  );

export const sendFile = async (
  { commands, caller }: Pick<Stage, "commands" | "caller">,
  request: ReturnType<typeof target> & { readonly fileName?: string },
  content: string | Uint8Array,
): Promise<UploadResult> => {
  const bytes =
    content instanceof Uint8Array ? content : new TextEncoder().encode(content);

  let sent = await commands.startUpload(caller(), {
    fileName: "people of may.csv",
    fileType: "csv",
    ...request,
    sizeBytes: bytes.length,
  });

  while (sent.outcome !== "refused" && !sent.upload.finished) {
    const { id: uploadId, receivedBytes: from } = sent.upload;

    sent = await commands.sendPart(
      caller(),
      { importId: request.importId, uploadId, from },
      partsOf(bytes.slice(from, from + PART_BYTES)),
    );
  }

  return sent;
};

export async function readSentFile(
  { world, fileJob, planBox }: Stage,
  sent: UploadResult | JobResult,
) {
  if (sent.outcome !== "refused" && sent.job !== undefined) {
    const others = planBox.events.splice(0);
    await sendJob(sent.job, planBox.dispatcher);
    const read = await drain(world.work, fileJob, planBox);
    planBox.events.push(...others);

    return read;
  }

  return [];
}

export const upload = async (
  world: Stage,
  record: Saved["import"],
  content: string | Uint8Array = FILE,
): Promise<UploadResult> => {
  const sent = await sendFile(world, target(record), content);
  await readSentFile(world, sent);

  return sent;
};

export const readWith = async (
  world: Stage,
  record: Saved["import"],
  separator?: string,
): Promise<JobResult> => {
  const asked = await world.commands.readAgain(world.caller(), {
    ...target(record),
    uploadId: record.file?.id ?? "",
    ...(separator !== undefined && { separator }),
  });

  await readSentFile(world, asked);

  return asked;
};

export const confirmHeader = async (
  { commands, caller }: Stage,
  record: Saved["import"],
  headerRow = 2,
) =>
  await commands.confirmHeader(caller(), {
    ...target(record),
    headerRow,
    separator: ",",
  });

export const MATCHES = [
  { column: 1, field: "first_name" },
  { column: 2, field: "last_name" },
  { column: 3, field: "email" },
  { column: 4, field: null },
];

export async function toColumns(
  world: Stage,
  content: string = FILE,
  headerRow = 2,
) {
  const uploaded = saved(await upload(world, await start(world), content));

  return saved(await confirmHeader(world, uploaded, headerRow));
}

export async function toReview(
  world: Stage,
  content: string = FILE,
  headerRow = 2,
  columns: Json[] = MATCHES,
) {
  const mapped = await toColumns(world, content, headerRow);

  const confirmed = saved(
    await world.commands.confirmColumns(world.caller(), {
      ...target(mapped),
      columns,
    }),
  );

  return await checkRows(world, target(confirmed));
}

export const turnOn = async (world: World, tenantId = world.A) => {
  await switchOn(world, tenantId, "people_import");
};
