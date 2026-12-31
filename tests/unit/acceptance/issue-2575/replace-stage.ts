import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";

import type { DataToolsKey } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import { createImportRecords } from "../../../../packages/api/src/admin/imports-migration/import-records";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { deliver, drain, drainOwn } from "../issue-2547/harness";
import type { World as Workflow } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  pressConfirm,
  readImport,
  saved,
  stage,
  storedMapping,
  target,
  toColumns,
  turnOn,
} from "../issue-2557/harness";
import type { World } from "../issue-2557/harness";
import {
  csv,
  FIELDS,
  idOf,
  knownPeople,
  SINGLE_FIELDS,
} from "../issue-2568/known-people";
import { boundSources } from "../issue-2569/people";

export type Row = Readonly<Record<string, string>>;

export const REPLACE = "imports.replace_values";

export const WITHOUT_REPLACE: readonly DataToolsKey[] = [
  "imports.view",
  "imports.prepare",
  "imports.run",
];

const WITH_REPLACE: readonly DataToolsKey[] = [...WITHOUT_REPLACE, REPLACE];

const COLUMNS = [...FIELDS, ...SINGLE_FIELDS];

export const labelOf = (key: string) =>
  COLUMNS.find((field) => field.key === key)?.label ?? "";

export const fileOf = (rows: readonly Row[]) => csv(rows, COLUMNS).file;

export const columnsOf = (
  rows: readonly Row[],
  fields: Readonly<Record<string, string>>,
) =>
  csv(rows, COLUMNS).columns.map(({ column, field }) => {
    const key = fields[field] ?? field;

    return { ...csv([{ [key]: "" }], COLUMNS).columns[0], column };
  });

export interface StageOptions {
  readonly held?: readonly DataToolsKey[];
  readonly bound?: boolean;
  readonly transactional?: boolean;
}

export async function replaceStage<Given extends World>(
  world: Given,
  { held = WITH_REPLACE, bound = false, transactional }: StageOptions = {},
) {
  await turnOn(world);
  const bindings = bound ? boundSources() : undefined;
  const s = stage(world, held, bindings, undefined, { transactional });
  const people = knownPeople(s, SINGLE_FIELDS);

  const plan = async (rows: readonly Row[], more: JsonObject = {}) => {
    const { file, columns } = csv(rows, COLUMNS);

    return await checkRows(
      s,
      target(
        saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(await toColumns(s, file, 1)),
            columns,
            ...more,
          }),
        ),
      ),
    );
  };

  const records = () => {
    const { client, subject } = s.caller();

    return createImportRecords(client, subject.tenantId);
  };

  const columnOf = async (importId: string, key: string) => {
    const { mapping } = await storedMapping(world, s, importId);

    return mapping.columns.find(({ field }) => field === key)?.column ?? 0;
  };

  const press = async (
    importId: string,
    key: string,
    mode: string,
    changes: JsonObject = {},
    caller = s.caller(),
  ) => {
    const { plan: checked, revision } = await readImport(s, importId);

    return await s.commands.chooseMode(caller, {
      operationId: randomUUID(),
      importId,
      expectedRevision: revision,
      planRevision: checked?.revision ?? 1,
      column: await columnOf(importId, key),
      mode,
      ...changes,
    });
  };

  const choose = async (importId: string, key: string, mode = "replace") =>
    saved(await press(importId, key, mode));

  const checkAgain = async (importId: string) =>
    await checkRows(s, target(await readImport(s, importId)));

  const storeField = async (importId: string, column: number, key: string) => {
    const { record, mapping } = await storedMapping(world, s, importId);

    saved(
      await records().recordColumns(target(record), {
        ...mapping,
        columns: mapping.columns.map((each) =>
          each.column === column ? { ...each, field: key } : each,
        ),
      }),
    );

    return await checkAgain(importId);
  };

  const replacing = async (importId: string, ...keys: readonly string[]) => {
    for (const key of keys) {
      await choose(importId, key);
    }

    return await checkAgain(importId);
  };

  const settleValues = async (
    importId: string,
    key: string,
    options: Readonly<Record<string, string | null>>,
  ) => {
    const column = await columnOf(importId, key);

    const found = await s.queries.readValues(s.caller(), { importId, column });

    if (found.outcome === "refused") {
      throw new Error(found.code);
    }

    for (const { row, source } of found.values) {
      saved(
        await s.commands.chooseValue(s.caller(), {
          ...target(await readImport(s, importId)),
          column,
          row,
          optionId: options[source] ?? null,
        }),
      );
    }

    return await checkAgain(importId);
  };

  const decide = async (
    importId: string,
    row: number,
    choice: string,
    seenDecision: number | null = null,
  ) => {
    const { plan: checked } = await readImport(s, importId);

    const { revision } = saved(
      await s.commands.decideRow(s.caller(), {
        operationId: randomUUID(),
        importId,
        planRevision: checked?.revision ?? 1,
        row,
        seenDecision,
        choice,
      }),
    );

    return revision;
  };

  const start = async (
    importId: string,
    notWritten: readonly string[] = [],
  ) => {
    const confirmed = await pressConfirm(s, importId, {
      notWritten: [...notWritten],
    });

    if (confirmed.outcome === "refused" || confirmed.job === undefined) {
      throw new Error(
        confirmed.outcome === "refused" ? confirmed.code : "No job",
      );
    }

    await sendJob(confirmed.job, s.planBox.dispatcher);

    return confirmed;
  };

  const jobOf = (owners = s.owners) =>
    createPeopleImportJob({
      owners,
      ...(bindings !== undefined && { sources: bindings.sources }),
      access: s.ports.access,
      registry: REGISTRY,
    });

  const oneRowJob = {
    ...jobOf(),
    limits: async () =>
      await Promise.resolve({ chunkSize: 1, leaseSeconds: 60 }),
  };

  const settled = async <Answer>(delivering: Promise<Answer>) => {
    try {
      return await delivering;
    } finally {
      await s.settle();
    }
  };

  const work = async (source: Workflow = s.world.work, owners = s.owners) =>
    await settled(drain(source, jobOf(owners), s.planBox));

  const writeOneRow = async () => {
    const event = s.planBox.events.shift();

    if (event === undefined) {
      throw new Error("No event was sent");
    }

    return await settled(deliver(s.world.work, oneRowJob, s.planBox, event, 0));
  };

  const goOn = async (importId: string) => {
    const resumed = await s.commands.resume(
      s.caller(),
      target(await readImport(s, importId)),
    );

    if (resumed.outcome === "refused" || resumed.job === undefined) {
      throw new Error(resumed.outcome === "refused" ? resumed.code : "No job");
    }

    await sendJob(resumed.job, s.planBox.dispatcher);
  };

  const view = async (importId: string, caller = s.caller()) => {
    const found = await s.queries.readImport(caller, importId);

    if (found.outcome === "refused") {
      throw new Error(found.code);
    }

    return found;
  };

  return {
    world,
    s,
    people,
    bindings,
    plan,
    records,
    columnOf,
    storeField,
    press,
    choose,
    checkAgain,
    replacing,
    settleValues,
    decide,
    start,
    work,
    writeOneRow,
    writeRowByRow: async (source: Workflow = s.world.work) =>
      await settled(drainOwn(source, oneRowJob, s.planBox)),
    goOn,
    giveReplace: () =>
      s.permissions.grant(world.personOf(world.A), REPLACE, {
        tenantId: world.A,
      }),
    run: async (importId: string, notWritten: readonly string[] = []) => {
      await start(importId, notWritten);

      return await work();
    },
    view,
    shown: async (importId: string, key: string, caller = s.caller()) =>
      (await view(importId, caller)).columnModes.find(
        ({ label }) => label === labelOf(key),
      ),
    groupsOf: async (importId: string) =>
      Object.fromEntries(
        (await view(importId)).groups.flatMap(({ group, rows }) =>
          rows > 0 ? [[group, rows]] : [],
        ),
      ),
    rowsIn: async (importId: string, group: string) => {
      const { plan: checked } = await readImport(s, importId);

      const found = await s.queries.readRows(s.caller(), {
        importId,
        planRevision: checked?.revision ?? 1,
        group,
      });

      if (found.outcome === "refused") {
        throw new Error(found.code);
      }

      return found.rows;
    },
    valueOf: (name: string, key: string) =>
      s.crm.personOf(idOf(name)).fields.get(key)?.value,
    detailsOf: (name: string) =>
      s.crm
        .personOf(idOf(name))
        .details.map(({ field, values }) => [field, ...values]),
  };
}

export type ReplaceStage = Awaited<ReturnType<typeof replaceStage>>;
