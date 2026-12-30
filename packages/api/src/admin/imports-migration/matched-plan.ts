import { z } from "zod";

import { hasAddress, unclearFlags } from "./column-use";
import type { ColumnUse } from "./column-use";
import type {
  ImportOwners,
  PersonToValidate,
  PlanQuestion,
  ValidationAnswer,
} from "./import-owners";
import { changesToMake } from "./row-writes";
import type { RowToWrite } from "./row-writes";

const validationAnswers = z.array(
  z.discriminatedUnion("outcome", [
    z.object({
      outcome: z.literal("accepted"),
      existingRestrictions: z.array(z.string()).optional(),
      changes: z.array(
        z.discriminatedUnion("kept", [
          z.object({ field: z.string(), kept: z.literal(true) }),
          z.object({
            field: z.string(),
            kept: z.literal(false),
            replaces: z.literal(true).optional(),
            clears: z.literal(true).optional(),
            result: z.string(),
          }),
        ]),
      ),
      leftOut: z.tuple([z.literal("email")]).optional(),
    }),
    z.object({
      outcome: z.literal("refused"),
      fields: z.array(z.string()),
    }),
  ]),
);

export const bringsServiceAddress = (
  use: ColumnUse,
  effects: Parameters<typeof hasAddress>[1],
) => use.fromAddressService && hasAddress(use, effects);

export const inOrder = <Answer>(
  people: readonly { readonly row: number }[],
  answers: readonly Answer[],
): ReadonlyMap<number, Answer> => {
  if (answers.length !== people.length) {
    throw new Error("unexpected_failure");
  }

  return new Map(
    people.flatMap(({ row }, index) => {
      const answer = answers[index];

      return answer === undefined ? [] : [[row, answer] as const];
    }),
  );
};

const marksAsAsked = (
  { values, replace = [], clear = [] }: PersonToValidate,
  answer: ValidationAnswer,
) =>
  answer.outcome === "refused" ||
  answer.changes.every((change) => {
    const isSame = ({ field }: { readonly field: string }) =>
      field === change.field;

    const isAlone = answer.changes.filter(isSame).length === 1;

    if (clear.includes(change.field) || (!change.kept && change.clears)) {
      return (
        !change.kept &&
        change.clears === true &&
        change.replaces === undefined &&
        change.result === "" &&
        clear.includes(change.field) &&
        isAlone &&
        !values.some(isSame)
      );
    }

    return (
      change.kept ||
      change.replaces === undefined ||
      (replace.includes(change.field) &&
        isAlone &&
        values.filter((each) => isSame(each) && each.value.trim() !== "")
          .length === 1)
    );
  });

export async function validated(
  owners: Pick<ImportOwners, "validate">,
  question: PlanQuestion<PersonToValidate>,
): Promise<ReadonlyMap<number, ValidationAnswer>> {
  const { people } = question;

  const checked = inOrder(
    people,
    people.length === 0
      ? []
      : validationAnswers.parse(await owners.validate(question)),
  );

  for (const person of people) {
    const answer = checked.get(person.row);

    if (answer !== undefined && !marksAsAsked(person, answer)) {
      throw new Error("unexpected_failure");
    }
  }

  return checked;
}

export function planForRow(use: ColumnUse, row: RowToWrite) {
  const unclear = unclearFlags(use, row.effects);

  const checked = (
    answer: ValidationAnswer | undefined,
  ): ValidationAnswer | undefined => {
    if (answer === undefined || unclear.length === 0) {
      return answer;
    }

    return {
      outcome: "refused",
      fields:
        answer.outcome === "refused" ? [...answer.fields, ...unclear] : unclear,
    };
  };

  const asMatch = (
    answer: ValidationAnswer | undefined,
  ): ValidationAnswer | undefined => {
    const result = checked(answer);

    return result?.outcome === "accepted"
      ? {
          ...result,
          changes: changesToMake(
            use,
            row,
            result.changes,
            result.existingRestrictions,
          ),
        }
      : result;
  };

  return { asNew: checked, asMatch };
}
