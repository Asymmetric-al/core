import { z } from "zod";

import type { AccessSubject } from "./data-tools-access";
import { protectedAmong } from "./hold-rule";
import type { HoldOwners } from "./hold-rule";
import type {
  ImportOwners,
  MatchAnswer,
  PersonFound,
  PersonToMatch,
  PlanQuestion,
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

export type MatchOwners = Pick<ImportOwners, "findPeople" | "revisionsOf"> &
  HoldOwners;

const recordSchema = z.object({
  id: z.guid(),
  revision: z.string().min(1),
});

const foundSchema = z.array(
  z.discriminatedUnion("found", [
    z.object({ found: z.literal("nobody") }),
    z.object({
      found: z.literal("one_person"),
      firstName: z.enum(["agrees", "differs"]),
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

const pick = (
  records: readonly RecordVersion[],
  guarded: ReadonlySet<string>,
): RecordVersion | undefined =>
  records.find(({ id }) => guarded.has(id)) ?? records[0];

function byOwnerRule(
  found: PersonFound,
  guarded: ReadonlySet<string>,
): MatchAnswer {
  if (found.found === "nobody") {
    return { match: "none" };
  }

  if (found.found !== "one_person") {
    return {
      match: "uncertain",
      reason: REASON_OF[found.found],
      record: pick(found.records, guarded),
    };
  }

  return found.firstName === "agrees"
    ? { match: "matched", by: "owner_rule", record: found.record }
    : {
        match: "uncertain",
        reason: "first_name_differs",
        record: found.record,
      };
}

type Bound = Extract<LookupResult, { outcome: "bound" }>;

const peopleIn = ({ targets }: Bound): readonly string[] => [
  ...new Set(
    targets.flatMap(({ target }) =>
      target.kind === "person" ? [target.id] : [],
    ),
  ),
];

async function versionsOf(
  owners: MatchOwners,
  { tenantId }: AccessSubject,
  recordIds: readonly string[],
): Promise<ReadonlyMap<string, RecordVersion>> {
  if (recordIds.length === 0) {
    return new Map();
  }

  const revisions = revisionsSchema.parse(
    await owners.revisionsOf({ tenantId, recordIds }),
  );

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

    if (known.length > 0) {
      if (source === undefined) {
        return { stopped: "source_not_named" };
      }

      const { lookUp } = openSource(sources, source);

      const viewer = {
        tenantId: actingPerson.tenantId,
        actorId: actingPerson.personId,
      };

      const found = await Promise.all(
        known.map(async ({ row, sourceId = "" }) => ({
          row,
          result: await lookUp(viewer, sourceId),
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
      }
    }

    const versions = await versionsOf(owners, actingPerson, [
      ...new Set([...bound.values()].flat()),
    ]);

    const others = people.filter(
      ({ row }) => !answers.has(row) && !bound.has(row),
    );

    const found =
      others.length === 0
        ? []
        : foundSchema.parse(
            await owners.findPeople({
              actingPerson,
              importId,
              people: others.map(({ row, values }) => ({ row, values })),
            }),
          );

    if (found.length !== others.length) {
      throw new Error("unexpected_failure");
    }

    const candidates = [
      ...[...bound.values()].filter((ids) => ids.length > 1).flat(),
      ...found.flatMap((person) =>
        "records" in person ? person.records.map(({ id }) => id) : [],
      ),
    ];

    const guarded = await protectedAmong(owners, actingPerson, [
      ...new Set(candidates),
    ]);

    for (const [row, ids] of bound) {
      const kept = ids.flatMap((id) => versions.get(id) ?? []);
      const record = pick(kept, guarded);

      answers.set(
        row,
        ids.length === 1 && record !== undefined
          ? { match: "matched", by: "source_id", record }
          : { match: "uncertain", reason: "uncertain_match", record },
      );
    }

    for (const [index, { row }] of others.entries()) {
      const person = found[index];

      if (person !== undefined) {
        answers.set(row, byOwnerRule(person, guarded));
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
