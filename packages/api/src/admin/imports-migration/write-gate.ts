import { z } from "zod";

import type { AccessSubject } from "./data-tools-access";
import { lockedAmong } from "./field-rights";
import type { FieldRights } from "./field-rights";
import { ADDITION_RESULTS, PERSON_REFUSALS } from "./import-owners";
import type { FoundWrite, ImportOwners } from "./import-owners";

export type GateOwners = FieldRights & Pick<ImportOwners, "writesOf">;

export type Written = Extract<FoundWrite, { outcome: "written" }>;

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
      bindingSaved: z.boolean().optional(),
      did: z.array(z.enum([...ADDITION_RESULTS, ...PERSON_REFUSALS])),
    }),
    z.object({ outcome: z.literal("not_written") }),
    z.object({ outcome: z.literal("unknown") }),
  ]),
);

export async function writtenAmong(
  owners: Pick<ImportOwners, "writesOf">,
  question: { readonly actingPerson: AccessSubject; readonly importId: string },
  identities: readonly string[],
): Promise<KnownWrites> {
  const answers = foundWrites.parse(
    await owners.writesOf({ ...question, identities }),
  );

  if (
    answers.length !== identities.length ||
    answers.some(
      (answer) =>
        answer.outcome === "unknown" ||
        (answer.outcome === "written" &&
          answer.did.length !== answer.requested),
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
    known: KnownWrites | undefined,
    isProtected: boolean,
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

    const found = (await writtenAmong(owners, question, [identity])).get(
      identity,
    );

    return found === undefined
      ? { by: "right_ended", locked: locked.map(({ key }) => key) }
      : { by: "earlier_write", found };
  };
