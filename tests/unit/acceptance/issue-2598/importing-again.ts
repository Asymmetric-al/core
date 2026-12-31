import { randomUUID } from "node:crypto";

import type { ImportOwners } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import type {
  ReviewGroup,
  RowChoice,
} from "../../../../packages/api/src/admin/imports-migration/plan-groups";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { drain } from "../issue-2547/harness";
import type { World as WorkflowWorld } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  pressConfirm,
  readImport,
  saved,
  stage,
  target,
  toColumns,
  turnOn,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { csv, findKnownPeople, knownPeople } from "../issue-2568/known-people";
import { boundSources } from "../issue-2569/people";

export const ARCHIVED = "archived_by_import";

type Row = Readonly<Record<string, string>>;

export const ANA = { first_name: "Ana", donor: "D-1", phone: "555-0101" };
export const BEN = { first_name: "Ben", donor: "D-2", phone: "555-0102" };
export const CARA = { first_name: "Cara", donor: "D-3", phone: "555-0103" };
export const DORA = { first_name: "Dora", donor: "D-4", phone: "555-0104" };

export const FILE = [ANA, BEN, CARA];

export function importingAgain(
  world: World,
  s: Stage,
  bindings: ReturnType<typeof boundSources>,
) {
  const inAsym = knownPeople(s);
  findKnownPeople(s, inAsym, (name) => name === "Dora");

  const mapped = async (rows: readonly Row[]) => {
    const { file, columns } = csv(rows);

    return saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(await toColumns(s, file, 1)),
        columns,
        source: { name: "Sitestacker" },
      }),
    );
  };

  const plan = async (rows: readonly Row[]) =>
    await checkRows(s, target(await mapped(rows)));

  const importJob = (owners?: Partial<ImportOwners>) =>
    createPeopleImportJob({
      owners: { ...s.owners, ...owners },
      sources: bindings.sources,
      access: s.ports.access,
      registry: REGISTRY,
    });

  const run = async (
    importId: string,
    notWritten: readonly string[] = [],
    work: WorkflowWorld = world.work,
  ) => {
    const confirmed = await pressConfirm(s, importId, {
      notWritten: [...notWritten],
    });

    if (confirmed.outcome === "refused" || confirmed.job === undefined) {
      throw new Error("Confirm gave no job");
    }

    await sendJob(confirmed.job, s.planBox.dispatcher);
    await drain(work, importJob(), s.planBox);
  };

  const personIn = (importId: string, row: number) => {
    const id = s.people.get(`${world.A}/import/${importId}/row/${row}`);

    if (id === undefined) {
      throw new Error("The row added nobody");
    }

    return id;
  };

  const importedBefore = async (rows: readonly Row[] = FILE) => {
    const { id } = await plan(rows);
    await run(id);

    return rows.map((_, index) => personIn(id, index + 2));
  };

  const archivedBefore = async () => {
    const [ana = "", ben = "", cara = ""] = await importedBefore();
    s.crm.archive(ana, "import_reversal");
    s.crm.archive(ben, "import_reversal");

    return { ana, ben, cara };
  };

  const again = async (rows: readonly Row[] = FILE) => {
    const people = await archivedBefore();
    const record = await plan(rows);

    return { ...people, id: record.id, record };
  };

  const rowsIn = async (importId: string, group: ReviewGroup) => {
    const { plan: known } = await readImport(s, importId);

    const found = await s.queries.readRows(s.caller(), {
      importId,
      planRevision: known?.revision,
      group,
      afterRow: 0,
    });

    if (found.outcome === "refused") {
      throw new Error(found.code);
    }

    return found;
  };

  const decide = async (
    importId: string,
    choice: RowChoice,
    seenRevision?: number,
  ) => {
    const { plan: known, revision } = await readImport(s, importId);

    return await s.commands.decideReason(s.caller(), {
      operationId: randomUUID(),
      importId,
      planRevision: known?.revision,
      seenRevision: seenRevision ?? revision,
      reason: ARCHIVED,
      choice,
    });
  };

  const decideOne = async (
    importId: string,
    row: number,
    choice: RowChoice,
    recordId?: string,
  ) => {
    const { plan: known } = await readImport(s, importId);

    return await s.commands.decideRow(s.caller(), {
      operationId: randomUUID(),
      importId,
      planRevision: known?.revision,
      row,
      seenDecision: null,
      choice,
      recordId,
    });
  };

  const groupsOf = async (importId: string) =>
    (await readImport(s, importId)).plan?.groups;

  const stored = async (importId: string) =>
    (await world.outcomes(importId)).map(
      ({ row_number: row, outcome, reason_code: reason }) => [
        row,
        outcome,
        reason,
      ],
    );

  const restoredIn = async (importId: string) => {
    const { effects } = await world.captured(importId);

    return effects.flatMap(
      ({ row_number: row, part, kind, record_id: person }) =>
        kind === "person_unarchived" ? [[row, part, person]] : [],
    );
  };

  const isArchived = (id: string) => s.crm.archived.has(id);

  const portsFor = (id: string) =>
    s.crm.asked.flatMap(({ port, request }) =>
      ("record" in request ? request.record.id : request.personId) === id
        ? [port]
        : [],
    );

  return {
    inAsym,
    mapped,
    plan,
    importJob,
    run,
    personIn,
    importedBefore,
    again,
    rowsIn,
    decide,
    decideOne,
    groupsOf,
    stored,
    restoredIn,
    isArchived,
    portsFor,
  };
}

export type ImportingAgain = ReturnType<typeof importingAgain>;

export async function importsAgain(made: World) {
  const reads: unknown[] = [];

  const world: World = {
    ...made,
    work: {
      ...made.work,
      rpc: async (name, args) => {
        if (name.startsWith("read_import_review_r")) {
          reads.push([
            name.replace("read_import_review_", ""),
            args.p_group ?? args.p_reason_code ?? null,
            args.p_limit ?? null,
          ]);
        }

        return await made.work.rpc(name, args);
      },
    },
  };

  await turnOn(world);
  const bindings = boundSources();
  const s = stage(world, undefined, bindings);

  const readsFor = async <Answer extends object>(
    task: () => Promise<Answer>,
  ) => {
    const before = reads.length;
    await task();

    return reads.slice(before);
  };

  return { s, bindings, readsFor, file: importingAgain(world, s, bindings) };
}
