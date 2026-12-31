import { z } from "zod";

import { protectionAmong } from "./hold-rule";
import type { HoldOwners } from "./hold-rule";
import { FIRST_NAMES } from "./import-owners";
import type {
  FoundRecord,
  ImportOwners,
  MatchAnswer,
  MatchReason,
  PersonFound,
  PersonToFind,
  PersonToMatch,
  PlanQuestion,
  RecordQuestion,
  RecordVersion,
} from "./import-owners";
import { openSource } from "./import-sources";
import type { ImportSources } from "./import-sources";
import type { OutcomeCode } from "./outcome-codes";
import type { LookupResult } from "./source-bindings";
import type { KnownSource } from "./source-namespaces";

export interface MatchQuestion extends PlanQuestion<PersonToMatch> {
  readonly source: KnownSource | undefined;
}

export type ImportMatch = (
  question: MatchQuestion,
) => Promise<readonly MatchAnswer[] | { readonly stopped: OutcomeCode }>;

export type MatchOwners = Pick<
  ImportOwners,
  "findPeople" | "restorableAmong" | "revisionsOf"
> &
  HoldOwners;

const recordSchema = z.object({
  id: z.guid(),
  revision: z.string().min(1),
  firstName: z.enum(FIRST_NAMES),
});

const foundSchema = z.array(
  z.discriminatedUnion("found", [
    z.object({ found: z.literal("nobody") }),
    z.object({
      found: z.literal("one_person"),
      record: recordSchema,
    }),
    z.object({
      found: z.literal("several_people"),
      records: z.array(recordSchema).min(1),
    }),
    z.object({
      found: z.literal("shared_mailbox"),
      records: z.array(recordSchema),
    }),
  ]),
);

const revisionsSchema = z.array(z.string().min(1).nullable());

const REASON_OF = {
  several_people: "uncertain_match",
  shared_mailbox: "shared_mailbox",
} as const;

const versionOf = ({ id, revision }: RecordVersion): RecordVersion => ({
  id,
  revision,
});

type Protection = Awaited<ReturnType<typeof protectionAmong>>;

const pick = (
  records: readonly RecordVersion[],
  guarded: Protection,
): RecordVersion | undefined =>
  records.find(({ id }) => !guarded.isSeen(id)) ??
  records.find(({ id }) => guarded.isProtected(id)) ??
  records[0];

const agreeingFirst = (records: readonly FoundRecord[]) => [
  ...records.filter(({ firstName }) => firstName === "agrees"),
  ...records.filter(({ firstName }) => firstName === "differs"),
];

function uncertain(
  reason: MatchReason,
  records: readonly RecordVersion[],
  guarded: Protection,
) {
  const record = pick(records, guarded);

  return {
    match: "uncertain",
    reason,
    record: record && versionOf(record),
    fitted: records.map(versionOf),
  } as const;
}

function byOwnerRule(
  found: PersonFound,
  guarded: Protection,
  boundPeople: ReadonlySet<string>,
): MatchAnswer {
  if (found.found === "nobody") {
    return { match: "none" };
  }

  if (found.found !== "one_person") {
    return uncertain(
      REASON_OF[found.found],
      agreeingFirst(found.records),
      guarded,
    );
  }

  const { record } = found;

  if (record.firstName === "differs") {
    return uncertain("first_name_differs", [record], guarded);
  }

  return boundPeople.has(record.id)
    ? uncertain("uncertain_match", [record], guarded)
    : { match: "matched", by: "owner_rule", record: versionOf(record) };
}

type Bound = Extract<LookupResult, { outcome: "bound" }>;

const peopleIn = ({ targets }: Bound): readonly string[] => [
  ...new Set(
    targets.flatMap(({ target }) =>
      target.kind === "person" ? [target.id] : [],
    ),
  ),
];

export async function importRevisions(
  owners: Pick<MatchOwners, "revisionsOf">,
  question: RecordQuestion,
) {
  const revisions = revisionsSchema.parse(await owners.revisionsOf(question));

  if (revisions.length !== question.recordIds.length) {
    throw new Error("unexpected_failure");
  }

  return revisions;
}

export async function findImportPeople(
  owners: Pick<MatchOwners, "findPeople">,
  question: PlanQuestion<PersonToFind>,
) {
  if (question.people.length === 0) {
    return [];
  }

  const found = foundSchema.parse(await owners.findPeople(question));

  if (found.length !== question.people.length) {
    throw new Error("unexpected_failure");
  }

  return found;
}

type Versions = ReadonlyMap<string, RecordVersion>;

async function answeredVersions(
  recordIds: readonly string[],
  ask: (ids: readonly string[]) => Promise<readonly (string | null)[]>,
): Promise<Versions> {
  if (recordIds.length === 0) {
    return new Map();
  }

  const revisions = revisionsSchema.parse(await ask(recordIds));

  if (revisions.length !== recordIds.length) {
    throw new Error("unexpected_failure");
  }

  return new Map(
    recordIds.flatMap((id, index) => {
      const revision = revisions[index] ?? null;

      return revision === null ? [] : [[id, { id, revision }] as const];
    }),
  );
}

const onlyPerson = (ids: readonly string[]) =>
  ids.length === 1 ? ids[0] : undefined;

function boundTo(
  ids: readonly string[],
  versions: Versions,
  restorable: Versions,
  guarded: Protection,
): MatchAnswer {
  const only = onlyPerson(ids) ?? "";
  const record = versions.get(only);

  if (record !== undefined) {
    return { match: "matched", by: "source_id", record };
  }

  const archived = restorable.get(only);

  return archived === undefined
    ? {
        ...uncertain(
          "uncertain_match",
          ids.flatMap((id) => versions.get(id) ?? []),
          guarded,
        ),
        by: "source_id",
      }
    : { match: "archived", record: archived };
}

export function createImportMatcher({
  owners,
  sources,
}: {
  readonly owners: MatchOwners;
  readonly sources: ImportSources;
}): ImportMatch {
  return async ({ actingPerson, importId, people, source }) => {
    const answers = new Map<number, MatchAnswer>();
    const bound = new Map<number, readonly string[]>();
    const known = people.filter(({ sourceId }) => sourceId !== undefined);
    const unbound = new Set<number>();
    const opened = source && openSource(sources, source);

    const viewer = {
      tenantId: actingPerson.tenantId,
      actorId: actingPerson.personId,
    };

    if (known.length > 0) {
      if (opened === undefined) {
        return { stopped: "source_not_named" };
      }

      const found = await Promise.all(
        known.map(async ({ row, sourceId = "" }) => ({
          row,
          result: await opened.lookUp(viewer, sourceId),
        })),
      );

      for (const { row, result } of found) {
        if (result.outcome === "refused") {
          return { stopped: result.code };
        }

        if (result.outcome === "erased") {
          answers.set(row, { match: "left_out" });
        }

        if (result.outcome === "bound") {
          bound.set(row, peopleIn(result));
        }

        if (result.outcome === "unbound") {
          unbound.add(row);
        }
      }
    }

    const { tenantId } = actingPerson;

    const versions = await answeredVersions(
      [...new Set([...bound.values()].flat())],
      async (recordIds) => await owners.revisionsOf({ tenantId, recordIds }),
    );

    const restorable = await answeredVersions(
      [
        ...new Set(
          [...bound.values()].flatMap((ids) => {
            const id = onlyPerson(ids);

            return id === undefined || versions.has(id) ? [] : [id];
          }),
        ),
      ],
      async (archived) =>
        await owners.restorableAmong({
          actingPerson,
          importId,
          people: archived,
        }),
    );

    const others = people.filter(
      ({ row }) => !answers.has(row) && !bound.has(row),
    );

    const found = await findImportPeople(owners, {
      actingPerson,
      importId,
      people: others.map(({ row, values }) => ({ row, values })),
    });

    const withOwnId = others.flatMap(({ row }, index) => {
      const person = found[index];

      return unbound.has(row) &&
        person?.found === "one_person" &&
        person.record.firstName === "agrees"
        ? [{ row, id: person.record.id }]
        : [];
    });

    const elsewhere =
      opened === undefined || withOwnId.length === 0
        ? undefined
        : await opened.boundPeople(viewer, [
            ...new Set(withOwnId.map(({ id }) => id)),
          ]);

    if (elsewhere?.outcome === "refused") {
      return { stopped: elsewhere.code };
    }

    const candidates = [
      ...[...bound.values()].filter((ids) => ids.length > 1).flat(),
      ...found.flatMap((person) =>
        "records" in person ? person.records.map(({ id }) => id) : [],
      ),
    ];

    const guarded = await protectionAmong(owners, actingPerson, [
      ...new Set(candidates),
    ]);

    for (const [row, ids] of bound) {
      answers.set(row, boundTo(ids, versions, restorable, guarded));
    }

    for (const [index, { row }] of others.entries()) {
      const person = found[index];

      if (person !== undefined) {
        answers.set(
          row,
          byOwnerRule(
            person,
            guarded,
            unbound.has(row) && elsewhere !== undefined
              ? elsewhere.personIds
              : new Set(),
          ),
        );
      }
    }

    return people.map(({ row }) => {
      const answer = answers.get(row);

      if (answer === undefined) {
        throw new Error("unexpected_failure");
      }

      return answer;
    });
  };
}
