import type * as pg from "pg";
import { z } from "zod";

import {
  createImportedPerson,
  PERSON_FIELDS,
} from "../../../../packages/api/src/admin/crm/commands/create-person";
import type { ImportedPersonValue } from "../../../../packages/api/src/admin/crm/commands/create-person";
import type {
  ImportOwners,
  PersonValue,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { recordedTelemetry } from "../issue-2545/harness";
import { drain } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import { pressConfirm, stage } from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";
import { withoutTriggers } from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import {
  clientWithin,
  creationOf,
  ownerWithin,
} from "../issue-2569/live-people";
import { boundSources, SOURCE_FIELD } from "../issue-2569/people";
import { fieldFilled } from "../issue-2586/receipts";
import { DONORS, STAGED } from "./harness";

const field = z.enum(PERSON_FIELDS);

const given = ({
  field: key,
  value,
  country,
}: PersonValue): ImportedPersonValue =>
  country === undefined
    ? { field: field.parse(key), value }
    : { field: "phone", value, country };

const SOURCE_COLUMN = {
  key: SOURCE_FIELD,
  label: "Donor ID",
  cardinality: "single",
  kind: "source_id",
  required: false,
} as const;

const WITHOUT_SOURCE = `update ${STAGED} set content = jsonb_set(content, '{effects}', (
    select jsonb_agg(e.value order by e.place)
      from jsonb_array_elements(content -> 'effects') with ordinality as e (value, place)
     where e.value ->> 'field' <> $3))
  where import_id = $1 and row_number = $2`;

const withoutSource = <
  Person extends { readonly values: readonly PersonValue[] },
>(
  people: readonly Person[],
) =>
  people.map((person) => ({
    ...person,
    values: person.values.filter(({ field: key }) => key !== SOURCE_FIELD),
  }));

export function liveImport(
  db: pg.Client,
  world: RealWorld,
  {
    hasSource = false,
    beforeAdd,
  }: {
    readonly hasSource?: boolean;
    readonly beforeAdd?: (row: number) => Promise<void>;
  } = {},
) {
  const bound = boundSources();
  const people = ownerWithin(db, world);
  const client = clientWithin(db, world);

  const boundTo = async (
    source: Parameters<typeof bound.owners.bindingLookup.bySource>[0],
  ) => (await bound.owners.bindingLookup.bySource(source))[0]?.target.id;

  const owners: Partial<ImportOwners> = {
    ...people,
    peopleFields: async (viewer) => {
      const catalog = await people.peopleFields(viewer);

      return hasSource
        ? { ...catalog, fields: [...catalog.fields, SOURCE_COLUMN] }
        : catalog;
    },
    findPeople: async (question) =>
      await people.findPeople({
        ...question,
        people: withoutSource(question.people),
      }),
    validate: async (question) =>
      await people.validate({
        ...question,
        people: withoutSource(question.people),
      }),
    addPerson: async ({
      actingPerson,
      fence,
      origin,
      values,
      separateFrom,
      binding,
    }) => {
      await beforeAdd?.(origin.row);

      if (binding !== undefined && (await boundTo(binding)) !== undefined) {
        return { outcome: "refused", code: "changed_since_check" };
      }

      if (binding !== undefined) {
        await withoutTriggers(db, [STAGED], async () => {
          await db.query(WITHOUT_SOURCE, [
            origin.importId,
            origin.row,
            SOURCE_FIELD,
          ]);
        });
      }

      const answer = await createImportedPerson({
        client,
        fence,
        actingProfileId: actingPerson.personId,
        importId: origin.importId,
        row: origin.row,
        values: values
          .filter(({ field: key }) => key !== SOURCE_FIELD)
          .map(given),
        separateFrom,
      });

      if (answer.outcome === "refused") {
        return answer;
      }

      if (answer.outcome !== "added") {
        throw new Error(answer.outcome);
      }

      if (binding !== undefined) {
        await bound.owners.bindingCommand.record({
          ...binding,
          target: { kind: "person", id: answer.personId },
        });
      }

      return { ...answer, effects: [await creationOf(db, answer.personId)] };
    },
    fillInPerson: async ({ record, additions, binding }) => {
      const target = binding === undefined ? undefined : await boundTo(binding);

      const isTaken = target !== undefined && target !== record.id;
      const isNew = binding !== undefined && target === undefined;

      const fields = [];

      for (const addition of additions) {
        const { rowCount } =
          !isTaken && addition.field === "phone" && "value" in addition
            ? await db.query(
                `update ${DONORS} set phone = $2 where party_id = $1 and phone is null`,
                [record.id, addition.value.value],
              )
            : { rowCount: 0 };

        fields.push({
          field: addition.field,
          did: rowCount === 1 ? "added" : "changed_since_check",
        } as const);
      }

      if (isNew) {
        await bound.owners.bindingCommand.record({
          ...binding,
          target: { kind: "person", id: record.id },
        });
      }

      return {
        outcome: "answered",
        bindingSaved: isNew,
        fields,
        effects: fields.flatMap((filled) =>
          filled.did === "added" ? [fieldFilled(record.id, filled.field)] : [],
        ),
      };
    },
  };

  const s = stage(world, undefined, bound);
  Object.assign(s.owners, owners);
  s.answers.sight = (id) => ({ sight: "seen", label: id, now: [] });

  return { s, bound };
}

export type LiveImport = ReturnType<typeof liveImport>;

export async function confirmLive({ s, bound }: LiveImport, importId: string) {
  const confirmed = await pressConfirm(s, importId);

  if (confirmed.outcome === "refused" || confirmed.job === undefined) {
    throw new Error("The import did not start");
  }

  const { job: ledger } = confirmed;
  const telemetry = recordedTelemetry();

  return {
    telemetry,
    job: createPeopleImportJob({
      owners: s.owners,
      sources: bound.sources,
      access: s.ports.access,
      registry: REGISTRY,
      telemetry: telemetry.ports,
    }),
    start: async () => await sendJob(ledger, s.planBox.dispatcher),
  };
}

export async function runImport(
  world: RealWorld,
  live: LiveImport,
  importId: string,
) {
  const { job, start } = await confirmLive(live, importId);
  await start();
  await drain(world.work, job, live.s.planBox);
}

export const mayDecide = async (
  s: Stage,
  importId: string,
  wanted: { readonly row: number; readonly choice: string } & Record<
    string,
    string | number
  >,
) =>
  (
    await s.commands.decideRow(s.caller(), {
      operationId: crypto.randomUUID(),
      importId,
      planRevision: 1,
      seenDecision: null,
      ...wanted,
    })
  ).outcome !== "refused";
