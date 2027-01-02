import { z } from "zod";

import { detailOf } from "./column-use";
import type { ColumnUse } from "./column-use";
import type { AccessSubject } from "./data-tools-access";
import { lockedAmong } from "./field-rights";
import type { FieldRights } from "./field-rights";
import { effectsFit, effectsSchema } from "./import-effects";
import type { Written } from "./import-effects";
import type { ImportChunkRows } from "./import-job-records";
import { FIELD_RESULTS, PERSON_REFUSALS } from "./import-owners";
import type {
  FoundWrite,
  ImportOwners,
  PersonFilledIn,
  PersonValue,
} from "./import-owners";
import { fieldClearedBy, personChanges, tagFieldsOf } from "./row-writes";

export type GateOwners = FieldRights & Pick<ImportOwners, "writesOf">;

export type KnownWrites = ReadonlyMap<string, Written>;

export interface GatedWrite<Answer> {
  readonly identity: string;
  readonly fields: readonly string[];
  readonly write: () => Promise<Answer>;
}

export type Passed<Answer> =
  | { readonly by: "owner"; readonly answer: Answer }
  | { readonly by: "earlier_write"; readonly found: Written }
  | { readonly by: "right_ended"; readonly locked: readonly string[] }
  | { readonly by: "protection" };

export type WriteGate = <Answer>(
  write: GatedWrite<Answer>,
) => Promise<Passed<Answer>>;

export const leftOutOnAdd = z.tuple([z.literal("email")]).optional();

export const foundWrites: z.ZodType<readonly FoundWrite[]> = z.array(
  z.discriminatedUnion("outcome", [
    z.object({
      outcome: z.literal("written"),
      personId: z.guid(),
      leftOut: leftOutOnAdd,
      requested: z.int().nonnegative(),
      fieldKeys: z.array(z.string()).optional(),
      bindingSaved: z.boolean().optional(),
      did: z.array(z.enum([...FIELD_RESULTS, ...PERSON_REFUSALS])),
      effects: effectsSchema,
    }),
    z.object({ outcome: z.literal("not_written") }),
    z.object({ outcome: z.literal("unknown") }),
  ]),
);

interface RequestedFields {
  readonly additions: PersonFilledIn["additions"];
  readonly replacements: readonly PersonValue[];
}

export interface ReviewedReplacements extends RequestedFields {
  readonly identity: string;
  readonly withdrawn: ReadonlyMap<string, boolean>;
}

export function reviewedReplacements(
  { use, lost_fields: lost, confirmed_on: today }: ImportChunkRows,
  row: ImportChunkRows["rows"][number],
  identity: string,
): ReviewedReplacements | undefined {
  const { replace = [] } = use;

  if (row.planned === "new" || replace.length === 0) {
    return undefined;
  }

  const withdrawn = new Map<string, boolean>();

  for (const field of use.fields) {
    if (
      !lost.includes(field.key) ||
      !row.withheld_changes.includes(field.key)
    ) {
      continue;
    }

    const address = field.kind === "address" || field.kind === "postal_code";

    withdrawn.set(
      address ? detailOf(field) : field.key,
      row.withheld_replacements.includes(field.key),
    );
  }

  const { additions, replacements } = personChanges(
    use,
    row.effects,
    row.changes,
    today,
  );

  return {
    identity,
    additions,
    replacements: replacements.filter(({ field }) => replace.includes(field)),
    withdrawn,
  };
}

const ADDED: ReadonlySet<Written["did"][number]> = new Set([
  "added",
  "added_not_main",
  "added_not_current",
]);

const mayAnswer = (
  isReplacement: boolean,
  result: Written["did"][number] | undefined,
) =>
  result !== undefined &&
  result !== "cleared" &&
  (isReplacement ? !ADDED.has(result) : result !== "replaced");

export function matchesRequest(
  { additions, replacements }: RequestedFields,
  fieldKeys: readonly string[],
  did: Written["did"],
  withdrawn?: ReadonlyMap<string, boolean>,
): boolean {
  if (fieldKeys.length !== did.length) {
    return false;
  }

  const due = new Map<string, number>();

  for (const { field } of [...additions, ...replacements]) {
    due.set(field, (due.get(field) ?? 0) + 1);
  }

  const replacing = new Set(replacements.map(({ field }) => field));
  const named = new Set<string>();

  for (const [index, field] of fieldKeys.entries()) {
    const count = due.get(field);

    const isReplacement =
      count === undefined ? withdrawn?.get(field) : replacing.has(field);

    if (
      (did[index] === "shares_address" &&
        (isReplacement || field !== "email")) ||
      isReplacement === undefined ||
      (isReplacement && named.has(field)) ||
      !mayAnswer(isReplacement, did[index])
    ) {
      return false;
    }

    named.add(field);

    if (count !== undefined && count > 1) {
      due.set(field, count - 1);
    } else {
      due.delete(field);
    }
  }

  return due.size === 0;
}

const REFUSED: ReadonlySet<string> = new Set(PERSON_REFUSALS);

const answersClear = ({ did, fieldKeys }: Written, cleared: string) =>
  did.length === 1 &&
  did.every(
    (result) =>
      result === "cleared" || result === "kept" || REFUSED.has(result),
  ) &&
  (fieldKeys === undefined ||
    (fieldKeys.length === 1 && fieldKeys[0] === cleared));

export function receiptFits(
  written: Written,
  identity: string,
  use: Pick<ColumnUse, "fields">,
  reviewed?: ReviewedReplacements,
): boolean {
  if (!effectsFit(identity, written, tagFieldsOf(use))) {
    return false;
  }

  const { did, fieldKeys } = written;
  const cleared = fieldClearedBy(identity);

  if (cleared !== undefined) {
    return answersClear(written, cleared);
  }

  if (did.includes("cleared")) {
    return false;
  }

  if (!reviewed || reviewed.identity !== identity) {
    return !did.includes("replaced");
  }

  return fieldKeys
    ? matchesRequest(reviewed, fieldKeys, did, reviewed.withdrawn)
    : reviewed.replacements.length === 0 &&
        ![...reviewed.withdrawn.values()].includes(true) &&
        !did.includes("replaced");
}

export async function writtenAmong(
  owners: Pick<ImportOwners, "writesOf">,
  question: { readonly actingPerson: AccessSubject; readonly importId: string },
  identities: readonly string[],
  use: Pick<ColumnUse, "fields">,
  reviewed?: ReviewedReplacements,
): Promise<KnownWrites> {
  const answers = foundWrites.parse(
    await owners.writesOf({ ...question, identities }),
  );

  if (
    answers.length !== identities.length ||
    answers.some(
      (answer, index) =>
        answer.outcome === "unknown" ||
        (answer.outcome === "written" &&
          (answer.did.length !== answer.requested ||
            !receiptFits(answer, identities[index] ?? "", use, reviewed))),
    )
  ) {
    throw new Error("temporarily_unavailable");
  }

  return new Map(
    identities.flatMap((identity, index) => {
      const found = answers[index];

      return found?.outcome === "written" ? [[identity, found] as const] : [];
    }),
  );
}

export const createWriteGate =
  (
    owners: GateOwners,
    question: {
      readonly actingPerson: AccessSubject;
      readonly importId: string;
    },
    use: Pick<ColumnUse, "fields">,
    known: KnownWrites | undefined,
    isProtected: boolean,
    reviewed?: ReviewedReplacements,
  ): WriteGate =>
  async ({ identity, fields, write }) => {
    const earlier = known?.get(identity);

    if (earlier !== undefined) {
      return { by: "earlier_write", found: earlier };
    }

    if (isProtected) {
      return { by: "protection" };
    }

    const locked = await lockedAmong(
      owners,
      question.actingPerson,
      [...new Set(fields)].map((key) => ({ key })),
    );

    if (locked.length === 0) {
      return { by: "owner", answer: await write() };
    }

    const found = (
      await writtenAmong(owners, question, [identity], use, reviewed)
    ).get(identity);

    return found === undefined
      ? { by: "right_ended", locked: locked.map(({ key }) => key) }
      : { by: "earlier_write", found };
  };
